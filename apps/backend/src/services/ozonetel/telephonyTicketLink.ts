import { ExternalEntityType } from '@xyne/shared';
import { db } from '@/database/client';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import type { TelephonyEvent } from '@/integrations/adapters/ozonetel/types';

export interface LinkedTicketTarget {
  ticketId: string;
  conversationId: string;
  channelId: string;
}

export interface CallTicket {
  id: string;
  xyneId: string;
  channelId: string;
  conversationId: string;
}

/**
 * The ticket a call's events landed on: its call desk's ticket, or the ticket POST /link-call tied it
 * to. `callIds` are tried in order, as the webhook keys a call by monitorUCID and else ucid. Null until
 * the call's first event is ingested, and for a call no desk took. Reads run as the caller, so a
 * ticket on a desk they can't open is null too.
 */
export async function findCallTicket(connectionId: string, callIds: string[]): Promise<CallTicket | null> {
  for (const callId of callIds) {
    const tracked = await db.externalMessage.findFirst({
      where: { externalSourceId: connectionId, externalId: callId, entityType: ExternalEntityType.EMAIL },
      select: { entityId: true },
    });
    if (!tracked?.entityId) continue;

    const email = await db.email.findFirst({
      where: { id: tracked.entityId },
      select: { conversationId: true },
    });
    if (!email) continue;

    const ticket = await db.ticket.findFirst({
      where: { conversationId: email.conversationId },
      select: { id: true, xyneId: true, channelId: true, conversationId: true },
    });
    if (ticket) return ticket;
  }
  return null;
}

/** The ticket POST /link-call tied this call to. externalId is monitorUCID ?? ucid, and both are stored. */
export async function resolveLinkedTicketTarget(
  event: TelephonyEvent,
  connectionId: string,
): Promise<LinkedTicketTarget | null> {
  let ticketId: string | null;
  try {
    ticketId =
      (await redisService.getCallTicketLink(connectionId, event.externalId)) ??
      (await redisService.getOzonetelCallTicket(event.workspaceId, event.externalId));
  } catch (error) {
    logger.warn('[telephony] call_ticket_lookup_failed', {
      workspaceId: event.workspaceId,
      externalId: event.externalId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (!ticketId) return null;

  const ticket = await db.ticket.findFirst({
    where: { id: ticketId, workspaceId: event.workspaceId },
    select: { id: true, conversationId: true, channelId: true },
  });
  if (!ticket?.conversationId || !ticket.channelId) return null;

  return { ticketId: ticket.id, conversationId: ticket.conversationId, channelId: ticket.channelId };
}
