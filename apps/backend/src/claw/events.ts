/**
 * Spaces → Claw events for Claw agents (apps with an AGENT bot, claw/agentApps.ts): mentions,
 * DMs, card clicks.
 *
 * Instead of the app webhook (HMAC with the app's signing secret, userId in the body), each
 * event carries an event token signed by Spaces that names the sender as `sub` and binds the
 * exact body (`bh` = SHA-256 of the body, hex). claw-auth verifies it with Spaces' public key,
 * checks the hash, and takes the user from the token — never from the body. Normal apps keep
 * the HMAC webhook.
 *
 * Header `x-spaces-event: <JWT>`, typ "claw-event+jwt",
 * claims { iss "xyne-spaces", aud "xyne-claw-auth", sub, ws, app, prp "event:<type>", bh, iat, exp (+5 min), jti }.
 *
 * A message, or a card click, that starts a run also carries Spaces' word for which agent it went
 * to, for Claw's data plane (`clawRunAgent`, mintRunAgentToken): typ "claw-run-agent+jwt", claims
 * { iss "xyne-spaces", aud "xyne-claw-data-plane", msg, app, iat, exp (+5 min), jti }. The person's
 * browser signs the message; this names the agent, so claw-auth can't start that run as another.
 *
 * A run Spaces starts itself (an automation, a desk report, a draft), with no person in it, carries
 * Spaces' word for that instead, in the same body field (mintOwnRunToken): typ "claw-own-run+jwt",
 * claims { iss "xyne-spaces", aud "xyne-claw-data-plane", app, ws, conv?, iat, exp (+1 day), jti }.
 *
 * A mention of a person goes to every agent without its text (only the Digital Twin acts on it, and which agent
 * that is claw-auth knows): `clawTwinMention` holds the text sealed to
 * Claw's data plane and Spaces' word for which message it is and whom it mentions (`sealedMention`): typ
 * "claw-twin-mention+jwt", claims { iss "xyne-spaces", aud "xyne-claw-data-plane", msg, to, text (SHA-256 of the
 * sealed text, hex), iat, exp (+1 hour), jti }.
 *
 * An event that starts a run also carries a bot note (claw/botNote.ts) for the agent's replies.
 */

import { randomUUID } from 'crypto';
import { UserType } from '@xyne/shared';
import { config } from '@/config/env';
import { findActiveAgentInstallRows } from '@/bypassAcl/workspace/claw';
import { logger } from '@/utils/logger';
import { AppEventType, type BaseAppEvent } from '@/apps/types';
import { db } from '@/database/client';
import { externalBody } from '@/services/encryption/egress';
import { transformPayloadForClient } from '@/services/encryption/transformForRecipient';
import { CLAW_AUTH_AUDIENCE, CLAW_EVENT_TYP, DATA_PLANE_AUDIENCE, SPACES_ISSUER, bodyHash, signSpacesJwt } from './jwt';
import type { AgentInstall } from './agentApps';
import { BOT_NOTE_LIFETIME_SECONDS, botNoteHeader } from './botNote';
import { runApprovalFor } from './runApproval';

export const CLAW_EVENT_HEADER = 'x-spaces-event';
export { CLAW_EVENT_TYP };
const EVENT_TOKEN_LIFETIME_SECONDS = 300;
const DISPATCH_TIMEOUT_MS = 15_000;

/**
 * Active Claw agents whose bot user is among `userIds`: a recipient fan-out, so it reads for the
 * sender's workspace (findActiveAgentInstallRows), not as the sender.
 */
export async function agentInstallsForUsers(userIds: string[]): Promise<AgentInstall[]> {
  if (userIds.length === 0) return [];
  const rows = await findActiveAgentInstallRows(userIds);
  return rows.map((r) => ({ appId: r.appId, installedAppId: r.id, botUserId: r.userId, workspaceId: r.user.workspaceId }));
}

const CLAW_RUN_AGENT_TYP = 'claw-run-agent+jwt';

/**
 * Spaces' word to Claw's data plane that message `messageId` went to the agent with app `appId`
 * (plane/devices.rs check_run_agent): the run it starts is that agent's, whatever claw-auth says.
 * Undefined when Spaces has no signing key.
 */
export function mintRunAgentToken(appId: string, messageId: string): string | undefined {
  const now = Math.floor(Date.now() / 1000);
  return signSpacesJwt(
    { iss: SPACES_ISSUER, aud: DATA_PLANE_AUDIENCE, msg: messageId, app: appId, iat: now, exp: now + EVENT_TOKEN_LIFETIME_SECONDS, jti: randomUUID() },
    CLAW_RUN_AGENT_TYP
  );
}

const CLAW_OWN_RUN_TYP = 'claw-own-run+jwt';

