import crypto from 'crypto';
import { api } from '@xyne/spec';
import { decrypt, encrypt } from '@/services/encryptionService';
import { ContractError, controller, html, type AccessCheck } from '@/framework/api';
import { logger } from '@/utils/logger';
import { DirectReadBlockedError, migrationGatewayEnabled } from '@/services/migrationGateway';
import { NotionApiCollector } from '@/services/notion/notionApiCollector';
import { notionJobStore } from '@/services/notion/notionJobStore';
import { runWithContext } from '@/database/tenant/context';
import { clearNotionImportActivity } from '@/services/notion/notionImportNotifier';
import {
  listChannelFolders,
  listPlaceableChannels,
  type OAuthPlacement,
  type NotionPageItem,
} from '@/services/notion/notionCanvasImporter';
import {
  finishPage,
  ingest,
  NOTION_AUTHORIZE,
  notionTokenRequest,
  oauthConfig,
  oauthTokenSource,
  persist,
  publicView,
  removeStaging,
  signState,
  startJob,
  STATE_TTL_MS,
  verifyState,
  type ImportJob,
  type PersonalTokenPass,
} from './notion-migration.jobs';

/**
 * Notion migration routes on the typed framework. The jobs, the OAuth helpers and collect/ingest are in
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
  if (migrationGatewayEnabled()) {
    return html(finishPage('Not available', 'Notion import is turned off on this server for now. Nothing was imported.', false), { status: 409 });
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

    // The personal access token they pasted before going to Notion: every import uses both.
    const sealed = state.p ? await notionJobStore.takePersonalToken(state.p) : null;
    const held = sealed ? (JSON.parse(decrypt(sealed)) as PersonalTokenPass & { u: string; wid?: string; wname?: string }) : null;
    if (!held || held.u !== state.u) {
      return html(finishPage('Link expired', 'Your personal access token is no longer held (it waits 10 minutes). Go back to Spaces → Migrations → Notion, paste it and continue to Notion again.', false), { status: 400 });
    }
    // Content comes from the token and people/access from OAuth: both must be the same Notion workspace.
    // Notion's consent page opens on the last-used workspace, so a wrong pick is easy.
    const oauthWid = token.workspace_id ? token.workspace_id.replace(/-/g, '') : undefined;
    const sameWorkspace = held.wid && oauthWid ? held.wid === oauthWid : !held.wname || held.wname === token.workspace_name;
    if (!sameWorkspace) {
      return html(finishPage('Different Notion workspace', `Your personal access token is for “${held.wname ?? 'another workspace'}”, but you connected “${token.workspace_name ?? 'another workspace'}”. Nothing was imported. Go back to Spaces, paste the token again and pick “${held.wname ?? 'the same workspace'}” in Notion's workspace menu.`, false), { status: 400 });
    }
    const personal: PersonalTokenPass = { token: held.token };

    await startJob({
      userId: state.u, userEmail: state.e, workspaceId: state.w, notionWorkspace: token.workspace_name,
      ...(token.workspace_id ? { notionWorkspaceId: token.workspace_id } : {}),
      firstLog: `Connected to Notion workspace "${token.workspace_name ?? '?'}" as ${notionEmail}, with your personal access token`,
    }, oauthTokenSource(oauth, { ...token, access_token: accessToken }), personal);
    // The consent ran in a separate tab (web) or the system browser (desktop app), so don't send
    // that window to the dashboard — the app is still open and picks the new import up by itself.
    return html(finishPage('Notion connected', `Importing from “${token.workspace_name ?? 'Notion'}”. Go back to Spaces to follow the progress — you can close this tab.`, true));
  } catch (error) {
    logger.error('[NotionMigration] OAuth callback failed', error);
    return html(finishPage('Could not connect', 'Notion didn’t accept the connection. Go back to Spaces and click Connect Notion again.', false), { status: 502 });
  }
});

/**
 * The pasted token must be the signed-in user's own Notion personal access token: it reads exactly
 * what they can see in Notion. Integration tokens and other people's tokens are refused.
 */
async function checkPersonalToken(raw: unknown, user: { email: string }): Promise<{ token: string; me: Awaited<ReturnType<NotionApiCollector['whoAmI']>> }> {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) {
    throw new ContractError(400, { error: 'VALIDATION_ERROR', message: 'Paste a Notion personal access token.' });
  }
  let me: Awaited<ReturnType<NotionApiCollector['whoAmI']>>;
  try {
    me = await new NotionApiCollector(token).whoAmI();
  } catch {
    throw new ContractError(400, { error: 'TOKEN_REJECTED', message: 'Notion rejected this token — check it was copied in full and hasn’t expired or been revoked.' });
  }
  if (!me.personal) {
    throw new ContractError(400, { error: 'NOT_A_PERSONAL_TOKEN', message: 'This is an integration token. Create a personal access token at notion.so/developers/tokens and paste that instead.' });
  }
  if (!me.ownerEmail || me.ownerEmail !== user.email.toLowerCase()) {
    throw new ContractError(403, { error: 'TOKEN_NOT_YOURS', message: `This token belongs to ${me.ownerEmail ?? 'another Notion account'}. Paste a personal access token created with your own Notion account (${user.email}).` });
  }
  return { token, me };
}

