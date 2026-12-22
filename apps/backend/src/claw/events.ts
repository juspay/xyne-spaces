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
 */

import { createHash, randomUUID } from 'crypto';
import { config } from '@/config/env';
import { findActiveAgentInstallRows } from '@/bypassAcl/workspace/claw';
import { logger } from '@/utils/logger';
import type { BaseAppEvent } from '@/apps/types';
import { externalBody } from '@/services/encryption/egress';
import { CLAW_AUTH_AUDIENCE, CLAW_EVENT_TYP, DATA_PLANE_AUDIENCE, SPACES_ISSUER, signSpacesJwt } from './jwt';
import type { AgentInstall } from './agentApps';
import { runApprovalFor } from './runApproval';

export const CLAW_EVENT_HEADER = 'x-spaces-event';
export { CLAW_EVENT_TYP };
const EVENT_TOKEN_LIFETIME_SECONDS = 300;
const DISPATCH_TIMEOUT_MS = 15_000;
/** How long an event is sent again while claw-auth can't check who is calling, and how often. */
const UNAVAILABLE_WAIT_MS = 2 * 60_000;
const UNAVAILABLE_GAP_MS = 5_000;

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

export function bodyHash(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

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

/** claw-auth's 503 when it can't check the caller (verifyAppEvent): nothing of the event was done. */
function refusedBeforeWork(status: number, text: string): boolean {
  return status === 503 && /service authentication unavailable/i.test(text);
}

/**
 * Deliver one event to one Claw agent. Returns the HTTP status and parsed body. Sent again for up
 * to two minutes while claw-auth is unavailable, well inside the five the sender's approval lasts.
 */
export async function dispatchAgentEvent(
  agent: AgentInstall,
  event: BaseAppEvent
): Promise<{ status: number; body: unknown }> {
  const payload = event.payload as unknown as Record<string, unknown>;
  const senderUserId = typeof payload?.userId === 'string' ? payload.userId : undefined;
  // The sender's approval for the run this event starts (claw/runApproval.ts), signed with the body.
  const approval = senderUserId && typeof payload?.messageId === 'string' ? await runApprovalFor(payload.messageId, senderUserId) : undefined;
  // Sealed fields (message content, file names) go as the values they hold, as app webhooks send
  // them (apps/core/eventSubscriptionUtils.ts): JSON.stringify throws on an UnreadableString.
  // With it, which agent the message went to: this one (mintRunAgentToken).
  const runAgent = approval ? mintRunAgentToken(agent.appId, payload.messageId as string) : undefined;
  const body = externalBody(approval ? { ...event, payload: { ...payload, clawRunApproval: approval, ...(runAgent ? { clawRunAgent: runAgent } : {}) } } : event);
  if (typeof payload?.workspaceId === 'string' && payload.workspaceId !== agent.workspaceId) {
    throw new Error('event workspace does not match the agent');
  }
  const until = Date.now() + UNAVAILABLE_WAIT_MS;
  let response: globalThis.Response;
  let text: string;
  for (;;) {
    // A token is good for one request, so each try has its own.
    const token = mintEventToken({ agent, ...(senderUserId ? { senderUserId } : {}), eventType: String(event.eventType), body });
    if (!token) throw new Error('Spaces signing key not configured; cannot deliver agent events');
    response = await fetch(agentEventUrl(agent.appId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CLAW_EVENT_HEADER]: token, 'X-Source': 'XyneSpaces' },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
    });
    text = await response.text().catch(() => '');
    if (!refusedBeforeWork(response.status, text) || Date.now() >= until) break;
    logger.warn('[ClawAgents] claw-auth unavailable; sending the event again', { appId: agent.appId, eventType: event.eventType });
    await new Promise((resolve) => setTimeout(resolve, UNAVAILABLE_GAP_MS));
  }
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
