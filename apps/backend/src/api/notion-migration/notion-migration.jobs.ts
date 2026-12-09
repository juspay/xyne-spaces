/**
 * Notion migration (jobs, OAuth helpers, collect and ingest). One way in: OAuth + the user's own
 * personal access token. The token reads every page they can see (content);
 * OAuth tells which pages they fully control and who created each page (a personal access token
 * can't look anyone up but its own creator). Their role on others' pages: full access → owner,
 * can edit (a write that changes nothing succeeds) → editor, otherwise viewer. "Can comment" is detected
 * (Notion returns its comments) and maps to viewer until the Commenter role (#3951) lands.
 *
 *   POST /combined-import { token }        → token checked, held 10 min (encrypted) → Notion consent URL
 *   GET /oauth/callback                    → email must match → both → collect → awaiting_review (Organise)
 *   GET /channels, GET /channels/:id/folders → where they can put pages
 *   POST /jobs/:id/approve { placements }  → ingest. Only a page's Notion creator chooses where it goes;
 *                                            everyone else's pages keep their place.
 *
 *   GET /mine, GET /jobs/:id      → the signed-in user's imports
 *   POST /jobs/:id/cancel         → discard one that's still waiting (nothing was created)
 *
 * Tokens are used only while collecting and never stored. Jobs live in Redis (History survives
 * restarts; any pod answers /mine and Approve). Pages waiting for review are staged in the migration
 * bucket. Collect and ingest still run inside the API process that started them.
 *
 * The routes are in notion-migration.controller.ts.
 */
import crypto from 'crypto';
import fs from 'fs/promises';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { refuseDirectRead } from '@/services/migrationGateway';
import { escapeHtml as esc } from '@/utils/htmlEscape';
import { runWithContext } from '@/database/tenant/context';
import { NOTION_VERSION, NotionApiCollector, NotionAuthError, type NotionCollectResult, type NotionTokenSource } from '@/services/notion/notionApiCollector';
import { NOTION_JOB_HEARTBEAT_MS, notionJobStore, type NotionImportJob } from '@/services/notion/notionJobStore';
import { deleteStaging, downloadStaging, remoteStagingEnabled, uploadStaging } from '@/services/notion/notionStaging';
import { clearNotionPageAvailable, notifyNotionImportReady, notifyNotionPageAvailable } from '@/services/notion/notionImportNotifier';
import {
  importNotionTree,
  canvasCreator,
  listNotionPages,
  notionUsersOnSpaces,
  resolveNotionImportTarget,
  type NotionImportEvents,
  type NotionImportPlan,
  type NotionPageAccess,
} from '@/services/notion/notionCanvasImporter';

/** The user's own personal access token, read alongside their OAuth connection. */
export interface PersonalTokenPass {
  token: string;
}

/** A job while this process runs one of its phases; the local folder never leaves this process. */
export type ImportJob = NotionImportJob & { stagingDir?: string };

/** What Redis keeps: everything but this process's local folder. */
const stored = (job: ImportJob): NotionImportJob => {
  const { stagingDir: _dir, ...view } = job;
  return view;
};

/** What the dashboard sees: no storage locations. */
export const publicView = (job: NotionImportJob) => {
  const { stagingDir: _dir, stagingPrefix: _prefix, ...view } = job as ImportJob;
  return view;
};

const pendingSaves = new Map<string, NodeJS.Timeout>();
/** Pages awaiting review on this pod's disk — only when the migration bucket isn't configured. */
const localStaging = new Map<string, string>();

/** Save to Redis — right away for state changes, otherwise at most once a second (progress lines). */
export async function persist(job: ImportJob, now = false): Promise<void> {
  job.updatedAt = Date.now();
  if (!now) {
    if (!pendingSaves.has(job.id)) pendingSaves.set(job.id, setTimeout(() => void persist(job, true), 1000));
    return;
  }
  clearTimeout(pendingSaves.get(job.id));
  pendingSaves.delete(job.id);
  await notionJobStore.save(stored(job)).catch(err =>
    logger.error('[NotionMigration] Could not save job', err, { jobId: job.id }));
}

function addLog(job: ImportJob, line: string): void {
  job.log.push(line);
  void persist(job);
}

/** Keep `updatedAt` fresh during long steps, so a live job is never mistaken for an interrupted one. */
async function withHeartbeat(job: ImportJob, run: () => Promise<void>): Promise<void> {
  const timer = setInterval(() => void persist(job, true), NOTION_JOB_HEARTBEAT_MS);
  try {
    await run();
  } finally {
    clearInterval(timer);
  }
}

