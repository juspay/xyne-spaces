import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { agentBotDirectoryUser, agentBotFindUsers, agentBotGroupsByAlias, agentBotUserRole, findAgentBotInstall } from '@/bypassAcl/workspace/claw';
import { BindBody, bindClawUser, mintPasskeyVouch, VouchBody } from '@/claw/passkeyVouch';
import { ClawAgentError, mintAgentAppToken } from '@/claw/agentApps';
import { BOT_NOTE_HEADER, personBotNote, readBotNote } from '@/claw/botNote';
import { mintClawUserToken } from '@/services/clawUserToken';

/**
 * /api/claw-agents (claw/routes.ts before): Claw agents, which are Spaces apps with an AGENT bot
 * (claw/agentApps.ts).
 *
 * Service routes (`claw-service` login: claw-auth's signed assertion, claw/serviceAuth.ts):
 *   POST /service/app-token { appId, workspaceId, botUserId }   a 10-minute token for that agent install
 *                           (and `read: 'public', forUser`: a token for public content only, claw/publicOnly.ts)
 *   GET  /service/users/:id?appId=&workspaceId=&botUserId=      one user of that workspace (minimal fields)
 *   GET  /service/users?appId=&workspaceId=&botUserId=&name= | email= | handle=   mention lookup (≤ 2 active users)
 *   GET  /service/groups?appId=&workspaceId=&botUserId=&alias=  mention lookup (≤ 2 active groups)
 * A bot note in `x-claw-bot-note` (claw/botNote.ts) says which workspace claw-auth may act in: the ids
 * must name an agent there, and without a note the answer is 403. Spaces checks the install and reads for
 * that bot (bypassAcl/workspace/claw.ts), so the answer covers only that workspace.
 *
 * Agents call the app API itself, /api/apps, with their 10-minute app token (authenticateApp
 * accepts it), through the ingress transit proxy.
 *
 * User routes (Spaces session):
 *   POST /passkey-vouch                              vouch for my first Claw passkey { challenge, passkey }
 *
 * claw-auth for a user (`claw-session` login: its assertion and that user's Claw session token):
 *   POST /claw-user-binding                          bind the user's Claw user id to them { clawUserId }
 *   POST /bot-note                                   a one-day bot note for the user's workspace
 *   POST /user-token                                 a Claw user token for a run they start on Claw's chat page
 *
 * Adding an agent to a workspace uses the normal app routes (/api/app-management create,
 * permissions, install, upload-picture): installApp makes the bot AGENT when claw-auth says the
 * app is its agent.
 *
 * Every refusal is `{ success: false, error }`, as before; anything unexpected is logged and
 * answers 500 `{ success: false, error: 'Internal error' }`.
 */

const refuse = (status: number, error: string) => new ContractError(status, { success: false, error });

/** Runs a handler with the routes' error answers: a ClawAgentError's own status, else a logged 500. */
async function answering<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ContractError) throw error;
    if (error instanceof ClawAgentError) throw refuse(error.status, error.message);
    logger.error('[ClawAgents] request failed', { error: error instanceof Error ? error.message : String(error) });
    throw refuse(500, 'Internal error');
  }
}

/** A query value as the routes read it: a string, trimmed; anything else (missing, repeated) is ''. */
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

type InstallNames = { appId?: unknown; workspaceId?: unknown; botUserId?: unknown };

/**
 * The agent install claw-auth names (`appId`, `workspaceId`, `botUserId`), when its bot note or job
 * ticket (`x-claw-bot-note` header) is for that workspace.
 */
async function installClaim(headers: Record<string, unknown>, names: InstallNames): Promise<{ appId: string; workspaceId: string; botUserId: string }> {
  const claim = { appId: str(names.appId), workspaceId: str(names.workspaceId), botUserId: str(names.botUserId) };
  if (!claim.appId || !claim.workspaceId || !claim.botUserId) throw new ClawAgentError('appId, workspaceId and botUserId are required', 400);
  const note = readBotNote(headers[BOT_NOTE_HEADER]);
  // 403s, not 404s: claw-auth takes a 404 as the agent being removed.
  if (note && note.workspaceId !== claim.workspaceId) throw new ClawAgentError('the bot note is for another workspace', 403);
  // A job's ticket: only while the person who approved the job is active in that workspace.
  if (note && (!note.orgMemberId || found(await agentBotFindUsers(claim, { orgMemberId: note.orgMemberId })).length)) return claim;
  logger.warn('[ClawAgents] asked for without a valid bot note', { appId: claim.appId, workspaceId: claim.workspaceId });
  throw new ClawAgentError('a valid bot note is required', 403);
}

/** A directory read's value; 404 when the named bot isn't the agent's live install there. */
function found<T>(out: { value: T } | null): T {
  if (!out) throw new ClawAgentError('agent not active in this workspace', 404);
  return out.value;
}

// ── Service routes (claw-auth) ────────────────────────────────────────────────

