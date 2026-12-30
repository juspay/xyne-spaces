import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Claw agents (/claw-agents/...): Claw agents are Spaces apps with an AGENT bot ───────────
// (claw/agentApps.ts). The service routes are claw-auth's (`claw-service` login: its signed
// one-shot assertion in `x-service-assertion`, auth/core/s2s/serviceAssertion.ts); they name the agent install
// claw-auth acts for (`appId`, `workspaceId`, `botUserId`, with a bot note for that workspace in
// `x-claw-bot-note`) and Spaces reads as that bot, so every answer covers only that workspace. The
// user routes take the Spaces session; the Claw user binding is claw-auth calling on the user's own
// session, so it also checks claw-auth's assertion.
// Bodies and queries are checked by the handlers, as before: their 400 `{ success: false, error }`.
// Every refusal is `{ success: false, error }` (the logins' own: `{ error }`).

/** The agent install claw-auth acts for (query of the directory reads); each required, checked by the handler. */
const installQuery = {
  appId: z.unknown().optional(),
  workspaceId: z.unknown().optional(),
  botUserId: z.unknown().optional(),
};

/** A user of the agent's workspace, minimal fields (claw/directory.ts DirectoryUser). */
export const clawDirectoryUser = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  spacesOrgMemberId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  spacesOrgId: z.string().nullable(),
  status: z.string(),
});

/** A mention-lookup hit: at most 2, so a caller can tell one match from an ambiguous one. */
export const clawUserHit = z.object({ id: z.string(), name: z.string() });

/** A user group found by its mention alias. */
export const clawGroupHit = z.object({ id: z.string(), name: z.string(), alias: z.string().nullable() });

/** `/claw-agents`. Key order is the mount order. */
export const clawAgents = route('/claw-agents', {
  /**
   * A 10-minute app token for the agent install `{ appId, workspaceId, botUserId }` (claw-auth), in the
   * workspace of its bot note or a scheduled job's ticket (`x-claw-bot-note`); the agent uses it on /api/apps.
   * 403 for another workspace than the note's, or a required note that is missing or invalid. 404 when the agent is not active in that workspace, 503
   * when Spaces has no signing key.
   */
  appToken: {
    method: 'POST',
    path: '/service/app-token',
    body: z.unknown(),
    response: z.object({
      success: z.literal(true),
      token: z.string(),
      /** Epoch seconds. */
      expiresAt: z.number(),
      botUserId: z.string(),
      installedAppId: z.string(),
    }),
  },
  /** Mention lookup: active users by exactly one of `name`, `email`, `handle` (at most 2). */
  users: {
    method: 'GET',
    path: '/service/users',
    query: z.object({
      ...installQuery,
      name: z.unknown().optional(),
      email: z.unknown().optional(),
      handle: z.unknown().optional(),
    }),
    response: z.object({ success: z.literal(true), users: z.array(clawUserHit) }),
  },
  /** One user of the agent's workspace; 404 `user not found`. */
  user: {
    method: 'GET',
    path: '/service/users/:id',
    params: z.object({ id: z.string() }),
    query: z.object(installQuery),
    response: z.object({ success: z.literal(true), user: clawDirectoryUser }),
  },
  /** Mention lookup: active user groups by `alias` (at most 2). */
  groups: {
    method: 'GET',
    path: '/service/groups',
    query: z.object({ ...installQuery, alias: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), groups: z.array(clawGroupHit) }),
  },
  /**
   * Spaces' vouch for the signed-in user's first Claw passkey `{ challenge, passkey }`: the data
   * plane's register challenge (base64url) and the SHA-256 hex of the passkey's attestation object.
   * 403 `sign-in-again` when the session has ended.
   */
  passkeyVouch: {
    method: 'POST',
    path: '/passkey-vouch',
    body: z.object({ challenge: z.unknown().optional(), passkey: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), spacesVouch: z.string() }),
  },
  /**
   * The website's origin (`FRONTEND_URL`), where Claw's passkeys are used. The desktop app, served
   * from its own host, opens its approval page there.
   */
  webOrigin: {
    method: 'GET',
    path: '/web-origin',
    response: z.object({ success: z.literal(true), origin: z.string() }),
  },
  /**
   * Binds Claw user `clawUserId` to the signed-in user, once (claw-auth, with its service
   * assertion and the user's Claw session token). 403 `sign-in-again`, 409 `bound-to-another-person`.
   */
  clawUserBinding: {
    method: 'POST',
    path: '/claw-user-binding',
    body: z.object({ clawUserId: z.unknown().optional() }),
    response: z.object({ success: z.literal(true) }),
  },
  /**
   * The user's bot note for their workspace (claw-auth, for the user its Claw session token names), for a day. 503 when Spaces has no signing key.
   */
  botNote: {
    method: 'POST',
    path: '/bot-note',
    response: z.object({ success: z.literal(true), note: z.string() }),
  },
  /**
   * `collectionIds` are all the collections an agent is granted: the private ones are shared with its bot, as
   * viewer (claw-auth, for the user its Claw session token names, who must have access to them; others are
   * left out of `shared`), and earlier shares of this route for collections not listed end (`unshared`).
   */
  shareCollections: {
    method: 'POST',
    path: '/share-collections',
    body: z.object({ appId: z.string().min(1), collectionIds: z.array(z.string()).max(500) }),
    response: z.object({ success: z.literal(true), shared: z.array(z.string()), unshared: z.array(z.string()) }),
  },
});
