import { AttachmentEntityType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { DatabaseClient } from '@/database/client';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
import { ContractError, controller } from '@/framework/api';
import { callTranscriptionQueue } from '@/queues/callTranscriptionQueue';
import { callTranscriptionService, type CallSummaryOutcome } from '@/services/ozonetel/callTranscriptionService';
import { findCallTranscriptAttachment } from '@/services/ozonetel/callTranscript';
import { telephonyEmailService } from '@/services/ozonetel/telephonyEmailService';
import { logger } from '@/utils/logger';

// ─── A ticket's telephony calls (/tickets/:ticketId/emails/...) ─────────────────

const channelRepository = new ChannelRepository();
const channelParticipantRepository = new ChannelParticipantRepository();
const messageAttachmentRepository = new MessageAttachmentRepository();

/**
 * POST /tickets/:ticketId/emails/:emailId/transcribe: transcribe the Ozonetel recording attached
 * to a call email in this ticket's thread. Enqueues a `call-transcription` job (consumed in this
 * API process, see app.ts) and answers 202. Progress is written into the call email body
 * (`transcription`) and the finished transcript arrives as an EMAIL attachment; both sync via Zero.
 */
export const transcribeCallRecording = controller(api.tickets.emails.transcribe, async ({ params, user }, reply) => {
  const { ticketId, emailId } = params;
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthorized' });

  try {
    const ticket = await DatabaseClient.getInstance().ticket.findUnique({
      where: { id: ticketId },
      select: { conversationId: true, channelId: true, workspaceId: true },
    });
    if (!ticket || ticket.workspaceId !== workspaceId) throw new ContractError(404, { error: 'Ticket not found' });

    // ACL: Private channels require membership; public channels are open
    const channel = await channelRepository.findById(ticket.channelId);
    if (channel && channel.visibility === 'PRIVATE') {
      const isParticipant = await channelParticipantRepository.isParticipant(ticket.channelId, userId);
      if (!isParticipant) {
        throw new ContractError(403, { error: 'Access denied - you do not have permission to access this conversation' });
      }
    }

    const email = await telephonyEmailService.getCallEmailWithPayload(emailId, workspaceId);
    if (!email || email.conversationId !== ticket.conversationId) {
      throw new ContractError(404, { error: 'Call not found in this ticket' });
    }
    if (!email.payload.recording?.trim()) {
      throw new ContractError(400, { error: 'This call has no recording to transcribe' });
    }

    const attachments = await messageAttachmentRepository.findByEntityIdAndType(emailId, AttachmentEntityType.EMAIL);
    const existing = findCallTranscriptAttachment(attachments);
    if (existing) {
      throw new ContractError(409, { error: 'This call already has a transcript', attachmentId: existing.id });
    }

    // Bull is the source of truth for "in progress"; the body status is only for the UI.
    if (await callTranscriptionQueue.isInProgress(emailId)) {
      throw new ContractError(409, { error: 'Transcription is already in progress' });
    }

    await telephonyEmailService.setTranscriptionState(emailId, workspaceId, { status: 'queued' });
    let enqueued: boolean;
    try {
      enqueued = await callTranscriptionQueue.enqueue({ emailId, workspaceId, userId });
    } catch (enqueueError) {
      // Enqueue failed (e.g. Redis down): don't leave the body stuck at "queued" with no job behind it.
      await telephonyEmailService.setTranscriptionState(emailId, workspaceId, { status: 'failed', error: 'Could not start transcription. Please try again.' });
      throw enqueueError;
    }
    if (!enqueued) throw new ContractError(409, { error: 'Transcription is already in progress' });

    logger.info(`[TicketController] call transcription queued | ticketId=${ticketId} | emailId=${emailId} | userId=${userId}`);
    reply.status(202);
    return { status: 'queued' as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] transcribeCallRecording failed:', error);
    throw new ContractError(500, { error: 'Failed to start transcription' });
  }
});

/** What the dashboard is told when the call has no summary to give. */
const SUMMARY_REFUSALS: Record<Extract<CallSummaryOutcome, { ok: false }>['code'], { status: number; error: string }> = {
  call_not_found: { status: 404, error: 'Call not found in this ticket' },
  no_transcript: { status: 409, error: 'Transcribe the call before summarizing it' },
  empty_transcript: { status: 409, error: 'The transcript is empty, nothing to summarize' },
  generation_failed: { status: 502, error: 'Summary could not be generated right now' },
};

/**
 * POST /tickets/:ticketId/emails/:emailId/summarize: the AI summary of a call that already has a
 * transcript (transcribed before summaries existed, or whose automatic summary failed).
 * Synchronous: one LLM round trip; the summary is written into the call email body
 * (`transcription.summary`) and returned. A call that already has one gets it back.
 */
export const summarizeCallTranscript = controller(api.tickets.emails.summarize, async ({ params, user }) => {
  const { ticketId, emailId } = params;
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) throw new ContractError(401, { error: 'Unauthorized' });

  try {
    const ticket = await DatabaseClient.getInstance().ticket.findUnique({
      where: { id: ticketId },
      select: { conversationId: true, channelId: true, workspaceId: true },
    });
    if (!ticket || ticket.workspaceId !== workspaceId) throw new ContractError(404, { error: 'Ticket not found' });

    // ACL: Private channels require membership; public channels are open
    const channel = await channelRepository.findById(ticket.channelId);
    if (channel && channel.visibility === 'PRIVATE') {
      const isParticipant = await channelParticipantRepository.isParticipant(ticket.channelId, userId);
      if (!isParticipant) {
        throw new ContractError(403, { error: 'Access denied - you do not have permission to access this conversation' });
      }
    }

    const email = await telephonyEmailService.getCallEmailWithPayload(emailId, workspaceId);
    if (!email || email.conversationId !== ticket.conversationId) {
      throw new ContractError(404, { error: 'Call not found in this ticket' });
    }

    const outcome = await callTranscriptionService.summarizeExistingTranscript(emailId, workspaceId);
    if (!outcome.ok) {
      const { status, error } = SUMMARY_REFUSALS[outcome.code];
      throw new ContractError(status, { error });
    }

    logger.info(`[TicketController] call summary ${outcome.alreadyExisted ? 'reused' : 'generated'} | ticketId=${ticketId} | emailId=${emailId} | userId=${userId}`);
    return { summary: outcome.summary };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[TicketController] summarizeCallTranscript failed:', error);
    throw new ContractError(500, { error: 'Failed to generate summary' });
  }
});
