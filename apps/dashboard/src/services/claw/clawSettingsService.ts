import { clawRequest } from './clawRequest';
import { providerLink } from '../../../../../packages/xyne-claw-shared/browser/links';
import {
  clawConnect,
  clawConnectSignature,
  clawTypedKeyBox,
  credentialPlace,
  type ClawConnect,
  type ClawConnectStart,
  type CredentialIntake,
  type CredentialPlace,
} from './clawDevice';
import type {
  ClaudeModelInfo,
  CodexOauthStart,
  GitHubDeviceCode,
  ProviderCredential,
  ProviderCredentialPayload,
  ProviderModelOption,
} from './clawSettingsTypes';

const USER_ID_HEADER = 'x-user-id';

const withUser = (userId: string): RequestInit => ({
  headers: { [USER_ID_HEADER]: userId },
});

export async function listProviderCredentials(userId: string): Promise<ProviderCredential[]> {
  const data = await clawRequest<{ success: boolean; data: ProviderCredential[] }>(
    '/api/v1/settings/provider-credentials',
    withUser(userId),
  );
  return data.data;
}

/**
 * Save the user's provider settings. A typed key never leaves the browser in plain text: it is
 * encrypted to the data plane (claw-auth's intake endpoint names its key and the row) and signed by
 * this device, approving it with the passkey first when it has to (call from the save click).
 */
export async function upsertProviderCredential(
  userId: string,
  provider: string,
  payload: ProviderCredentialPayload,
): Promise<ProviderCredential> {
  const { apiKey, ...rest } = payload;
  let key: Awaited<ReturnType<typeof clawTypedKeyBox>> | undefined;
  if (apiKey) {
    const query = payload.authType ? `?authType=${encodeURIComponent(payload.authType)}` : '';
    const intake = await clawRequest<{ success: boolean; data: CredentialIntake }>(
      `/api/v1/settings/provider-credentials/${encodeURIComponent(provider)}/intake${query}`,
      withUser(userId),
    );
    key = await clawTypedKeyBox(intake.data, credentialPlace.userKey(provider, payload.authType), {
      value: apiKey,
      ...(payload.baseUrl ? { baseUrl: payload.baseUrl } : {}),
    });
  }
  const data = await clawRequest<{ success: boolean; data: ProviderCredential }>(
    `/api/v1/settings/provider-credentials/${encodeURIComponent(provider)}`,
    {
      method: 'PUT',
      headers: { [USER_ID_HEADER]: userId },
      body: JSON.stringify({ ...rest, ...(key ? { key } : {}) }),
    },
  );
  return data.data;
}

/**
 * Account connections run in the data plane: the start reply names the flow and what to sign to
 * finish it. Kept here between start and finish (by flow; the Copilot device flow by user).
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

export async function deleteProviderCredential(userId: string, provider: string): Promise<void> {
  await clawRequest<{ success: boolean }>(
    `/api/v1/settings/provider-credentials/${encodeURIComponent(provider)}`,
    {
      method: 'DELETE',
      headers: { [USER_ID_HEADER]: userId },
    },
  );
}

export async function initiateCopilotGitHubLogin(userId: string): Promise<GitHubDeviceCode> {
  const data = await clawRequest<{
    success: boolean;
    data: GitHubDeviceCode & ClawConnectStart;
  }>('/api/v1/settings/copilot/github-login', {
    method: 'POST',
    headers: { [USER_ID_HEADER]: userId },
  });
  rememberConnect(
    `copilot:${userId}`,
    data.data,
    credentialPlace.userKey('copilot', 'oauth_token'),
  );
  return { ...data.data, verificationUri: providerLink('github', data.data.verificationUri) };
}

/** Each poll is signed by this device (silently once it is approved). */
export async function pollCopilotGitHubLogin(userId: string): Promise<{ status: string }> {
  const data = await clawRequest<{ success: boolean; data?: { status: string }; error?: string }>(
    '/api/v1/settings/copilot/github-poll',
    {
      method: 'POST',
      headers: { [USER_ID_HEADER]: userId },
      body: JSON.stringify(await connectProof(`copilot:${userId}`)),
    },
  );
  if (!data.success || !data.data) throw new Error(data.error ?? 'Authorization failed');
  if (data.data.status === 'approved') pendingConnects.delete(`copilot:${userId}`);
  return data.data;
}