/** Record a new import and start reading Notion in the background (the request doesn't wait). */
export async function startJob(
  init: Pick<ImportJob, 'userId' | 'userEmail' | 'workspaceId' | 'notionWorkspaceId'> & { notionWorkspace: string | undefined; firstLog: string },
  accessToken: string | NotionTokenSource,
  personal: PersonalTokenPass,
): Promise<ImportJob> {
  const { firstLog, notionWorkspace, ...rest } = init;
  const now = Date.now();
  const job: ImportJob = {
    id: crypto.randomUUID(),
    ...rest,
    ...(notionWorkspace ? { notionWorkspace } : {}),
    status: 'collecting',
    log: [firstLog],
    startedAt: now,
    updatedAt: now,
  };
  await persist(job, true);
  void collect(job, accessToken, personal);
  return job;
}

export const STATE_TTL_MS = 10 * 60 * 1000;
export const NOTION_AUTHORIZE = 'https://api.notion.com/v1/oauth/authorize';
const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';

export interface OAuthState {
  u: string; // Spaces user id
  w: string; // workspace id
  e: string; // Spaces email
  x: number; // expiry (ms)
  n: string; // nonce
  p?: string; // combined import: the key its personal access token waits under (notionJobStore.holdPersonalToken)
}

export function oauthConfig() {
  // From config, not process.env: in deployed environments the secret is KMS-encrypted in env.
  const { clientId, clientSecret, redirectUri } = config.notion;
  return clientId && clientSecret && redirectUri ? { clientId, clientSecret, redirectUri } : null;
}

export interface NotionTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number; // not documented by Notion; used only if it's sent
  workspace_id?: string;
  workspace_name?: string;
  owner?: { user?: { person?: { email?: string } } };
  error?: string;
}

/** POST /v1/oauth/token with the app's credentials (code exchange and refresh). */
export async function notionTokenRequest(oauth: NonNullable<ReturnType<typeof oauthConfig>>, body: Record<string, unknown>) {
  const res = await fetch(NOTION_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${oauth.clientId}:${oauth.clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/json',
      'Notion-Version': NOTION_VERSION,
    },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, token: (await res.json().catch(() => ({}))) as NotionTokenResponse };
}

const REFRESH_EARLY_MS = 5 * 60 * 1000;
const expiryOf = (t: NotionTokenResponse) => (typeof t.expires_in === 'number' ? Date.now() + t.expires_in * 1000 : undefined);

/**
 * A member's OAuth tokens for one import, held in memory only (never stored). Refreshes ahead of
 * time if Notion told us the expiry, and on a 401 otherwise. A refresh rotates both tokens, so the
 * new pair replaces the old one before any request continues.
 */
export function oauthTokenSource(oauth: NonNullable<ReturnType<typeof oauthConfig>>, initial: NotionTokenResponse & { access_token: string }): NotionTokenSource {
  let accessToken = initial.access_token;
  let refreshToken = initial.refresh_token;
  let expiresAt = expiryOf(initial);
  let inFlight: Promise<string> | null = null;

  const refresh = (): Promise<string> => {
    // One refresh at a time: a second caller waits for the same new token.
    inFlight ??= (async () => {
      if (!refreshToken) throw new NotionAuthError('Notion gave no refresh token');
      const { ok, status, token } = await notionTokenRequest(oauth, { grant_type: 'refresh_token', refresh_token: refreshToken });
      if (!ok || !token.access_token) throw new NotionAuthError(`token refresh failed (${token.error ?? status})`);
      accessToken = token.access_token;
      refreshToken = token.refresh_token ?? refreshToken;
      expiresAt = expiryOf(token);
      return accessToken;
    })().finally(() => { inFlight = null; });
    return inFlight;
  };

  return {
    get: async () => (expiresAt && expiresAt - REFRESH_EARLY_MS <= Date.now() ? refresh() : accessToken),
    refresh,
  };
}

const signingKey = () => config.jwt.secret || config.encryptionKey;

export function signState(state: OAuthState): string {
  const body = Buffer.from(JSON.stringify(state)).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', signingKey()).update(body).digest('base64url')}`;
}

/** Anything malformed is just "invalid" — this runs without sign-in, so it must never throw. */
export function verifyState(raw: string): OAuthState | null {
  const [body, mac] = raw.split('.');
  if (!body || !mac) return null;
  const given = Buffer.from(mac);
  const expected = Buffer.from(crypto.createHmac('sha256', signingKey()).update(body).digest('base64url'));
  // Compare byte lengths: timingSafeEqual throws on unequal buffers (a non-ASCII mac has more bytes than characters).
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const state = JSON.parse(Buffer.from(body, 'base64url').toString()) as OAuthState;
    return typeof state.x === 'number' && state.x > Date.now() ? state : null;
  } catch {
    return null;
  }
}

