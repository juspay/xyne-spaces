/**
 * Bot notes: Spaces' signed word that an agent's bot is needed, and where. Spaces makes one when it
 * sends claw-auth an event, a card click, a chat or a run it starts itself; claw-auth sends it back,
 * in the same header, on the /api/claw-agents/service routes. The install comes from the note.
 *
 * Header `x-claw-bot-note: <JWT>`, typ "claw-bot-note+jwt", claims { iss and aud "xyne-spaces" /
 * "xyne-spaces-api", app, bot, ws, kind, person?, channel?, thread?, msg?, iat, exp, jti }.
 * `person` is absent when nobody triggered the run. A note lasts a day.
 */

import { randomUUID } from 'crypto';
import { z } from 'zod';
import type { AgentInstall } from './agentApps';
import { SPACES_API_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from './jwt';

export const BOT_NOTE_HEADER = 'x-claw-bot-note';
const BOT_NOTE_TYP = 'claw-bot-note+jwt';
const DAY_SECONDS = 24 * 60 * 60;

const NoteClaims = z.object({
  app: z.string().min(1),
  bot: z.string().min(1),
  ws: z.string().min(1),
  kind: z.enum(['event', 'automation', 'chat', 'call']),
  person: z.string().min(1).optional(),
  channel: z.string().min(1).optional(),
  thread: z.string().min(1).optional(),
  msg: z.string().min(1).optional(),
});
type NoteClaims = z.infer<typeof NoteClaims>;

/** What a note is for, beyond the install. */
export type BotNotePlace = Pick<NoteClaims, 'kind' | 'person' | 'channel' | 'thread' | 'msg'>;

export type BotNoteInstall = Pick<AgentInstall, 'appId' | 'botUserId' | 'workspaceId'>;

/** `{ 'x-claw-bot-note': <note> }` for the agent's install, or `{}` without a signing key. */
export function botNoteHeader(install: BotNoteInstall, place: BotNotePlace): Record<string, string> {
  const now = Math.floor(Date.now() / 1000);
  const claims: NoteClaims = { app: install.appId, bot: install.botUserId, ws: install.workspaceId, ...place };
  const note = signSpacesJwt(
    { ...claims, iss: SPACES_ISSUER, aud: SPACES_API_AUDIENCE, iat: now, exp: now + DAY_SECONDS, jti: randomUUID() },
    BOT_NOTE_TYP
  );
  return note ? { [BOT_NOTE_HEADER]: note } : {};
}

/** The install a note names; null when the note isn't valid. Whether it is still live is the caller's check. */
export function readBotNote(note: unknown): BotNoteInstall | null {
  const result = verifyEs256(note, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: SPACES_API_AUDIENCE,
    typ: BOT_NOTE_TYP,
    maxLifetimeSeconds: DAY_SECONDS,
  });
  if (typeof result === 'string') return null;
  const claims = NoteClaims.safeParse(result.payload);
  if (!claims.success) return null;
  const { app, bot, ws } = claims.data;
  return { appId: app, botUserId: bot, workspaceId: ws };
}
