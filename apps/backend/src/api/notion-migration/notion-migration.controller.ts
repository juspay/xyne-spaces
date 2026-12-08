import { api } from '@xyne/shared';
import { ContractError, controller, html, type AccessCheck } from '@/framework/api';
import { logger } from '@/utils/logger';
import { NotionApiCollector } from '@/services/notion/notionApiCollector';
import { notionJobStore } from '@/services/notion/notionJobStore';
import type { SectionAccess } from '@/services/notion/notionCanvasImporter';
import {
  finishPage,
  ingest,
  notionTokenRequest,
  oauthConfig,
  oauthTokenSource,
  persist,
  publicView,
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

/**
 * Body: { channel?: string, sections: { [sectionKey]: 'public' | 'private-owner' | 'private-me' | 'skip' } }
 * 'private-owner' needs the section's Notion owner to have a Spaces account.
 */
export const notionApproveImport = controller(api.notionMigration.approve, { checks: { bodyLimit: bodyLimit(1024 * 1024) } }, async (input) => {
  const job: ImportJob | null = await notionJobStore.get(input.params.id);
  if (!job || job.userId !== input.user!.id) {
    throw new ContractError(404, { error: 'NOT_FOUND' });
  }
  if (job.status !== 'awaiting_review' || !job.sections) {
    throw new ContractError(409, { error: 'INVALID_STATE', message: `Only an import awaiting review can be approved (current: ${job.status})` });
  }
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
