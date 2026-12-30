import { isTextMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';
import { textSlot } from '../../../../../packages/xyne-claw-shared/browser/device';
import { withSealedClawTexts } from './clawDevice';
import { clawApiRequest, clawRequest } from './clawRequest';
import type { AgentDelegationGrant, CreateDelegationGrantInput } from './clawDelegationTypes';

const agentPath = (slug: string): string => `/agents/${encodeURIComponent(slug)}`;

/** What a screen shows for a reason this person can't open: the request already opened the others. */
const withReason = (grant: AgentDelegationGrant): AgentDelegationGrant =>
  isTextMarker(grant.requestReason)
    ? { ...grant, requestReason: 'This reason can’t be opened here.' }
    : grant;

/** Outgoing: agents this agent may delegate to, with their approval state. */
export async function listDelegationGrants(
  slug: string,
  userId: string,
): Promise<AgentDelegationGrant[]> {
  const grants = await clawApiRequest<AgentDelegationGrant[]>(
    `${agentPath(slug)}/delegation-grants`,
    { userId, texts: 'delegation' },
  );
  return grants.map(withReason);
}

/**
 * Request delegation from agent `caller` to `input.calleeSlug`. Auto-approves when the
 * requester owns both agents; otherwise the callee's owner is notified and the
 * grant comes back `pending`.
 */
export async function createDelegationGrant(
  { id, slug }: { id: string; slug: string },
  userId: string,
  input: CreateDelegationGrantInput,
  calleeId?: string,
): Promise<AgentDelegationGrant> {
  const reason = await withSealedClawTexts(
    input.requestReason ? { requestReason: input.requestReason } : {},
    {
      requestReason: [
        'delegation-reason',
        { agentSlug: slug, calleeSlug: input.calleeSlug },
        calleeId && textSlot.delegationReason(id, calleeId),
      ],
    },
  );
  return clawApiRequest<AgentDelegationGrant>(`${agentPath(slug)}/delegation-grants`, {
    texts: 'delegation',
    method: 'POST',
    userId,
    body: JSON.stringify({
      calleeSlug: input.calleeSlug,
      identityMode: input.identityMode ?? 'user',
      ...reason,
    }),
  });
}

export async function deleteDelegationGrant(
  slug: string,
  grantId: string,
  userId: string,
): Promise<void> {
  await clawRequest<{ success: boolean }>(
    `/api/v1${agentPath(slug)}/delegation-grants/${encodeURIComponent(grantId)}`,
    { method: 'DELETE', headers: { 'x-user-id': userId } },
  );
}

/** Incoming: who has asked to call this agent (pending + approved). */
export async function listDelegationRequests(
  slug: string,
  userId: string,
): Promise<AgentDelegationGrant[]> {
  const grants = await clawApiRequest<AgentDelegationGrant[]>(
    `${agentPath(slug)}/delegation-requests`,
    { userId, texts: 'delegation' },
  );
  return grants.map(withReason);
}

/** Every pending request across all agents the user owns. */
export async function listPendingDelegationRequestsForMe(
  userId: string,
): Promise<AgentDelegationGrant[]> {
  const grants = await clawApiRequest<AgentDelegationGrant[]>(
    '/agents/delegation-requests/pending-for-me',
    { userId, texts: 'delegation' },
  );
  return grants.map(withReason);
}

export async function decideDelegationRequest(
  slug: string,
  grantId: string,
  approve: boolean,
  userId: string,
): Promise<AgentDelegationGrant> {
  return clawApiRequest<AgentDelegationGrant>(
    `${agentPath(slug)}/delegation-requests/${encodeURIComponent(grantId)}/decision`,
    { method: 'POST', userId, texts: 'delegation', body: JSON.stringify({ approve }) },
  );
}

/** Withdraw an already-approved delegation. */
export async function revokeDelegation(
  slug: string,
  grantId: string,
  userId: string,
): Promise<AgentDelegationGrant> {
  return clawApiRequest<AgentDelegationGrant>(
    `${agentPath(slug)}/delegation-requests/${encodeURIComponent(grantId)}/revoke`,
    { method: 'POST', userId, texts: 'delegation' },
  );
}
