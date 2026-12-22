import { internalApi } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { AGENT_SESSION_HEADER } from '@/services/scopedTokenService';
import { transcriptionAgentController, type AgentAnswer } from '@/controllers/transcriptionAgentController';

/**
 * The transcription agent's routes (routes/transcriptionAgent.ts before), `x-api-key` login; all
 * but `session` also need the token `session` gave (`x-agent-session`).
 * Each resolves the call in the URL first and runs in its workspace (inCallWorkspace); the
 * handlers check the request themselves, after that lookup, as they always have.
 */

/** The success, or the refusal thrown. */
function answered(answer: AgentAnswer): Record<string, unknown> {
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body as ConstructorParameters<typeof ContractError>[1]);
  return answer.body;
}

/** POST /internal/transcription-agent/:callId/transcript-ready */
export const transcriptReady = controller(internalApi.transcriptionAgent.transcriptReady, async ({ params, body, headers }) =>
  answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, { kind: 'transcriptReady', callId: params.callId, body }, headers[AGENT_SESSION_HEADER]),
  ) as { success: true; message: string },
);

/** POST /internal/transcription-agent/:callId/session: every answer is `no-store`. */
export const session = controller(internalApi.transcriptionAgent.session, async ({ params, body }, reply) => {
  reply.header('Cache-Control', 'no-store');
  return answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, { kind: 'session', callId: params.callId, body }),
  ) as { success: true; encrypted: boolean; sessionToken: string };
});

/** GET /internal/transcription-agent/:callId/my-tickets */
export const myTickets = controller(internalApi.transcriptionAgent.myTickets, async ({ params, query, headers }) =>
  answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, { kind: 'myTickets', callId: params.callId, query }, headers[AGENT_SESSION_HEADER]),
  ) as { success: true; tickets: Record<string, unknown>[]; count: number },
);

/** GET /internal/transcription-agent/:callId/search-users */
export const searchUsers = controller(internalApi.transcriptionAgent.searchUsers, async ({ params, query, headers }) =>
  answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, { kind: 'searchUsers', callId: params.callId, query }, headers[AGENT_SESSION_HEADER]),
  ) as { success: true; users: { id: string; name: string; email: string }[]; count: number },
);