/** POST /api/claw-agents/service/app-token: a 10-minute app token for the agent's install. */
export const clawAgentAppToken = controller(api.clawAgents.appToken, async ({ body, headers }) =>
  answering(async () => {
    const { read, forUser, ...names } = (body ?? {}) as InstallNames & { read?: unknown; forUser?: unknown };
    if (read !== undefined && read !== 'public') throw new ClawAgentError("read must be 'public' when given", 400);
    const claim = await installClaim(headers, names);
    const install = await findAgentBotInstall(claim);
    if (!install) throw new ClawAgentError('agent not active in this workspace', 404);
    // The person whose run it is: a guest may read only the public channels they were given.
    const role = read === 'public' ? found(await agentBotUserRole(claim, str(forUser))) : undefined;
    if (role === null) throw new ClawAgentError('forUser must be a user of this workspace', 400);
    const issued = mintAgentAppToken(install, { publicOnly: read === 'public', guest: role === 'GUEST' ? str(forUser) : undefined });
    if (!issued) throw new ClawAgentError('Spaces signing key not configured', 503);
    return {
      success: true as const,
      token: issued.token,
      expiresAt: issued.expiresAt,
      botUserId: install.botUserId,
      installedAppId: install.installedAppId,
      ...(read === 'public' ? { read: 'public' as const } : {}),
    };
  }),
);

/** GET /api/claw-agents/service/users: active users by exactly one of name, email, handle (≤ 2). */
export const clawAgentDirectoryUsers = controller(api.clawAgents.users, async ({ query, headers }) =>
  answering(async () => {
    const [name, email, handle] = [str(query.name), str(query.email), str(query.handle)];
    if ([name, email, handle].filter(Boolean).length !== 1) throw new ClawAgentError('give exactly one of name, email, handle', 400);
    const users = found(await agentBotFindUsers(await installClaim(headers, query), name ? { name } : email ? { email } : { handle }));
    return { success: true as const, users };
  }),
);

/** GET /api/claw-agents/service/users/:id: one user of the agent's workspace. */
export const clawAgentDirectoryUser = controller(api.clawAgents.user, async ({ params, query, headers }) =>
  answering(async () => {
    const user = found(await agentBotDirectoryUser(await installClaim(headers, query), params.id));
    if (!user) throw new ClawAgentError('user not found', 404);
    return { success: true as const, user };
  }),
);

/** GET /api/claw-agents/service/groups: active user groups by mention alias (≤ 2). */
export const clawAgentDirectoryGroups = controller(api.clawAgents.groups, async ({ query, headers }) =>
  answering(async () => {
    const alias = str(query.alias);
    if (!alias) throw new ClawAgentError('alias is required', 400);
    return { success: true as const, groups: found(await agentBotGroupsByAlias(await installClaim(headers, query), alias)) };
  }),
);

// ── User routes (Spaces session) ──────────────────────────────────────────────

/**
 * POST /api/claw-agents/passkey-vouch: Spaces' vouch for the user's first Claw passkey
 * (claw/passkeyVouch.ts), for that passkey and the data plane's register challenge. On the user's
 * own Spaces session only; 403 "sign-in-again" when it has ended.
 */
export const clawAgentPasskeyVouch = controller(api.clawAgents.passkeyVouch, async ({ body, user }) =>
  answering(async () => {
    const parsed = VouchBody.safeParse(body ?? {});
    if (!parsed.success) throw new ClawAgentError('challenge and passkey are required', 400);
    const out = await mintPasskeyVouch(user!, parsed.data);
    if (!out.ok) throw refuse(out.status, out.error);
    logger.info('[ClawAgents] passkey vouch issued', { userId: user!.id });
    return { success: true as const, spacesVouch: out.spacesVouch };
  }),
);

/**
 * POST /api/claw-agents/claw-user-binding: binds the user's Claw user id to them, once
 * (claw/passkeyVouch.ts), so their first-passkey vouch names it. claw-auth calls it on the user's
 * Claw session token, signed as claw-auth (the `claw-session` login): a browser alone can't bind
 * an id to itself. An id bound to someone else is refused with 409.
 */
export const clawAgentUserBinding = controller(api.clawAgents.clawUserBinding, async ({ body, user }) =>
  answering(async () => {
    const parsed = BindBody.safeParse(body ?? {});
    if (!parsed.success) throw new ClawAgentError('clawUserId is required', 400);
    const out = await bindClawUser(user!, parsed.data.clawUserId);
    if (!out.ok) {
      logger.warn('[ClawAgents] claw user binding refused', { userId: user!.id, clawUserId: parsed.data.clawUserId, error: out.error });
      throw refuse(out.status, out.error);
    }
    return { success: true as const };
  }),
);

/**
 * POST /api/claw-agents/bot-note: the user's bot note (claw/botNote.ts) for their workspace, for a
 * day. claw-auth calls it for the user its Claw session token names.
 */
export const clawAgentPersonBotNote = controller(api.clawAgents.botNote, async ({ user }) =>
  answering(async () => {
    if (!user!.workspaceId) throw new ClawAgentError('no workspace', 400);
    const note = personBotNote({ id: user!.id, workspaceId: user!.workspaceId });
    if (!note) throw new ClawAgentError('Spaces signing key not configured', 503);
    return { success: true as const, note };
  }),
);

/**
 * POST /api/claw-agents/user-token: the user's Claw user token (services/clawUserToken.ts), for a run
 * they start on Claw's own chat page. claw-auth calls it for the user its Claw session token names, so
 * a browser never gets one.
 */
export const clawAgentPersonUserToken = controller(api.clawAgents.userToken, async ({ user }) =>
  answering(async () => {
    const { id: sub, workspaceId, memberId } = user!;
    if (!workspaceId || !memberId) throw new ClawAgentError('no workspace', 400);
    const token = mintClawUserToken({ sub, workspaceId, memberId });
    if (!token) throw new ClawAgentError('Claw user access is not set up', 503);
    return { success: true as const, token };
  }),
);
