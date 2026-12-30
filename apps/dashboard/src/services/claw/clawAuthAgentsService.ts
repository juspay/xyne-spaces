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
import { clawApiRequest, clawRequest, openClawTextIds, openClawTexts } from './clawRequest';
import {
  restoredText,
  saveAgent,
  withTextKeys,
  type AgentPrompt,
} from '../../../../../packages/xyne-claw-shared/browser/agent-config';
import { textSlot } from '../../../../../packages/xyne-claw-shared/browser/device';
import { clawTextActivateSignature, clawTextDelete, sealClawText } from './clawDevice';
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
  return clawApiRequest<Agent>(`/agents/${encodeURIComponent(slug)}`, { texts: 'agent' });
}

/** The agent as claw-auth has it now, its texts unopened. */
const storedAgent = (slug: string): Promise<Agent> =>
  clawApiRequest<Agent>(`/agents/${encodeURIComponent(slug)}`);

/**
 * Patches an agent (`PUT /agents/{slug}`). Send only changed fields. Returns the
 * updated agent. Requires edit permission server-side (throws 403 otherwise). With a
 * `systemPrompt`, `loaded` is the agent the page was filled from (saveAgent).
 */
export async function updateClawAgent(
  slug: string,
  payload: UpdateAgentPayload,
  loaded?: AgentPrompt,
): Promise<Agent> {
  return saveAgent(slug, payload, loaded, {
    read: () => storedAgent(slug),
    put: body =>
      clawApiRequest<Agent>(`/agents/${encodeURIComponent(slug)}`, {
        texts: 'agent',
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    open: openClawTextIds,
    seal: (key, text, slot, base) =>
      sealClawText('agent-setting', { agentSlug: slug, settingKey: key }, text, { slot, base }),
    sealPrompt: (text, slot, base) =>
      sealClawText('agent-prompt', { agentSlug: slug }, text, { slot, base }),
    signDelete: clawTextDelete,
  });
}

/** Deletes an agent (owner only). */
export async function deleteClawAgent(slug: string, userId: string): Promise<void> {
  await clawApiRequest<unknown>(`/agents/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
    userId,
  });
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
    ? { cloned: true, agent: await openClawTexts(response.data as Agent, 'agent') }
    : {
        cloned: false,
        request: await openClawTexts(response.data as CloneRequestItem, 'agentRequest'),
      };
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

/** Adds (or updates) a contributor share. Owner-gated server-side. */
export async function addClawAgentShare(
  slug: string,
  requesterId: string,
  targetUserId: string,
  role: AgentShareRole,
): Promise<AgentShare> {
  return clawApiRequest<AgentShare>(`/agents/${encodeURIComponent(slug)}/shares`, {
    method: 'POST',
    userId: requesterId,
    body: JSON.stringify({ userId: targetUserId, role }),
  });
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

/** Owner/admin only. The previous owner is kept on as an EDITOR. */
export async function transferClawAgentOwnership(
  slug: string,
  requesterId: string,
  newOwnerUserId: string,
): Promise<void> {
  await clawApiRequest<unknown>(`/agents/${encodeURIComponent(slug)}/transfer-ownership`, {
    method: 'POST',
    userId: requesterId,
    body: JSON.stringify({ newOwnerUserId }),
  });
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

export async function promoteClawAgent(slug: string, userId: string): Promise<void> {
  await clawApiRequest<unknown>(`/agents/${encodeURIComponent(slug)}/promote`, {
    method: 'POST',
    userId,
  });
}

export async function demoteClawAgent(slug: string, userId: string): Promise<void> {
  await clawApiRequest<unknown>(`/agents/${encodeURIComponent(slug)}/demote`, {
    method: 'POST',
    userId,
  });
}

export function listIncomingCloneRequests(userId: string): Promise<CloneRequestItem[]> {
  return clawApiRequest<CloneRequestItem[]>('/agents/clone-requests/incoming', {
    userId,
    texts: 'agentRequest',
  });
}

export function listOutgoingCloneRequests(userId: string): Promise<CloneRequestItem[]> {
  return clawApiRequest<CloneRequestItem[]>('/agents/clone-requests/outgoing', {
    userId,
    texts: 'agentRequest',
  });
}

export function approveCloneRequest(requestId: string, userId: string): Promise<Agent | null> {
  return clawApiRequest<Agent | null>(
    `/agents/clone-requests/${encodeURIComponent(requestId)}/approve`,
    { method: 'POST', userId, texts: 'agent' },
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

export async function getPromptVersions(
  slug: string,
): Promise<{ activeVersion: number | null; versions: PromptVersion[] }> {
  const { activeVersion, versions } = await clawApiRequest<{
    activeVersion: number | null;
    versions: PromptVersion[];
  }>(`/agents/${encodeURIComponent(slug)}/prompt-versions`);
  return openClawTexts({ activeVersion, versions: withTextKeys(versions) }, 'promptVersions');
}

export async function activatePromptVersion(
  { id: agentId, slug }: Pick<Agent, 'id' | 'slug'>,
  row: PromptVersion,
): Promise<Agent> {
  // The data plane activates it on this device's text-activate signature over the text the row shows, in this agent's slot.
  const text = restoredText(row);
  const deviceSignature = text
    ? await clawTextActivateSignature(
        `${text.id}@${text.version}`,
        { kind: 'agent-prompt', slot: textSlot.agentPrompt(agentId) },
        'activate',
      )
    : undefined;
  return clawApiRequest(
    `/agents/${encodeURIComponent(slug)}/prompt-versions/${row.version}/activate`,
    {
      texts: 'agent',
      method: 'POST',
      body: JSON.stringify({ deviceSignature }),
    },
  );
}
