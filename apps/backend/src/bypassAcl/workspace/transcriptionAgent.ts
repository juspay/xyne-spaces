import { inWorkspace } from '../base';
import type { AgentAnswer } from '@/controllers/transcriptionAgentController';

/** What the transcription agent asked about the call named in its URL. */
export type TranscriptionAgentRequest =
  | { kind: 'transcriptReady'; callId: string; body: unknown }
  | { kind: 'session'; callId: string; body: unknown }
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
 * A queued transcript-ready job (queues/transcriptReadyQueue): the summary or note-taker pipeline,
 * in the workspace of the call it names, as the call's creator, as the webhook that queued it was.
 */
export function inTranscriptReadyCallWorkspace<T>(
  call: { createdByUserId: string; workspaceId: string },
  fn: () => Promise<T>,
): Promise<T> {
  return inWorkspace(
    [],
    "transcript-ready job: runs after the agent's webhook, scoped to the named call's workspace",
    { userId: call.createdByUserId, workspaceId: call.workspaceId },
    fn,
  );
}