/**
 * Spaces' word to Claw's data plane that an event of its own starts one run of the agent installed as
 * `install` (plane/devices.rs check_own_run). One per run asked for, good as long as its bot note: the run
 * may wait in claw-auth's queues and be retried. `conversation`, when given, is the one the run starts
 * in (ownRunConversation.ts). Undefined when Spaces has no signing key.
 */
export function mintOwnRunToken(install: Pick<AgentInstall, 'appId' | 'workspaceId'>, conversation?: string): string | undefined {
  const now = Math.floor(Date.now() / 1000);
  return signSpacesJwt(
    { iss: SPACES_ISSUER, aud: DATA_PLANE_AUDIENCE, app: install.appId, ws: install.workspaceId, ...(conversation ? { conv: conversation } : {}), iat: now, exp: now + BOT_NOTE_LIFETIME_SECONDS, jti: randomUUID() },
    CLAW_OWN_RUN_TYP
  );
}

const CLAW_TWIN_MENTION_TYP = 'claw-twin-mention+jwt';
/** The twin's gate may wait in claw-auth before it asks. */
const TWIN_MENTION_LIFETIME_SECONDS = 3600;

/** An event goes to every agent of a channel: its text is sealed once. */
const sealedMentions = new WeakMap<BaseAppEvent, ReturnType<typeof sealedMention>>();

/**
 * A mention's text for Claw's data plane (plane/twin_gate.rs): the stored ciphertext re-encrypted to the data plane's
 * key, with Spaces' word for its message and the people it mentions. `{}` when it can't be sealed: the event then says
 * only that there was a mention.
 */
async function sealedMention(payload: Record<string, unknown>, workspaceId: string): Promise<{ clawTwinMention?: { content: string; note: string } }> {
  const version = config.xyneClaw.transitKeyVersion;
  if (!version) return {};
  try {
    const stored = JSON.parse(externalBody({ content: payload.content })) as { content?: unknown };
    const { body } = await transformPayloadForClient(stored, { proxyClient: { role: 'claw', version } }, workspaceId);
    const content = body.content;
    if (typeof content !== 'string' || !content.startsWith('ENC:v1|tk-')) return {};
    const now = Math.floor(Date.now() / 1000);
    const note = signSpacesJwt(
      {
        iss: SPACES_ISSUER,
        aud: DATA_PLANE_AUDIENCE,
        msg: payload.messageId,
        to: payload.mentionedUserIds,
        text: bodyHash(content),
        iat: now,
        exp: now + TWIN_MENTION_LIFETIME_SECONDS,
        jti: randomUUID(),
      },
      CLAW_TWIN_MENTION_TYP
    );
    return note ? { clawTwinMention: { content, note } } : {};
  } catch (error) {
    logger.warn('[ClawAgents] a mention goes to the agents without its text', { error: error instanceof Error ? error.message : String(error) });
    return {};
  }
}

/** `event`, a mention of a person, as an agent gets it: its text only sealed (`sealedMention`). */
async function withSealedText(event: BaseAppEvent, workspaceId: string): Promise<BaseAppEvent> {
  const { content, cleanContent: _label, ...rest } = event.payload as unknown as Record<string, unknown>;
  let sealed = sealedMentions.get(event);
  if (!sealed) sealedMentions.set(event, (sealed = sealedMention({ ...rest, content }, workspaceId)));
  return { ...event, payload: { ...rest, ...(await sealed) } } as unknown as BaseAppEvent;
}

export { bodyHash };

/** Event token for `body`, or undefined when Spaces has no signing key. */
export function mintEventToken(args: { agent: AgentInstall; senderUserId?: string; eventType: string; body: string }): string | undefined {
  const now = Math.floor(Date.now() / 1000);
  return signSpacesJwt(
    {
      iss: SPACES_ISSUER,
      aud: CLAW_AUTH_AUDIENCE,
      // A system event with no human sender is attributed to the agent's own bot user.
      sub: args.senderUserId || args.agent.botUserId,
      ws: args.agent.workspaceId,
      app: args.agent.appId,
      prp: `event:${args.eventType}`,
      bh: bodyHash(args.body),
      iat: now,
      exp: now + EVENT_TOKEN_LIFETIME_SECONDS,
      jti: randomUUID(),
    },
    CLAW_EVENT_TYP
  );
}

/** claw-auth endpoint for a Claw agent's events (internal, trusted-config URL). */
export function agentEventUrl(appId: string): string {
  const base = (config.xyneClaw.authUrl || '').replace(/\/+$/, '');
  return `${base}/claw/api/v1/webhook/app/${encodeURIComponent(appId)}`;
}

