import { api } from '@xyne/shared';
import { ContractError, controller, html, type AccessCheck } from '@/framework/api';
import { logger } from '@/utils/logger';
import { NotionApiCollector } from '@/services/notion/notionApiCollector';
import { notionJobStore } from '@/services/notion/notionJobStore';
import { runWithContext } from '@/database/tenant/context';
import { clearNotionImportActivity } from '@/services/notion/notionImportNotifier';
import {
  listChannelFolders,
  listPlaceableChannels,
  type MemberPlacement,
  type NotionPageItem,
  type SectionAccess,
} from '@/services/notion/notionCanvasImporter';
import {
  finishPage,
  ingest,
  notionTokenRequest,
  oauthConfig,
  oauthTokenSource,
  persist,
  publicView,
  removeStaging,
  startJob,
  verifyState,
  type ImportJob,
} from './notion-migration.jobs';

/**
 * Notion migration routes on the typed framework (GET /connect stays on Express in
 * routes/notionMigration.ts). The jobs, the OAuth helpers and collect/ingest are in
 * notion-migration.jobs.ts.
 */

/** Refuses a body larger than `bytes` (by its Content-Length) with 413: the per-route limit the old express.json had. */
const bodyLimit = (bytes: number): AccessCheck<void> => async ({ headers }) => {
  const length = Number(headers['content-length']);
  if (Number.isFinite(length) && length > bytes) {
    throw new ContractError(413, { error: 'PAYLOAD_TOO_LARGE', message: `The request body is larger than ${Math.round(bytes / 1024)} KB.` });
  }
};

/** Notion → here. Trusts only the signed state (no cookies arrive on this cross-site redirect). */
export const notionOAuthCallback = controller(api.notionMigration.oauthCallback, async (input) => {
  const oauth = oauthConfig();
  const state = typeof input.query.state === 'string' ? verifyState(input.query.state) : null;
  if (!oauth || !state) {
    return html(finishPage('Link expired', 'This Notion link is invalid or expired. Go back to Spaces → Migrations → Notion and click Connect Notion again.', false), { status: 400 });
  }
  if (typeof input.query.error === 'string') {
    return html(finishPage('Cancelled', 'Nothing was imported. You can close this tab and go back to Spaces.', false));
  }
  try {
    const { ok, status, token } = await notionTokenRequest(oauth, { grant_type: 'authorization_code', code: input.query.code, redirect_uri: oauth.redirectUri });
    if (!ok || !token.access_token) throw new Error(`Notion token exchange failed (${token.error ?? status})`);
    const { access_token: accessToken } = token;
    logger.info('[NotionMigration] OAuth token received', { hasRefreshToken: Boolean(token.refresh_token), expiresIn: token.expires_in ?? null });

    // Like Slack DM migration: you can only bring in the Notion account that is yours.
    const notionEmail = token.owner?.user?.person?.email?.toLowerCase();
    if (notionEmail !== state.e.toLowerCase()) {
      return html(finishPage('Wrong Notion account', `That Notion account (${notionEmail ?? 'email unavailable'}) isn't yours in Spaces (${state.e}). Sign in to Notion as yourself and click Connect Notion again.`, false), { status: 403 });
    }

    await startJob({
      kind: 'member', userId: state.u, userEmail: state.e, workspaceId: state.w, notionWorkspace: token.workspace_name,
      ...(token.workspace_id ? { notionWorkspaceId: token.workspace_id } : {}),
      firstLog: `Connected to Notion workspace "${token.workspace_name ?? '?'}" as ${notionEmail}`,
    }, oauthTokenSource(oauth, { ...token, access_token: accessToken }));
    // The consent ran in a separate tab (web) or the system browser (desktop app), so don't send
    // that window to the dashboard — the app is still open and picks the new import up by itself.
    return html(finishPage('Notion connected', `Importing from “${token.workspace_name ?? 'Notion'}”. Go back to Spaces to follow the progress — you can close this tab.`, true));
  } catch (error) {
    logger.error('[NotionMigration] OAuth callback failed', error);
    return html(finishPage('Could not connect', 'Notion didn’t accept the connection. Go back to Spaces and click Connect Notion again.', false), { status: 502 });
  }
});

