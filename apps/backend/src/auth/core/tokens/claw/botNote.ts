/**
 * Bot notes: Spaces' signed word that an agent's bot is needed, and where. Spaces makes one when it
 * sends claw-auth an event, a card click, a chat, a PR change or a run it starts itself, and gives a signed-in
 * person one on /api/claw-agents/bot-note. claw-auth sends it back, in the same header, on the
 * /api/claw-agents/service routes. It is good for the agents installed in its workspace: an agent
 * may call another one there.
 *
 * Header `x-claw-bot-note: <JWT>`, typ "claw-bot-note+jwt", claims { iss and aud "xyne-spaces" /
 * "xyne-spaces-api", ws, kind, app?, bot?, person?, channel?, thread?, msg?, iat, exp, jti }.
 * `person` is absent when nobody triggered the run; `app` and `bot` on a person's own note and a PR's. A note
 * lasts a day.
 *
 * A scheduled job runs with nobody there, so its note comes from Claw's data plane: a job ticket, in
 * the same header, for each run a person's passkey approval started. Typ "claw-job-ticket+jwt",
 * claims { iss "xyne-claw-data-plane", aud "xyne-spaces-api", ws, om, job, iat, exp, jti }: `ws` the
 * workspace they approved, `om` the org member Spaces vouched for when the passkey was made.
 */

import { randomUUID } from 'crypto';
import { z } from 'zod';
import type { AgentInstall } from '@/claw/agentApps';
import { DATA_PLANE_ISSUER, dataPlanePublicKey, SPACES_API_AUDIENCE, SPACES_ISSUER, signSpacesJwt, spacesPublicKey, verifyEs256 } from '@/auth/core/s2s/serviceKeys';

export const BOT_NOTE_HEADER = 'x-claw-bot-note';
const BOT_NOTE_TYP = 'claw-bot-note+jwt';
const JOB_TICKET_TYP = 'claw-job-ticket+jwt';
/** A run's notes last through its queues, its retries and its reply. */
export const BOT_NOTE_LIFETIME_SECONDS = 24 * 60 * 60;

const NoteClaims = z.object({
  app: z.string().min(1).optional(),
  bot: z.string().min(1).optional(),
  ws: z.string().min(1),
  kind: z.enum(['event', 'automation', 'chat', 'call', 'person']),
  person: z.string().min(1).optional(),
  channel: z.string().min(1).optional(),
  thread: z.string().min(1).optional(),
  msg: z.string().min(1).optional(),
});
type NoteClaims = z.infer<typeof NoteClaims>;

const TicketClaims = z.object({ ws: z.string().min(1), om: z.string().min(1) });

/** What a note is for, beyond the install. */
export type BotNotePlace = Pick<NoteClaims, 'kind' | 'person' | 'channel' | 'thread' | 'msg'>;

export type BotNoteInstall = Pick<AgentInstall, 'appId' | 'botUserId' | 'workspaceId'>;

function signNote(claims: NoteClaims): string | undefined {
  const now = Math.floor(Date.now() / 1000);
  return signSpacesJwt({ ...claims, iss: SPACES_ISSUER, aud: SPACES_API_AUDIENCE, iat: now, exp: now + BOT_NOTE_LIFETIME_SECONDS, jti: randomUUID() }, BOT_NOTE_TYP);
}

/** `{ 'x-claw-bot-note': <note> }` for the agent's install, or `{}` without a signing key. */
export function botNoteHeader(install: BotNoteInstall, place: BotNotePlace): Record<string, string> {
  const note = signNote({ app: install.appId, bot: install.botUserId, ws: install.workspaceId, ...place });
  return note ? { [BOT_NOTE_HEADER]: note } : {};
}

/** A signed-in person's own note for their workspace; undefined without a signing key. */
export function personBotNote(user: { id: string; workspaceId: string }): string | undefined {
  return signNote({ ws: user.workspaceId, kind: 'person', person: user.id });
}

/** What a note says: its workspace, and for a job ticket whose job it is. */
export interface BotNote {
  workspaceId: string;
  /** The org member who approved the job. */
  orgMemberId?: string;
}

/** Null when the note isn't valid. Whether the member is still active is the caller's check. */
export function readBotNote(note: unknown): BotNote | null {
  const result = verifyEs256(note, spacesPublicKey, {
    issuer: SPACES_ISSUER,
    audience: SPACES_API_AUDIENCE,
    typ: BOT_NOTE_TYP,
    maxLifetimeSeconds: BOT_NOTE_LIFETIME_SECONDS,
  });
  if (typeof result === 'string') return readJobTicket(note);
  const claims = NoteClaims.safeParse(result.payload);
  return claims.success ? { workspaceId: claims.data.ws } : null;
}

function readJobTicket(ticket: unknown): BotNote | null {
  const result = verifyEs256(ticket, dataPlanePublicKey, {
    issuer: DATA_PLANE_ISSUER,
    audience: SPACES_API_AUDIENCE,
    typ: JOB_TICKET_TYP,
    maxLifetimeSeconds: BOT_NOTE_LIFETIME_SECONDS,
  });
  if (typeof result === 'string') return null;
  const claims = TicketClaims.safeParse(result.payload);
  return claims.success ? { workspaceId: claims.data.ws, orgMemberId: claims.data.om } : null;
}
