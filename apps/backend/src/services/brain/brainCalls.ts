/**
 * A call whose summary is ready goes to the brain inbox of everyone in it (brain-ingest-flow.md, step A2):
 * everyone invited, anyone who joined without an invite, the organizer and the creator (decided
 * 2026-12-16). Everyone has a brain by default; nothing is compiled until the person clicks Build all.
 * The call itself is read later, in the build run, as that person (the backend can't open a transcript).
 */
import { config } from '@/config/env';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import { ensureBrainCollection } from '@/bypassAcl/brainServices';
import { addInboxItem } from './brainInbox';
// Registers the brain card's inbox listener in every process that changes the inbox.
import './brainCard';

export async function addCallToBrains(callExternalId: string): Promise<void> {
  if (!config.vespa.brainIngestEnabled) return;
  try {
    const call = await repositories.calls.findByExternalId(callExternalId);
    if (!call?.workspaceId) return;
    const participants = await db.callParticipant.findMany({
      where: { callId: call.id, isExternal: false },
      select: { userId: true },
    });
    const people = new Set(
      [call.createdByUserId, call.organizerId, ...participants.map((p) => p.userId)].filter((u): u is string => !!u),
    );
    // Only members of the call's workspace (an id that isn't one has no brain here).
    const members = await db.user.findMany({
      where: { id: { in: [...people] }, workspaceId: call.workspaceId },
      select: { id: true },
    });
    for (const { id: userId } of members) {
      // The Brain appears in the person's Knowledge Base with its first item.
      await ensureBrainCollection(userId, call.workspaceId);
      await addInboxItem({ workspaceId: call.workspaceId, ownerUserId: userId, kind: 'call', callId: call.externalId });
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