/** The page the Notion consent tab/browser ends on — the user returns to the Spaces app themselves. */
export function finishPage(title: string, message: string, ok: boolean): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Spaces</title>
<style>:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;padding:16px}
main{max-width:440px;text-align:center}.icon{font-size:40px}h1{font-size:20px;margin:8px 0}p{opacity:.8}</style></head>
<body><main><div class="icon">${ok ? '✅' : '⚠️'}</div><h1>${esc(title)}</h1><p>${esc(message)}</p></main></body></html>`;
}

async function collect(job: ImportJob, accessToken: string | NotionTokenSource, personal: PersonalTokenPass): Promise<void> {
  const log = (m: string) => addLog(job, m);
  try {
    await withHeartbeat(job, () => collectAndStage(job, () => collectCombined(job, accessToken, personal, log), log));
  } catch (error) {
    await fail(job, error);
  }
}

/**
 * OAuth + personal access token. The token reads every page the user can see (content comes from it);
 * OAuth lists the pages they have full access to, and the workspace's people (a personal access token
 * can't look anyone up but its own creator, so page owners come from OAuth). Each page they didn't
 * create gets a level: full (in OAuth's list), edit (a write that changes nothing went through) or view.
 */
async function collectCombined(job: ImportJob, oauth: string | NotionTokenSource, personal: PersonalTokenPass, log: (m: string) => void): Promise<NotionCollectResult> {
  const viaOAuth = new NotionApiCollector(oauth);
  const full = await viaOAuth.accessibleIds();
  const users = await viaOAuth.workspaceUsers();
  log(`OAuth: ${full.size} pages you have full access to, ${users.length} Notion users`);

  const viaToken = new NotionApiCollector(personal.token);
  const me = await viaToken.whoAmI();
  const collected = await viaToken.collect(log, users);

  const items = collected.manifest.items;
  const kindOf = new Map(items.map(i => [i.id, i.kind]));
  // A page whose creator isn't on Spaces is imported only by someone with full access (they own it), so for
  // those only the full check matters: no edit write.
  const onSpaces = await runWithContext({ userId: job.userId, workspaceId: job.workspaceId }, () => notionUsersOnSpaces(users, job.workspaceId));
  const access: Record<string, NotionPageAccess> = {};
  let edit = 0;
  let skipped = 0;
  for (const item of items) {
    // A database's rows live inside its canvas, which carries the database's level.
    if (item.parentId && kindOf.get(item.parentId) === 'database') continue;
    if (item.createdById && item.createdById === me.ownerId) continue; // theirs: they own it
    const creatorOnSpaces = Boolean(item.createdById && onSpaces.has(item.createdById));
    // Notion's search can miss pages (e.g. a sub-page shared through its parent), so ask OAuth directly.
    if (full.has(item.id) || await viaOAuth.canRead(item.id, item.kind)) access[item.id] = 'full';
    // Not full and no creator on Spaces: it fails — unless it's already in Spaces, then it's joined like any page.
    else if (!creatorOnSpaces && !(await runWithContext({ userId: job.userId, workspaceId: job.workspaceId }, () => canvasCreator(item.id, job.workspaceId)))) skipped++;
    else if (await viaToken.canEdit(item.id, item.kind)) { access[item.id] = 'edit'; edit++; }
    // Notion returns a page's comments only where the token can comment: reading them told us (no extra call).
    else if (item.kind === 'page' && collected.commentsDenied && !collected.commentsDenied.has(item.id)) access[item.id] = 'comment';
    else access[item.id] = 'view';
  }
  const counts = Object.values(access);
  log(`Your access to others' pages: ${counts.filter(a => a === 'full').length} full, ${edit} can edit, ${counts.filter(a => a === 'comment').length} can comment, ${counts.filter(a => a === 'view').length} view only (edit checked with a write that changes nothing)${skipped ? `; ${skipped} won't be imported (creator not on Spaces, no full access)` : ''}`);
  job.access = access;
  return collected;
}

