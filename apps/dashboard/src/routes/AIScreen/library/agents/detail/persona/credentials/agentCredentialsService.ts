import { clawApiRequest } from '@/services/claw/clawRequest';
import { providerLink } from '../../../../../../../../../../packages/xyne-claw-shared/browser/links';
import type { CredentialHealth } from '@/services/claw/clawSettingsService';
import {
  clawConnect,
  clawConnectSignature,
  clawTypedKeyBox,
  credentialPlace,
  type ClawConnect,
  type ClawConnectStart,
  type CredentialIntake,
  type CredentialPlace,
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

/** The agent whose credentials these are: its id says where they are kept. */
export interface CredentialAgent {
  readonly id: string;
  readonly slug: string;
}

const base = (slug: string): string => `/agents/${encodeURIComponent(slug)}/provider-credentials`;

export async function listAgentProviderCredentials(
  slug: string,
): Promise<AgentProviderCredentialStatus[]> {
  const data = await clawApiRequest<{ providers: AgentProviderCredentialStatus[] }>(base(slug));
  return data.providers;
}

/** What an agent admin approves when they replace or remove the shared key `agent` uses for `provider`. */
async function leavingSharedKey(
  agent: CredentialAgent,
  provider: string,
): Promise<{ approves: 'shared-key-unbind'; shown: object }> {
  const row = (await listAgentProviderCredentials(agent.slug)).find(r => r.provider === provider);
  return {
    approves: 'shared-key-unbind',
    shown: { id: agent.id, slug: agent.slug, sharedCredentialId: row?.sharedCredentialId },
  };
}

/**
 * Save the agent's provider settings. A typed key never leaves the browser in plain text: it is
 * encrypted to the data plane (the intake endpoint names its key and the agent's row) and signed
 * by this device, approving it with the passkey first when it has to (call from the save click).
 */
export async function setAgentProviderCredential(
  agent: CredentialAgent,
  payload: SetAgentCredentialPayload,
): Promise<unknown> {
  const { apiKey, ...rest } = payload;
  // Signed for each send: the passkey prompt can outlast a signature.
  const typedKey = async (): Promise<Awaited<ReturnType<typeof clawTypedKeyBox>> | undefined> => {
    if (!apiKey) return undefined;
    const query = payload.authType ? `?authType=${encodeURIComponent(payload.authType)}` : '';
    const intake = await clawApiRequest<CredentialIntake>(
      `${base(agent.slug)}/${encodeURIComponent(payload.provider)}/intake${query}`,
    );
    return clawTypedKeyBox(
      intake,
      credentialPlace.agentKey(agent.id, payload.provider, payload.authType),
      {
        value: apiKey,
        ...(payload.baseUrl ? { baseUrl: payload.baseUrl } : {}),
      },
    );
  };
  return clawApiRequest<unknown>(base(agent.slug), {
    method: 'POST',
    ...(await leavingSharedKey(agent, payload.provider)),
    body: async () => JSON.stringify({ ...rest, key: await typedKey() }),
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

export async function deleteAgentProviderCredential(
  agent: CredentialAgent,
  provider: string,
): Promise<unknown> {
  return clawApiRequest<unknown>(`${base(agent.slug)}/${encodeURIComponent(provider)}`, {
    method: 'DELETE',
    ...(await leavingSharedKey(agent, provider)),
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
const pendingConnects = new Map<string, ClawConnect>();

function rememberConnect(key: string, reply: ClawConnectStart, place: CredentialPlace): void {
  const connect = clawConnect(reply, place);
  if (connect) pendingConnects.set(key, connect);
}

async function connectProof(key: string): Promise<{ flow: string; deviceSignature: string }> {
  const pending = pendingConnects.get(key);
  if (!pending) throw new Error('Sign-in expired — start again');
  return { flow: pending.flow, deviceSignature: await clawConnectSignature(pending) };
}

export async function startAgentCopilotLogin(
  agent: CredentialAgent,
): Promise<AgentCopilotDeviceCode> {
  const reply = await clawApiRequest<AgentCopilotDeviceCode & ClawConnectStart>(
    `${base(agent.slug)}/copilot/github-login`,
    {
      method: 'POST',
      ...(await leavingSharedKey(agent, 'copilot')),
      body: JSON.stringify({}),
    },
  );
  rememberConnect(
    `copilot:${agent.slug}`,
    reply,
    credentialPlace.agentKey(agent.id, 'copilot', 'oauth_token'),
  );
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
  agent: CredentialAgent,
  provider: 'codex' | 'claude',
): Promise<AgentOauthFlow> {
  const reply = await clawApiRequest<AgentOauthFlow & ClawConnectStart>(
    `${base(agent.slug)}/${provider}/oauth/start`,
    {
      method: 'POST',
      ...(await leavingSharedKey(agent, provider)),
      body: JSON.stringify({}),
    },
  );
  rememberConnect(reply.state, reply, credentialPlace.agentKey(agent.id, provider, 'oauth_token'));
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
