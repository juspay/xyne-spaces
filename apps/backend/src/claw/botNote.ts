/**
 * Bot notes: Spaces' signed word that an agent's bot is needed, and where. Spaces makes one when it
 * sends claw-auth an event, a card click, a chat or a run it starts itself, and gives a signed-in
 * person one on /api/claw-agents/bot-note. claw-auth sends it back, in the same header, on the
 * /api/claw-agents/service routes. It is good for the agents installed in its workspace: an agent
 * may call another one there.
 *
 * Header `x-claw-bot-note: <JWT>`, typ "claw-bot-note+jwt", claims { iss and aud "xyne-spaces" /
 * "xyne-spaces-api", ws, kind, app?, bot?, person?, channel?, thread?, msg?, iat, exp, jti }.
 * `person` is absent when nobody triggered the run; `app` and `bot` on a person's own note. A note
 * lasts a day; a `job` note, for the scheduled jobs a person approves, 90 days while they are active.
 */

import { randomUUID } from 'crypto';
import { z } from 'zod';
import type { AgentInstall } from './agentApps';
import { SPACES_API_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from './jwt';

export const BOT_NOTE_HEADER = 'x-claw-bot-note';
const BOT_NOTE_TYP = 'claw-bot-note+jwt';
const DAY_SECONDS = 24 * 60 * 60;
const JOB_SECONDS = 90 * DAY_SECONDS;

const NoteClaims = z.object({
  app: z.string().min(1).optional(),
  bot: z.string().min(1).optional(),
  ws: z.string().min(1),
  kind: z.enum(['event', 'automation', 'chat', 'call', 'person', 'job']),
  person: z.string().min(1).optional(),
  channel: z.string().min(1).optional(),
  thread: z.string().min(1).optional(),
  msg: z.string().min(1).optional(),
});
type NoteClaims = z.infer<typeof NoteClaims>;

/** What a note is for, beyond the install. */
export type BotNotePlace = Pick<NoteClaims, 'kind' | 'person' | 'channel' | 'thread' | 'msg'>;

export type BotNoteInstall = Pick<AgentInstall, 'appId' | 'botUserId' | 'workspaceId'>;

function signNote(claims: NoteClaims): string | undefined {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + (claims.kind === 'job' ? JOB_SECONDS : DAY_SECONDS);
  return signSpacesJwt({ ...claims, iss: SPACES_ISSUER, aud: SPACES_API_AUDIENCE, iat: now, exp, jti: randomUUID() }, BOT_NOTE_TYP);
}

/** `{ 'x-claw-bot-note': <note> }` for the agent's install, or `{}` without a signing key. */
export function botNoteHeader(install: BotNoteInstall, place: BotNotePlace): Record<string, string> {
  const note = signNote({ app: install.appId, bot: install.botUserId, ws: install.workspaceId, ...place });
  return note ? { [BOT_NOTE_HEADER]: note } : {};
}

/** A signed-in person's own note for their workspace; undefined without a signing key. */
export function personBotNote(user: { id: string; workspaceId: string }, kind: 'person' | 'job'): string | undefined {
  return signNote({ ws: user.workspaceId, kind, person: user.id });
}

/** What a note says: its workspace, the install it names if any, and for a `job` note whose it is. */
export interface BotNote {
  workspaceId: string;
  appId?: string;
  botUserId?: string;
  jobPerson?: string;
}

/** Null when the note isn't valid. Whether the install and the person are still live is the caller's check. */
export function readBotNote(note: unknown): BotNote | null {
  const result = verifyEs256(note, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: SPACES_API_AUDIENCE,
    typ: BOT_NOTE_TYP,
    maxLifetimeSeconds: JOB_SECONDS,
  });
  if (typeof result === 'string') return null;
  const claims = NoteClaims.safeParse(result.payload);
  if (!claims.success) return null;
  const { app, bot, ws, kind, person } = claims.data;
  if (kind === 'job') return person ? { workspaceId: ws, jobPerson: person } : null;
  if (result.payload.exp! - result.payload.iat! > DAY_SECONDS) return null;
  return { workspaceId: ws, ...(app && bot ? { appId: app, botUserId: bot } : {}) };
}