/**
 * The bot note (claw/botNote.ts) of an event that starts a run: a mention of the agent, a DM, or a
 * mention of a person (the Digital Twin's). `{}` for any other event, which claw-auth only acknowledges,
 * and for an agent's own message: the run it starts uses the note the agent's run had.
 */
async function eventNote(agent: AgentInstall, event: BaseAppEvent): Promise<Record<string, string>> {
  const payload = event.payload as unknown as Record<string, unknown>;
  const id = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
  const place = { kind: 'event' as const, channel: id(payload?.channelId), thread: id(payload?.conversationId), msg: id(payload?.messageId) };
  const toAgent = event.eventType === AppEventType.APP_MENTION || event.eventType === AppEventType.DM;
  if (!toAgent && event.eventType !== AppEventType.USER_MENTIONED) return {};
  const sender = id(payload?.userId);
  try {
    if (sender && (await db.user.findFirst({ where: { id: sender, userType: UserType.AGENT }, select: { id: true } }))) return {};
    // A mention of a person starts a run for each one mentioned, not for the sender: no one person to name.
    return botNoteHeader(agent, toAgent ? { ...place, person: sender } : place);
  } catch (error) {
    // The event is delivered either way.
    logger.warn('[ClawAgents] no bot note for the event', { appId: agent.appId, error: error instanceof Error ? error.message : String(error) });
    return {};
  }
}

/** Deliver one event to one Claw agent. Returns the HTTP status and parsed body. */
export async function dispatchAgentEvent(
  agent: AgentInstall,
  sent: BaseAppEvent
): Promise<{ status: number; body: unknown }> {
  const event = sent.eventType === AppEventType.USER_MENTIONED ? await withSealedText(sent, agent.workspaceId) : sent;
  const payload = event.payload as unknown as Record<string, unknown>;
  const senderUserId = typeof payload?.userId === 'string' ? payload.userId : undefined;
  // The sender's approval for the run this event starts (claw/runApproval.ts), signed with the body.
  const [approval, note] = await Promise.all([
    senderUserId && typeof payload?.messageId === 'string' ? runApprovalFor(payload.messageId, senderUserId) : undefined,
    eventNote(agent, event),
  ]);
  // Sealed fields (message content, file names) go as the values they hold, as app webhooks send
  // them (apps/core/eventSubscriptionUtils.ts): JSON.stringify throws on an UnreadableString.
  // With it, which agent the message went to: this one (mintRunAgentToken).
  const runAgent = approval ? mintRunAgentToken(agent.appId, payload.messageId as string) : undefined;
  const body = externalBody(approval ? { ...event, payload: { ...payload, clawRunApproval: approval, ...(runAgent ? { clawRunAgent: runAgent } : {}) } } : event);
  if (typeof payload?.workspaceId === 'string' && payload.workspaceId !== agent.workspaceId) {
    throw new Error('event workspace does not match the agent');
  }
  const token = mintEventToken({ agent, ...(senderUserId ? { senderUserId } : {}), eventType: String(event.eventType), body });
  if (!token) throw new Error('Spaces signing key not configured; cannot deliver agent events');

  const response = await fetch(agentEventUrl(agent.appId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [CLAW_EVENT_HEADER]: token, ...note, 'X-Source': 'XyneSpaces' },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
  });
  const text = await response.text().catch(() => '');
  if (!response.ok) throw new Error(`agent event delivery failed with status ${response.status}`);
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    /* keep raw text */
  }
  logger.info('[ClawAgents] event delivered', { appId: agent.appId, eventType: event.eventType, status: response.status });
  return { status: response.status, body: parsed };
}

/** claw-auth endpoint for a click on a flow card an agent posted. */
export function agentFlowActionUrl(appId: string): string {
  const base = (config.xyneClaw.authUrl || '').replace(/\/+$/, '');
  return `${base}/claw/api/v1/flow/app/${encodeURIComponent(appId)}/action`;
}

/**
 * Send a flow-card click to the agent that posted the card. Same body as an app
 * flow action; instead of the app HMAC it carries an event token naming the
 * user who clicked (`sub`) and binding the body. Returns the raw response so
 * the caller handles errors and the next screen exactly as for apps.
 */
export async function postAgentFlowAction(
  agent: AgentInstall,
  clickingUserId: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<globalThis.Response> {
  const token = mintEventToken({ agent, senderUserId: clickingUserId, eventType: 'flow_action', body });
  if (!token) throw new Error('Spaces signing key not configured; cannot deliver agent flow actions');
  return fetch(agentFlowActionUrl(agent.appId), {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', [CLAW_EVENT_HEADER]: token, 'X-Xyne-Event': 'flow_action', 'X-Source': 'XyneSpaces' },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });
}