async function collectAndStage(job: ImportJob, read: () => Promise<NotionCollectResult>, log: (m: string) => void): Promise<void> {
  const collected = await read();
  job.stagingDir = collected.dir; // removed when the import ends, whatever the outcome
  log(`Collected ${collected.pages} pages, ${collected.databases} databases, ${collected.files} files, ${collected.manifest.users.length} Notion users`);
  collected.warnings.forEach(w => log(`! ${w}`));
  collected.failures.forEach(f => log(`✗ ${f.what} "${f.title}": ${f.reason}`));
  if (collected.pages + collected.databases === 0) {
    throw new Error('Your personal access token can see no pages in this Notion workspace.');
  }
  // Wait here for Organise. The importer places the pages they'll own (created them, or full access with no creator on Spaces).
  job.pages = await runWithContext({ userId: job.userId, workspaceId: job.workspaceId }, () =>
    listNotionPages(collected.dir, job.workspaceId, job.userId, job.access ?? {}));
  const own = job.pages.filter(p => p.canPlace); // Organise shows only these
  const ownKeys = new Set(own.map(p => p.key));
  const top = own.filter(p => !p.parentKey || !ownKeys.has(p.parentKey)).length; // under someone else's page = top-level for them
  // The review can take days and Approve may reach another pod: keep the pages in the bucket.
  if (remoteStagingEnabled()) {
    job.stagingPrefix = await uploadStaging(collected.dir, job.id);
    await removeLocalStaging(job);
  } else {
    localStaging.set(job.id, collected.dir); // without the bucket, Approve must reach this pod
  }
  job.status = 'awaiting_review';
  log(`Waiting for you to organise: ${top} top-level pages`);
  await persist(job, true);
  // They may have left the Notion page while it was reading: a toast and an Activity item bring them back.
  void notifyNotionImportReady(job, own.length);
}

export async function ingest(job: ImportJob, plan: NotionImportPlan): Promise<void> {
  try {
    // The staged pages are plaintext read straight from Notion: refused while the migration gateway is on.
    refuseDirectRead('Notion import');
    job.status = 'ingesting';
    await persist(job, true);
    await withHeartbeat(job, async () => {
      job.stagingDir ??= localStaging.get(job.id);
      if (!job.stagingDir && job.stagingPrefix) job.stagingDir = await downloadStaging(job.stagingPrefix);
      if (!job.stagingDir) throw new Error('The collected pages are no longer available — start the import again.');
      const dir = job.stagingDir;
      const events: NotionImportEvents = { waiting: [], arrived: [] };
      await runWithContext({ userId: job.userId, workspaceId: job.workspaceId }, async () => {
        const target = await resolveNotionImportTarget({ userId: job.userId, workspaceId: job.workspaceId });
        job.summary = await importNotionTree(dir, target, plan, events);
      });
      await tellWaiting(job, events);
    });
    job.status = 'completed';
    job.finishedAt = Date.now();
    await removeStaging(job);
    await persist(job, true);
  } catch (error) {
    await fail(job, error);
  }
}

/**
 * Pages that failed here wait for someone to bring them in; pages this import brought in for the first time
 * tell whoever was waiting on them. Their own "now in Spaces" items for pages they now reached are done.
 */
async function tellWaiting(job: ImportJob, events: NotionImportEvents): Promise<void> {
  try {
    await notionJobStore.addWaiting(job.workspaceId, events.waiting, job.userId);
    const waiting = await notionJobStore.takeWaiting(job.workspaceId, events.arrived.map(p => p.key));
    for (const [pageKey, users] of waiting) {
      for (const [userId, title] of Object.entries(users)) {
        if (userId !== job.userId) await notifyNotionPageAvailable(userId, job.workspaceId, pageKey, title);
      }
    }
    const reached = (job.pages ?? []).map(p => p.key).filter(key => !events.waiting.some(w => w.key === key));
    await clearNotionPageAvailable(job.userId, job.workspaceId, reached);
  } catch (err) {
    addLog(job, `! Could not record or send "now in Spaces" notices: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function fail(job: ImportJob, error: unknown): Promise<void> {
  job.status = 'failed';
  job.error = error instanceof Error ? error.message : String(error);
  job.finishedAt = Date.now();
  logger.error('[NotionMigration] Import failed', error, { jobId: job.id });
  await removeStaging(job);
  await persist(job, true);
}

/** The pages and files read from Notion are only needed until the import ends. */
export async function removeStaging(job: ImportJob): Promise<void> {
  await removeLocalStaging(job);
  if (!job.stagingPrefix) return;
  const prefix = job.stagingPrefix;
  delete job.stagingPrefix;
  await deleteStaging(prefix).catch(err => logger.warn('[NotionMigration] Could not remove staged pages from the bucket', { jobId: job.id, err: String(err) }));
}

async function removeLocalStaging(job: ImportJob): Promise<void> {
  localStaging.delete(job.id);
  if (!job.stagingDir) return;
  const dir = job.stagingDir;
  delete job.stagingDir;
  await fs.rm(dir, { recursive: true, force: true }).catch(err => logger.warn('[NotionMigration] Could not remove staged pages', { jobId: job.id, err: String(err) }));
}