/**
 * OAuth + personal access token: the token is checked now and waits (encrypted, 10 minutes) while
 * the user goes through Notion's consent; the import starts in the OAuth callback with both.
 */
export const notionCombinedImport = controller(api.notionMigration.combinedImport, { checks: { bodyLimit: bodyLimit(16 * 1024) } }, async (input) => {
  if (migrationGatewayEnabled()) throw new ContractError(409, { error: 'NOTION_IMPORT_BLOCKED', message: new DirectReadBlockedError('Notion import').message });
  const oauth = oauthConfig();
  if (!oauth) throw new ContractError(503, { error: 'NOTION_OAUTH_NOT_CONFIGURED', message: 'Notion sign-in is not set up on this server.' });
  const user = input.user!;
  const { token, me } = await checkPersonalToken(input.body.token, user);
  const held = crypto.randomBytes(16).toString('hex');
  await notionJobStore.holdPersonalToken(held, encrypt(JSON.stringify({ token, u: user.id, wid: me.workspaceId, wname: me.workspace })), STATE_TTL_MS / 1000);
  const state = signState({ u: user.id, w: user.workspaceId!, e: user.email, x: Date.now() + STATE_TTL_MS, n: crypto.randomBytes(8).toString('hex'), p: held });
  return { url: `${NOTION_AUTHORIZE}?${new URLSearchParams({ client_id: oauth.clientId, response_type: 'code', owner: 'user', redirect_uri: oauth.redirectUri, state })}` };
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
 * A page tree stays in one place: all of it in Canvases, or all of it in one channel (folders may
 * differ). Returns the title of a page this import would move out of its tree's channel, or null.
 * Only pages this import places, or whose top-level page it places, are checked — a split that
 * already exists and isn't touched is left alone. Trees are the importer's own pages (as on Organise).
 */
function treeSplitBy(pages: NotionPageItem[], placements: Record<string, OAuthPlacement>): string | null {
  const own = pages.filter(p => p.canPlace);
  const byKey = new Map(own.map(p => [p.key, p]));
  const all = new Map(pages.map(p => [p.key, p]));
  const rootOf = (page: NotionPageItem): NotionPageItem => {
    let root = page;
    for (let up = page.parentKey ? all.get(page.parentKey) : undefined; up; up = up.parentKey ? all.get(up.parentKey) : undefined) {
      if (byKey.has(up.key)) root = up;
    }
    return root;
  };
  const finalChannel = (page: NotionPageItem): string | null =>
    page.key in placements ? placements[page.key]!.channelId : (page.current?.channelId ?? null);
  for (const page of own) {
    const root = rootOf(page);
    if (root === page || !(page.key in placements || root.key in placements)) continue;
    if (finalChannel(page) !== finalChannel(root)) return page.title;
  }
  return null;
}

/**
 * After Organise. Body: { placements: { [pageKey]: { channelId: string | null, folderId?, newFolder? } } }
 * Only pages marked placeable (the ones the importer created in Notion) can be placed;
 * a channel must be one they're in, a folder must be in that channel. Pages left out keep their place
 * (or go to My Canvases when new). Every canvas stays private to its Notion owner.
 */
async function approveOrganised(job: ImportJob, sent: Record<string, { channelId?: unknown; folderId?: unknown; newFolder?: unknown }>) {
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
  const placements: Record<string, OAuthPlacement> = {};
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
  const split = treeSplitBy(job.pages ?? [], placements);
  if (split) refuse('TREE_SPLIT', `"${split}" would end up in a different channel from its top-level page. A page and the pages under it stay together: all in Canvases, or all in one channel.`);
  if (!(await notionJobStore.claim(job.id))) {
    throw new ContractError(409, { error: 'INVALID_STATE', message: 'This import was already started.' });
  }
  void clearNotionImportActivity(job);
  const inChannels = Object.values(placements).filter(p => p.channelId).length;
  job.log.push(`Organised by ${job.userEmail}: ${inChannels} page${inChannels === 1 ? '' : 's'} placed in channels`);
  job.status = 'ingesting';
  await persist(job, true);
  void ingest(job, {
    userId: job.userId,
    ...(job.notionWorkspaceId ? { notionWorkspaceId: job.notionWorkspaceId } : {}),
    ...(job.access ? { access: job.access } : {}),
    placements,
  });
  return publicView(job);
}

/** Import, after Organise: see approveOrganised. */
export const notionApproveImport = controller(api.notionMigration.approve, { checks: { bodyLimit: bodyLimit(1024 * 1024) } }, async (input) => {
  const job: ImportJob | null = await notionJobStore.get(input.params.id);
  if (!job || job.userId !== input.user!.id) {
    throw new ContractError(404, { error: 'NOT_FOUND' });
  }
  if (job.status !== 'awaiting_review' || !job.pages) {
    throw new ContractError(409, { error: 'INVALID_STATE', message: `Only an import waiting to be organised can be imported (current: ${job.status})` });
  }
  return approveOrganised(job, (input.body.placements ?? {}) as Record<string, { channelId?: unknown; folderId?: unknown; newFolder?: unknown }>);
});

/** Discard an import waiting to be organised: nothing was created, so just drop what was read from Notion. */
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
