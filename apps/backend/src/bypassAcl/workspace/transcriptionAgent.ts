import { CallType } from '@xyne/shared';
import { inWorkspace } from '../base';
import { repositories } from '@/database/repositories';
import type { DbCall } from '@/database/db';
import { logger } from '@/utils/logger';
import type { AgentAnswer } from '@/controllers/transcriptionAgentController';
import type { MeetChatReport } from '@/queues/transcriptReadyQueue';

/** What the transcription agent asked about the call named in its URL. */
export type TranscriptionAgentRequest =
  | { kind: 'transcriptReady'; callId: string; body: unknown }
  | { kind: 'session'; callId: string; body: unknown }
  | { kind: 'meetChatAnswer'; callId: string; body: unknown }
  | { kind: 'myTickets'; callId: string; query: Record<string, unknown> }
  | { kind: 'searchUsers'; callId: string; query: Record<string, unknown> };

/**
 * The transcription agent's answer, in the workspace of the call it names, as the call's creator.
 * The agent's key is shared across tenants, so every query is scoped to that call's workspace.
 */
export async function answerTranscriptionAgentInCallWorkspace(
  call: { createdByUserId: string; workspaceId: string },
  request: TranscriptionAgentRequest,
): Promise<AgentAnswer> {
  // Lazy: the controller imports this file.
  const { transcriptionAgentController: agent } = await import('@/controllers/transcriptionAgentController');
  return inWorkspace(
    [],
    "transcription agent: its key is shared across tenants, so scope to the named call's workspace",
    { userId: call.createdByUserId, workspaceId: call.workspaceId },
    async () => {
      switch (request.kind) {
        case 'transcriptReady':
          return agent.transcriptReadyAnswer(request.callId, request.body);
        case 'meetChatAnswer':
          return agent.meetChatAnswer(request.callId, request.body);
        case 'session':
          return agent.callSessionAnswer(request.callId, request.body);
        case 'myTickets':
          return agent.myTicketsAnswer(request.callId, request.query);
        case 'searchUsers':
          return agent.searchUsersAnswer(request.callId, request.query);
      }
    },
  );
}

/**
 * A queued transcript-ready job (queues/transcriptReadyQueue): the summary (live calls) or the
 * note-taker pipeline (HEADLESS), in the workspace of the call it names, as the call's creator,
 * as the webhook that queued it was.
 */
export async function processTranscriptReadyInCallWorkspace(
  call: DbCall,
  hasTranscript: boolean,
  meetChat?: MeetChatReport,
): Promise<void> {
  await inWorkspace(
    [],
    "transcript-ready job: runs after the agent's webhook, scoped to the named call's workspace",
    { userId: call.createdByUserId, workspaceId: call.workspaceId },
    async () => {
      // Imported here: both services pull in most of the backend, which the queue module should not.
      if (call.callType === CallType.HEADLESS) {
        const { noteTakerTranscriptService } = await import('@/services/noteTakerTranscriptService');
        await noteTakerTranscriptService.processTranscript(call, hasTranscript, meetChat);
        return;
      }
      const callMessage = await repositories.messages.findHeadMessageByCallId(call.externalId);
      if (!callMessage) {
        logger.error(`[TRANSCRIPT-READY] skipped | call_id=${call.externalId}, reason=no_call_message`);
        return;
      }
      const { transcriptService } = await import('@/services/transcriptService');
      await transcriptService.processCallWithSummary(call.externalId, callMessage.messageId, hasTranscript, {
        rethrowSealedSummaryFailure: true,
      });
    },
  );
}
