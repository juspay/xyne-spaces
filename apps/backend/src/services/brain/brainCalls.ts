/**
 * A call whose summary is ready goes to the brain inbox of everyone in it (brain-ingest-flow.md, step A2):
 * everyone invited, anyone who joined without an invite, the creator, and the organizer when they can
 * open the call (decided 2026-12-16). Everyone has a brain by default; nothing is compiled until the person clicks Build all.
 * The call itself is read later, in the build run, as that person (the backend can't open a transcript).
 */
import { config } from '@/config/env';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import { callShareService } from '@/services/callShareService';
import { participantHasCallAccess } from '@/utils/callParticipantAccess';
import { ensureBrainCollection } from '@/bypassAcl/brainServices';
import { addInboxItem } from './brainInbox';

export async function addCallToBrains(callExternalId: string): Promise<void> {
  if (!config.vespa.brainIngestEnabled) return;
  try {
    const call = await repositories.calls.findByExternalId(callExternalId);
    if (!call?.workspaceId) return;
    const participants = await db.callParticipant.findMany({
      where: { callId: call.id, isExternal: false },
      select: { userId: true, invitedBy: true, response: true, metadata: true },
    });
    const people = new Set(
      [call.createdByUserId, ...participants.filter(participantHasCallAccess).map((p) => p.userId)].filter((u): u is string => !!u),
    );
    // The build reads the call as the person (writeCallSource): an organizer who isn't in its audience
    // would only get an item that fails every time.
    const { organizerId } = call;
    if (organizerId && !people.has(organizerId) && (await callShareService.isCallAudience(call, organizerId))) people.add(organizerId);
    // Only members of the call's workspace (an id that isn't one has no brain here).
    const members = await db.user.findMany({
      where: { id: { in: [...people] }, workspaceId: call.workspaceId },
      select: { id: true },
    });
    for (const { id: userId } of members) {
      // One person's failure only costs that person: the others on the call still get it.
      try {
        // The Brain appears in the person's Knowledge Base with its first item.
        await ensureBrainCollection(userId, call.workspaceId);
        await addInboxItem({ workspaceId: call.workspaceId, ownerUserId: userId, kind: 'call', callId: call.externalId });
      } catch (error) {
        logger.error('[brain] adding a call to one brain failed', {
          callExternalId,
          userId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    logger.info('[brain] call added to brains', { callExternalId, people: members.length });
  } catch (error) {
    // Best effort: a brain problem must never fail summary generation.
    logger.error('[brain] adding a call to brains failed', {
      callExternalId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
