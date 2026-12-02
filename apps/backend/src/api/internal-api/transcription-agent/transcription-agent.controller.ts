import { internalApi } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { transcriptionAgentController, type AgentAnswer } from '@/controllers/transcriptionAgentController';

/**
 * The transcription agent's routes (routes/transcriptionAgent.ts before), `x-api-key` login.
 * Each resolves the call in the URL first and runs in its workspace (inCallWorkspace); the
 * handlers check the request themselves, after that lookup, as they always have.
 */

/** The success, or the refusal thrown. */
function answered(answer: AgentAnswer): Record<string, unknown> {
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body as ConstructorParameters<typeof ContractError>[1]);
  return answer.body;
}

/** POST /internal/transcription-agent/:callId/transcript-ready */
export const transcriptReady = controller(internalApi.transcriptionAgent.transcriptReady, async ({ params, body }) =>
  answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, () => transcriptionAgentController.transcriptReadyAnswer(params.callId, body)),
  ) as { success: true; message: string },
);

/** POST /internal/transcription-agent/:callId/session: every answer after the call lookup is `no-store`. */
export const session = controller(internalApi.transcriptionAgent.session, async ({ params, body }, reply) =>
  answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, () => {
      reply.header('Cache-Control', 'no-store');
      return transcriptionAgentController.callSessionAnswer(params.callId, body);
    }),
  ) as { success: true; encrypted: boolean },
);

/** GET /internal/transcription-agent/:callId/my-tickets */
export const myTickets = controller(internalApi.transcriptionAgent.myTickets, async ({ params, query }) =>
  answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, () => transcriptionAgentController.myTicketsAnswer(params.callId, query)),
  ) as { success: true; tickets: Record<string, unknown>[]; count: number },
);

/** GET /internal/transcription-agent/:callId/search-users */
export const searchUsers = controller(internalApi.transcriptionAgent.searchUsers, async ({ params, query }) =>
  answered(
    await transcriptionAgentController.inCallWorkspace(params.callId, () => transcriptionAgentController.searchUsersAnswer(params.callId, query)),
  ) as { success: true; users: { id: string; name: string; email: string }[]; count: number },
);