/** Admin, token: collect with the pasted integration token, then wait for review. */
export const notionTokenImport = controller(api.notionMigration.tokenImport, { checks: { bodyLimit: bodyLimit(16 * 1024) } }, async (input, reply) => {
  const token = typeof input.body.token === 'string' ? input.body.token.trim() : '';
  if (!/^(ntn_|secret_)[A-Za-z0-9]{20,}$/.test(token)) {
    throw new ContractError(400, { error: 'VALIDATION_ERROR', message: 'Paste a Notion integration token (starts with ntn_ or secret_).' });
  }
  let me: { name: string; workspace?: string };
  try {
    me = await new NotionApiCollector(token).whoAmI();
  } catch {
    throw new ContractError(400, { error: 'TOKEN_REJECTED', message: 'Notion rejected this token — check it was copied in full and the integration still exists.' });
  }
  const user = input.user!;
  const job = await startJob({
    kind: 'token', userId: user.id, userEmail: user.email, workspaceId: user.workspaceId!, notionWorkspace: me.workspace,
    firstLog: `Using integration "${me.name}" in Notion workspace "${me.workspace ?? '?'}" (token pasted by ${user.email})`,
  }, token);
  reply.status(202);
  return publicView(job);
});

/** The signed-in user's imports. */
export const notionMyImports = controller(api.notionMigration.mine, async (input) => {
  return { jobs: (await notionJobStore.listForUser(input.user!.workspaceId!, input.user!.id)).map(publicView) };
});

export const notionImportJob = controller(api.notionMigration.job, async (input) => {
  const job = await notionJobStore.get(input.params.id);
  if (!job || job.userId !== input.user!.id) {
    throw new ContractError(404, { error: 'NOT_FOUND' });
  }
  return publicView(job);
});

/** Organise: channels the signed-in user can put their Notion pages into. */
export const notionChannels = controller(api.notionMigration.channels, async (input) => {
  const { id: userId, workspaceId } = input.user!;
  return { channels: await runWithContext({ userId, workspaceId: workspaceId! }, () => listPlaceableChannels(userId, workspaceId!)) };
});

/** Organise's second step: folders in one of the user's channels. */
export const notionChannelFolders = controller(api.notionMigration.channelFolders, async (input) => {
  const { id: userId, workspaceId } = input.user!;
  const folders = await runWithContext({ userId, workspaceId: workspaceId! }, () =>
    listChannelFolders(userId, workspaceId!, input.params.channelId));
  if (!folders) throw new ContractError(404, { error: 'NOT_FOUND' });
  return { folders };
});

const MAX_FOLDER_NAME = 100;

/**
 * Sub-pages go wherever their top-level page goes: a sub-page can't be placed on its own. The top-level
 * page is the highest one above it that this user created (pages owned by others in between are skipped,
 * as in the Organise list). It goes where the user chose, or stays where it is now if they didn't move it.
 * What was sent for a sub-page is replaced. Mutates `placements`.
 */
function subPagesFollowTopPage(pages: NotionPageItem[], placements: Record<string, MemberPlacement>, myChannels: Set<string>): void {
  const byKey = new Map(pages.map(p => [p.key, p]));
  const topOf = (page: NotionPageItem): NotionPageItem => {
    let top = page;
    for (let up = page.parentKey ? byKey.get(page.parentKey) : undefined; up; up = up.parentKey ? byKey.get(up.parentKey) : undefined) {
      if (up.canPlace) top = up;
    }
    return top;
  };
  const where = (top: NotionPageItem): MemberPlacement | undefined => {
    if (placements[top.key]) return placements[top.key];
    const now = top.current;
    if (!now?.channelId) return { channelId: null }; // new, or in My Canvases
    // Left where it is: follow it there, unless that's a channel this user isn't in.
    return myChannels.has(now.channelId) ? { channelId: now.channelId, ...(now.folderId ? { folderId: now.folderId } : {}) } : undefined;
  };
  for (const page of pages) {
    if (!page.canPlace) continue;
    const top = topOf(page);
    if (top === page) continue;
    const placement = where(top);
    if (placement) placements[page.key] = placement;
    else delete placements[page.key];
  }
}