export type CredentialHealthStatus = 'ok' | 'invalid' | 'model-unavailable' | 'unknown' | 'missing';

export interface CredentialHealth {
  provider: string;
  status: CredentialHealthStatus;
  message?: string;
  models?: number;
}

export async function verifyProviderCredentialForUser(
  userId: string,
  provider: string,
): Promise<CredentialHealth> {
  const data = await clawRequest<{ success: boolean; data: CredentialHealth }>(
    `/api/v1/settings/provider-credentials/${encodeURIComponent(provider)}/verify`,
    { ...withUser(userId), method: 'POST' },
  );
  return data.data;
}

export async function listCopilotModelsForUser(userId: string): Promise<ProviderModelOption[]> {
  const data = await clawRequest<{ success: boolean; data: ProviderModelOption[] }>(
    '/api/v1/settings/copilot/models',
    withUser(userId),
  );
  return data.data;
}

export async function listClaudeModelsForUser(userId: string): Promise<ClaudeModelInfo[]> {
  const data = await clawRequest<{ success: boolean; data: ClaudeModelInfo[] }>(
    '/api/v1/settings/claude/models',
    withUser(userId),
  );
  return data.data;
}

export async function startCodexOauth(userId: string): Promise<CodexOauthStart> {
  const data = await clawRequest<{
    success: boolean;
    data: CodexOauthStart & ClawConnectStart;
  }>('/api/v1/settings/codex/oauth/start', {
    method: 'POST',
    headers: { [USER_ID_HEADER]: userId },
  });
  rememberConnect(data.data.state, data.data, credentialPlace.userKey('codex', 'oauth_token'));
  return { ...data.data, url: providerLink('openai', data.data.url) };
}

export async function exchangeCodexOauth(
  userId: string,
  payload: { code: string; state: string },
): Promise<void> {
  await clawRequest<{ success: boolean }>('/api/v1/settings/codex/oauth/exchange', {
    method: 'POST',
    headers: { [USER_ID_HEADER]: userId },
    body: JSON.stringify({ code: payload.code, ...(await connectProof(payload.state)) }),
  });
  pendingConnects.delete(payload.state);
}

export async function listCodexModelsForUser(userId: string): Promise<ProviderModelOption[]> {
  const data = await clawRequest<{ success: boolean; data: ProviderModelOption[] }>(
    '/api/v1/settings/codex/models',
    withUser(userId),
  );
  return data.data;
}

export interface ClaudeOauthFlow {
  url: string;
  state: string;
  expiresIn: number;
}

/** Begin the Claude browser sign-in; returns the consent URL to open. */
export async function startClaudeOauth(userId: string): Promise<ClaudeOauthFlow> {
  const data = await clawRequest<{
    success: boolean;
    data: ClaudeOauthFlow & ClawConnectStart;
  }>('/api/v1/settings/provider-credentials/claude/oauth/start', {
    method: 'POST',
    headers: { [USER_ID_HEADER]: userId },
    body: JSON.stringify({}),
  });
  rememberConnect(data.data.state, data.data, credentialPlace.userKey('claude', 'oauth_token'));
  return { ...data.data, url: providerLink('claude', data.data.url) };
}

/**
 * Finish sign-in with what Anthropic showed the user. Accepts a bare code, a
 * "code#state" pair, or the whole redirect URL — the server normalises it.
 */
export async function exchangeClaudeOauth(
  userId: string,
  payload: { code: string; state: string },
): Promise<void> {
  await clawRequest<{ success: boolean }>(
    '/api/v1/settings/provider-credentials/claude/oauth/exchange',
    {
      method: 'POST',
      headers: { [USER_ID_HEADER]: userId },
      body: JSON.stringify({ code: payload.code, ...(await connectProof(payload.state)) }),
    },
  );
  pendingConnects.delete(payload.state);
}
