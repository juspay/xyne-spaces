import { DatabaseClient, db } from '@/database/client';
import type { AgentDispatchRole } from '@/services/scopedTokenService';
import { asService } from './base';
import { resolveWorkspaceIdFromModel } from './tenantUtils';

/** A dispatched agent claims its session within seconds; one not claimed by then never can be. */
const CLAIMABLE_FOR_MS = 60 * 60 * 1000;
/** Kept past that so a claim outlives any retry of it, then removed with the workspace's next dispatch. */
const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Records a dispatch this backend made, so /session answers only for real ones. `role` is whose key
 * a service-issued call key is encrypted to. In the database, not in Redis: the agents can write to
 * Redis, and this record is what their request is checked against.
 */
export async function recordAgentDispatch(dispatchId: string, callExternalId: string, role: AgentDispatchRole): Promise<void> {
  const workspaceId = await resolveWorkspaceIdFromModel(db, 'call', { externalId: callExternalId });
  await asService(
    ['CallAgentDispatch'],
    'agent dispatch: record it in the workspace of the call it is for (dispatches also start from webhooks and timers)',
    'agent-dispatch',
    workspaceId,
    async () => {
      const { callAgentDispatch } = DatabaseClient.getInstance();
      const now = Date.now();
      await callAgentDispatch.deleteMany({ where: { workspaceId, createdAt: { lt: new Date(now - KEPT_FOR_MS) } } });
      await callAgentDispatch.create({
        data: { dispatchId, workspaceId, callExternalId, role, createdAt: new Date(now), claimableUntil: new Date(now + CLAIMABLE_FOR_MS) },
      });
    },
  );
}

export type DispatchClaim = { outcome: 'claimed_by_caller'; role: AgentDispatchRole } | { outcome: 'unknown' | 'claimed' };

/**
 * Binds a dispatch of `call` to the first agent public key that claims it, for good. A retry with
 * the same key gets the same answer, so a lost response doesn't strand the agent. A request naming
 * another call never binds it, so it can't lock the agent out.
 */
export async function claimAgentDispatch(
  call: { externalId: string; workspaceId: string },
  dispatchId: string,
  agentPublicKey: string,
): Promise<DispatchClaim> {
  return asService(['CallAgentDispatch'], "agent session: claim the dispatch, in its call's workspace", 'agent-dispatch', call.workspaceId, async () => {
    const { callAgentDispatch } = DatabaseClient.getInstance();
    const where = { dispatchId, callExternalId: call.externalId, workspaceId: call.workspaceId };
    // One statement, so two callers can't both find it free.
    await callAgentDispatch.updateMany({
      where: { ...where, claimedBy: null, claimableUntil: { gt: new Date() } },
      data: { claimedBy: agentPublicKey },
    });
    const dispatch = await callAgentDispatch.findFirst({ where, select: { claimedBy: true, role: true } });
    if (!dispatch) return { outcome: 'unknown' };
    if (dispatch.claimedBy !== agentPublicKey) return { outcome: 'claimed' };
    return { outcome: 'claimed_by_caller', role: dispatch.role as AgentDispatchRole };
  });
}
