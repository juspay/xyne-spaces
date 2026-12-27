import { clawApiRequest } from '@/services/claw/clawRequest';
import { providerLink } from '../../../../../../../../../../packages/xyne-claw-shared/browser/links';
import type { CredentialHealth } from '@/services/claw/clawSettingsService';
import {
  clawConnectSignature,
  clawShareSignature,
  clawTypedKeyBox,
  type ClawConnectSigning,
  type CredentialIntake,
} from '@/services/claw/clawDevice';

export interface AgentProviderCredentialStatus {
  readonly provider: string;
  readonly model: string | null;
  readonly baseUrl: string | null;
  readonly authType: string | null;
  readonly reasoningEffort: 'low' | 'medium' | 'high' | null;
  readonly configured: boolean;
  readonly createdByUserId: string | null;
  readonly sharedCredentialId: string | null;
  readonly sharedCredentialName: string | null;
  readonly createdAt: string;
}

export interface SetAgentCredentialPayload {
  provider: string;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  authType?: 'api_key' | 'oauth_token';
  reasoningEffort?: 'low' | 'medium' | 'high' | null;
}

const base = (slug: string): string => `/agents/${encodeURIComponent(slug)}/provider-credentials`;

export async function listAgentProviderCredentials(
  slug: string,
): Promise<AgentProviderCredentialStatus[]> {
  const data = await clawApiRequest<{ providers: AgentProviderCredentialStatus[] }>(base(slug));
  return data.providers;
}

/**
 * Save the agent's provider settings. A typed key never leaves the browser in plain text: it is
 * encrypted to the data plane (the intake endpoint names its key and the agent's row) and signed
 * by this device, approving it with the passkey first when it has to (call from the save click).
 */
export async function setAgentProviderCredential(
  slug: string,
  payload: SetAgentCredentialPayload,
): Promise<unknown> {
  const { apiKey, ...rest } = payload;
  let key: Awaited<ReturnType<typeof clawTypedKeyBox>> | undefined;
  if (apiKey) {
    const query = payload.authType ? `?authType=${encodeURIComponent(payload.authType)}` : '';
    const intake = await clawApiRequest<CredentialIntake>(
      `${base(slug)}/${encodeURIComponent(payload.provider)}/intake${query}`,
    );
    key = await clawTypedKeyBox(intake, {
      value: apiKey,
      ...(payload.baseUrl ? { baseUrl: payload.baseUrl } : {}),
    });
  }
  return clawApiRequest<unknown>(base(slug), {
    method: 'POST',
    body: JSON.stringify({ ...rest, ...(key ? { key } : {}) }),
  });
}

export function verifyAgentProviderCredential(
  slug: string,
  provider: string,
): Promise<CredentialHealth> {
  return clawApiRequest<CredentialHealth>(`${base(slug)}/${encodeURIComponent(provider)}/verify`, {
    method: 'POST',
  });
}

export function deleteAgentProviderCredential(slug: string, provider: string): Promise<unknown> {
  return clawApiRequest<unknown>(`${base(slug)}/${encodeURIComponent(provider)}`, {
    method: 'DELETE',
  });
}

export interface ShareCredentialResult {
  sharedCredentialId: string;
  results: Array<{ agentId: string; slug?: string; ok: boolean; error?: string }>;
}

type ShareStep =
  | ShareCredentialResult
  | {
      needsSignature: true;
      sharedId: string;
      sign: { op: 'share'; from: string; fromAgent?: string; to: string };
    };

/**
 * Share the agent's key with other agents. The data plane copies the key to the new shared row
 * only on this device's signature naming both rows: the first call makes the row and says what to
 * sign, the second signs and copies.
 */
export async function shareAgentProviderCredential(
  slug: string,
  provider: string,
  payload: { name?: string; agentIds: string[] },
): Promise<ShareCredentialResult> {
  const url = `${base(slug)}/${encodeURIComponent(provider)}/share`;
  const first = await clawApiRequest<ShareStep>(url, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!('needsSignature' in first)) return first;
  const deviceSignature = await clawShareSignature(first.sign);
  return clawApiRequest<ShareCredentialResult>(url, {
    method: 'POST',
    body: JSON.stringify({ ...payload, sharedId: first.sharedId, deviceSignature }),
  });
}

export interface AgentOauthFlow {
  url: string;
  state: string;
  expiresIn: number;
}

/**
 * Agent-scoped browser OAuth. Only codex and claude expose these routes — both
 * capture a refreshable token bundle, unlike a pasted key. Anthropic and OpenAI
 * both redirect to a loopback port we don't own, hence the paste-back step.
 */
export interface AgentCopilotDeviceCode {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type AgentCopilotPollStatus = 'approved' | 'pending' | 'slow_down';

/** Copilot uses GitHub's device flow — a code the user types on github.com,
 *  then we poll. No redirect, so nothing to paste back. */
/**
 * Account connections run in the data plane: the start reply names the flow and what to sign to
 * finish it. Kept here between start and finish (by flow; the Copilot device flow by agent).
 */
const pendingConnects = new Map<string, { flow: string; sign: ClawConnectSigning }>();

function rememberConnect(key: string, reply: { flow?: string; sign?: ClawConnectSigning }): void {
  if (reply.flow && reply.sign) pendingConnects.set(key, { flow: reply.flow, sign: reply.sign });
}

async function connectProof(key: string): Promise<{ flow: string; deviceSignature: string }> {
  const pending = pendingConnects.get(key);
  if (!pending) throw new Error('Sign-in expired — start again');
  return {
    flow: pending.flow,
    deviceSignature: await clawConnectSignature(pending.sign, pending.flow),
  };
}

export async function startAgentCopilotLogin(slug: string): Promise<AgentCopilotDeviceCode> {
  const reply = await clawApiRequest<
    AgentCopilotDeviceCode & { flow?: string; sign?: ClawConnectSigning }
  >(`${base(slug)}/copilot/github-login`, { method: 'POST', body: JSON.stringify({}) });
  rememberConnect(`copilot:${slug}`, reply);
  return { ...reply, verificationUri: providerLink('github', reply.verificationUri) };
}

/** Each poll is signed by this device (silently once it is approved). */
export async function pollAgentCopilotLogin(
  slug: string,
): Promise<{ status: AgentCopilotPollStatus }> {
  const reply = await clawApiRequest<{ status: AgentCopilotPollStatus }>(
    `${base(slug)}/copilot/github-poll`,
    {
      method: 'POST',
      body: JSON.stringify(await connectProof(`copilot:${slug}`)),
    },
  );
  if (reply.status === 'approved') pendingConnects.delete(`copilot:${slug}`);
  return reply;
}

export async function startAgentOauth(
  slug: string,
  provider: 'codex' | 'claude',
): Promise<AgentOauthFlow> {
  const reply = await clawApiRequest<AgentOauthFlow & { flow?: string; sign?: ClawConnectSigning }>(
    `${base(slug)}/${provider}/oauth/start`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  rememberConnect(reply.state, reply);
  return { ...reply, url: providerLink(provider === 'codex' ? 'openai' : provider, reply.url) };
}

export async function exchangeAgentOauth(
  slug: string,
  provider: 'codex' | 'claude',
  payload: { code: string; state: string },
): Promise<unknown> {
  const reply = await clawApiRequest<unknown>(`${base(slug)}/${provider}/oauth/exchange`, {
    method: 'POST',
    body: JSON.stringify({ code: payload.code, ...(await connectProof(payload.state)) }),
  });
  pendingConnects.delete(payload.state);
  return reply;
}