/**
 * Member import, after Organise. Body: { placements: { [pageKey]: { channelId: string | null, folderId?, newFolder? } } }
 * Only pages the member created in Notion can be placed; a channel must be one they're in, a folder
 * must be in that channel. Pages left out keep their place (or go to Canvases when new).
 */
async function approveMember(job: ImportJob, sent: Record<string, { channelId?: unknown; folderId?: unknown; newFolder?: unknown }>) {
  const context = { userId: job.userId, workspaceId: job.workspaceId };
  const mine = new Set((await runWithContext(context, () => listPlaceableChannels(job.userId, job.workspaceId))).map(c => c.id));
  const folderCache = new Map<string, Set<string>>();
  const foldersIn = async (channelId: string): Promise<Set<string>> => {
    if (!folderCache.has(channelId)) {
      const list = await runWithContext(context, () => listChannelFolders(job.userId, job.workspaceId, channelId));
      folderCache.set(channelId, new Set((list ?? []).map(f => f.id)));
    }
    return folderCache.get(channelId)!;
  };
  const refuse = (error: string, message: string): never => {
    throw new ContractError(400, { error, message });
  };
  const placements: Record<string, MemberPlacement> = {};
  for (const page of job.pages ?? []) {
    const choice = sent[page.key];
    if (!choice) continue;
    if (!page.canPlace) refuse('NOT_YOUR_PAGE', `"${page.title}" wasn't created by you in Notion, so only its owner can choose where it goes.`);
    const channelId = typeof choice.channelId === 'string' && choice.channelId ? choice.channelId : null;
    if (!channelId) {
      placements[page.key] = { channelId: null };
      continue;
    }
    if (!mine.has(channelId)) refuse('CHANNEL_NOT_ALLOWED', `"${page.title}" can only go to a channel you're in.`);
    const folderId = typeof choice.folderId === 'string' && choice.folderId ? choice.folderId : null;
    const newFolder = typeof choice.newFolder === 'string' ? choice.newFolder.trim() : '';
    if (folderId && newFolder) refuse('VALIDATION_ERROR', `Choose one folder for "${page.title}".`);
    if (newFolder.length > MAX_FOLDER_NAME) refuse('VALIDATION_ERROR', `Folder names can be up to ${MAX_FOLDER_NAME} characters.`);
    if (folderId && !(await foldersIn(channelId)).has(folderId)) refuse('FOLDER_NOT_ALLOWED', `That folder isn't in the channel chosen for "${page.title}".`);
    placements[page.key] = { channelId, ...(folderId ? { folderId } : {}), ...(newFolder ? { newFolder } : {}) };
  }
  subPagesFollowTopPage(job.pages ?? [], placements, mine);
  if (!(await notionJobStore.claim(job.id))) {
    throw new ContractError(409, { error: 'INVALID_STATE', message: 'This import was already started.' });
  }
  void clearNotionImportActivity(job);
  const inChannels = Object.values(placements).filter(p => p.channelId).length;
  job.log.push(`Organised by ${job.userEmail}: ${inChannels} page${inChannels === 1 ? '' : 's'} placed in channels`);
  job.status = 'ingesting';
  await persist(job, true);
  void ingest(job, {
    sections: {},
    member: { userId: job.userId, ...(job.notionWorkspaceId ? { notionWorkspaceId: job.notionWorkspaceId } : {}), placements },
  });
  return publicView(job);
}

