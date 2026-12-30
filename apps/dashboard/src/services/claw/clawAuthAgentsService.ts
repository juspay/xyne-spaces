import type {
  Agent,
  AgentShare,
  AgentRequestType,
  AgentShareRole,
  ClawUser,
  CloneAgentResult,
  CloneRequestItem,
  PromptVersion,
  UpdateAgentPayload,
} from './clawAuthAgentTypes';
import { sealedNote } from './clawAdminService';
import { clawApiRequest, clawRequest } from './clawRequest';
import { parseTextMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';
import { handleTarget } from '../../../../../packages/xyne-claw-shared/browser/device';
import {
  clawAdminRequest,
  clawTextActivateSignature,
  withSealedClawTexts,
  type ClawHandle,
} from './clawDevice';
export { ClawApiError } from './clawRequest';

/**
 * Fetches the list of agents the given user can see. `userId` is the internal
 * Spaces user id (useAuth().user.id).
 */
export async function listClawAuthAgents(
  userId: string,
  options: { allAgents?: boolean; orgScope?: 'org' | 'all' } = {},
): Promise<Agent[]> {
  const params = new URLSearchParams({ userId });
  if (options.allAgents) params.set('scope', 'all');
  if (options.orgScope === 'all') params.set('orgScope', 'all');
  return clawApiRequest<Agent[]>(`/agents?${params.toString()}`);
}

/** Fetches a single agent's full detail by slug. */
export async function getClawAgentDetail(slug: string): Promise<Agent> {
  return clawApiRequest<Agent>(`/agents/${encodeURIComponent(slug)}`);
}

/**
 * Patches an agent (`PUT /agents/{slug}`). Send only changed fields. Returns the
 * updated agent. Requires edit permission server-side (throws 403 otherwise).
 */
export async function updateClawAgent(slug: string, payload: UpdateAgentPayload): Promise<Agent> {
  const body = await withSealedClawTexts(payload, {
    systemPrompt: ['agent-prompt', { agentSlug: slug }],
  });
  return clawApiRequest<Agent>(`/agents/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

/** Deletes an agent. An agent admin deleting another person's approves it with their passkey. */
export async function deleteClawAgent(agent: ClawHandle, userId: string): Promise<void> {
  await clawAdminRequest(
    userId,
    {
      role: 'agent-admin',
      action: 'agent-delete',
      target: handleTarget(agent),
      words: `delete the agent ${agent.slug}`,
    },
    `/agents/${encodeURIComponent(agent.slug)}`,
    { method: 'DELETE' },
  );
}

/**
 * Clones an agent. Owners/contributors/admins get an instant copy; everyone
 * else raises an approval request routed to the owner (see {@link CloneAgentResult}).
 */
export async function cloneClawAgent(
  slug: string,
  userId: string,
  name?: string,
): Promise<CloneAgentResult> {
  const response = await clawRequest<{
    success: boolean;
    data: Agent | CloneRequestItem;
    cloned: boolean;
  }>(`/api/v1/agents/${encodeURIComponent(slug)}/clone`, {
    method: 'POST',
    headers: { 'x-user-id': userId },
    body: JSON.stringify({ name }),
  });
  return response.cloned
    ? { cloned: true, agent: response.data as Agent }
    : { cloned: false, request: response.data as CloneRequestItem };
}

/** Submits a push-to-Spaces / push-to-Global request (routed to an admin). */
export async function submitClawAgentRequest(
  slug: string,
  userId: string,
  requestType: AgentRequestType,
): Promise<void> {
  await clawApiRequest<unknown>(`/agents/${encodeURIComponent(slug)}/request`, {
    method: 'POST',
    userId,
    body: JSON.stringify({ requestType }),
  });
}

/** Lists the agent's contributor shares (used to derive permissions). */
export async function listClawAgentShares(slug: string, userId: string): Promise<AgentShare[]> {
  return clawApiRequest<AgentShare[]>(`/agents/${encodeURIComponent(slug)}/shares`, { userId });
}

/**
 * Adds (or updates) a contributor share. Owner-gated server-side. An agent admin sharing another
 * person's agent approves it with their passkey.
 */
export async function addClawAgentShare(
  agent: ClawHandle,
  requesterId: string,
  person: { id: string; name: string },
  role: AgentShareRole,
): Promise<AgentShare> {
  return clawAdminRequest<AgentShare>(
    requesterId,
    {
      role: 'agent-admin',
      action: 'agent-share',
      target: `${handleTarget(agent)} ${person.id} ${role}`,
      words: `make ${person.name} ${role === 'EDITOR' ? 'an' : 'a'} ${role.toLowerCase()} of the agent ${agent.slug}`,
    },
    `/agents/${encodeURIComponent(agent.slug)}/shares`,
    { method: 'POST', body: JSON.stringify({ userId: person.id, role }) },
  );
}

/** Removes a contributor share. Owner-gated server-side. */
export async function removeClawAgentShare(
  slug: string,
  requesterId: string,
  targetUserId: string,
): Promise<void> {
  await clawApiRequest<unknown>(
    `/agents/${encodeURIComponent(slug)}/shares/${encodeURIComponent(targetUserId)}`,
    { method: 'DELETE', userId: requesterId },
  );
}

/**
 * Owner/admin only. The previous owner is kept on as an EDITOR. An agent admin moving another
 * person's agent approves it with their passkey.
 */
export async function transferClawAgentOwnership(
  agent: ClawHandle,
  requesterId: string,
  newOwner: { userId: string; name: string },
): Promise<void> {
  await clawAdminRequest(
    requesterId,
    {
      role: 'agent-admin',
      action: 'agent-transfer',
      target: `${handleTarget(agent)} ${newOwner.userId}`,
      words: `make ${newOwner.name} the owner of the agent ${agent.slug}`,
    },
    `/agents/${encodeURIComponent(agent.slug)}/transfer-ownership`,
    { method: 'POST', body: JSON.stringify({ newOwnerUserId: newOwner.userId }) },
  );
}

export function getClawUser(id: string, requesterId: string): Promise<ClawUser> {
  return clawApiRequest<ClawUser>(`/users/${encodeURIComponent(id)}`, { userId: requesterId });
}

/** Searches claw-auth users for the contributor picker (min 2 chars upstream). */
export async function searchClawUsers(query: string, requesterId: string): Promise<ClawUser[]> {
  return clawApiRequest<ClawUser[]>(`/users?q=${encodeURIComponent(query)}`, {
    userId: requesterId,
  });
}

export function listIncomingCloneRequests(userId: string): Promise<CloneRequestItem[]> {
  return clawApiRequest<CloneRequestItem[]>('/agents/clone-requests/incoming', { userId });
}

export function listOutgoingCloneRequests(userId: string): Promise<CloneRequestItem[]> {
  return clawApiRequest<CloneRequestItem[]>('/agents/clone-requests/outgoing', { userId });
}

/** An agent admin approving a copy of another person's agent confirms it with their passkey. */
export function approveCloneRequest(
  asked: CloneRequestItem,
  userId: string,
): Promise<Agent | null> {
  const slug = asked.agentSlug ?? '';
  const who = asked.requesterEmail ?? asked.requesterName ?? asked.requesterId;
  return clawAdminRequest<Agent | null>(
    userId,
    {
      role: 'agent-admin',
      action: 'clone-approve',
      target: `${handleTarget({ id: asked.agentId ?? '', slug })} ${asked.requesterId}`,
      words: `give ${who} their own copy of the agent ${slug}`,
    },
    `/agents/clone-requests/${encodeURIComponent(asked.id)}/approve`,
    { method: 'POST' },
  );
}

export async function rejectCloneRequest(
  requestId: string,
  userId: string,
  note?: string,
): Promise<void> {
  await clawApiRequest<unknown>(`/agents/clone-requests/${encodeURIComponent(requestId)}/reject`, {
    method: 'POST',
    userId,
    body: JSON.stringify(await sealedNote(requestId, note)),
  });
}

export function getPromptVersions(
  slug: string,
): Promise<{ activeVersion: number | null; versions: PromptVersion[] }> {
  return clawApiRequest(`/agents/${encodeURIComponent(slug)}/prompt-versions`);
}

export async function activatePromptVersion(slug: string, version: number): Promise<Agent> {
  // The data plane activates it on this device's text-activate signature over the prompt's text id.
  const agent = await clawApiRequest<Agent>(`/agents/${encodeURIComponent(slug)}`, {
    openTexts: false,
  });
  const id = parseTextMarker(agent.systemPrompt)?.id;
  const deviceSignature = id
    ? await clawTextActivateSignature(`${id}@${version}`, 'activate')
    : undefined;
  return clawApiRequest(`/agents/${encodeURIComponent(slug)}/prompt-versions/${version}/activate`, {
    method: 'POST',
    body: JSON.stringify({ deviceSignature }),
  });
}