/**
 * Token import: { channel?: string, sections: { [sectionKey]: 'public' | 'private-owner' | 'private-me' | 'skip' } }
 * 'private-owner' needs the section's Notion owner to have a Spaces account.
 * Member import: see approveMember.
 */
export const notionApproveImport = controller(api.notionMigration.approve, { checks: { bodyLimit: bodyLimit(1024 * 1024) } }, async (input) => {
  const job: ImportJob | null = await notionJobStore.get(input.params.id);
  if (!job || job.userId !== input.user!.id) {
    throw new ContractError(404, { error: 'NOT_FOUND' });
  }
  if (job.status !== 'awaiting_review' || !(job.kind === 'member' ? job.pages : job.sections)) {
    throw new ContractError(409, { error: 'INVALID_STATE', message: `Only an import awaiting review can be approved (current: ${job.status})` });
  }
  if (job.kind === 'member') {
    return approveMember(job, (input.body.placements ?? {}) as Record<string, { channelId?: unknown; folderId?: unknown; newFolder?: unknown }>);
  }
  if (!job.sections) throw new ContractError(409, { error: 'INVALID_STATE', message: 'Nothing to review.' });
  const decisions = (input.body.sections ?? {}) as Record<string, string>;
  const sections: Record<string, SectionAccess> = {};
  for (const section of job.sections) {
    const choice = decisions[section.key] ?? 'private-owner';
    if (choice === 'public') sections[section.key] = { mode: 'public' };
    else if (choice === 'skip') sections[section.key] = { mode: 'skip' };
    else if (choice === 'private-me') {
      if (section.spacesOwner && section.spacesOwner.id !== job.userId) {
        throw new ContractError(400, { error: 'NOT_YOUR_PAGE', message: `"${section.title}" belongs to ${section.spacesOwner.email} — choose private to its owner, public, or skip.` });
      }
      sections[section.key] = { mode: 'private', ownerUserId: job.userId };
    }
    else if (section.spacesOwner) sections[section.key] = { mode: 'private', ownerUserId: section.spacesOwner.id };
    else {
      throw new ContractError(400, { error: 'OWNER_UNRESOLVED', message: `"${section.title}" has no matching Spaces user — choose public, private to you, or skip.` });
    }
  }
  if (!(await notionJobStore.claim(job.id))) {
    throw new ContractError(409, { error: 'INVALID_STATE', message: 'This import was already approved.' });
  }
  if (typeof input.body.channel === 'string' && input.body.channel.trim()) job.channel = input.body.channel.trim().replace(/^#/, '');
  const count = (mode: SectionAccess['mode']) => Object.values(sections).filter(s => s.mode === mode).length;
  job.log.push(`Approved by ${job.userEmail}: ${count('public')} public, ${count('private')} private, ${count('skip')} skipped`);
  job.status = 'ingesting';
  await persist(job, true);
  void ingest(job, { sections });
  return publicView(job);
});

/** Discard an import waiting for review/Organise: nothing was created, so just drop what was read from Notion. */
export const notionCancelImport = controller(api.notionMigration.cancel, async (input) => {
  const job: ImportJob | null = await notionJobStore.get(input.params.id);
  if (!job || job.userId !== input.user!.id) {
    throw new ContractError(404, { error: 'NOT_FOUND' });
  }
  // The same claim Approve takes, so a discard and an import can't both happen.
  if (job.status !== 'awaiting_review' || !(await notionJobStore.claim(job.id))) {
    throw new ContractError(409, { error: 'INVALID_STATE', message: 'Only an import that hasn’t started can be discarded.' });
  }
  void clearNotionImportActivity(job);
  job.status = 'cancelled';
  job.finishedAt = Date.now();
  job.log.push(`Discarded by ${job.userEmail}`);
  await removeStaging(job);
  await persist(job, true);
  return publicView(job);
});
