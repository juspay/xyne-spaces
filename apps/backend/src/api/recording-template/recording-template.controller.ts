import { api } from '@xyne/shared';
import { ContractError, controller, type Reply } from '@/framework/api';
import { recordingTemplateController, type RecordingTemplateAnswer } from '@/controllers/recordingTemplateController';
import { webhookLimiter } from '@/middleware/rateLimiters';

/**
 * The recording template's keys (routes/recordingTemplate.ts before), asked by the Xyne egress
 * fork. No login: egress's LiveKit recorder token is checked by recordingTemplateController.
 * Every answer, refusals included, is `Cache-Control: no-store`.
 */

/** The success, or the refusal thrown. */
function answered(reply: Reply, answer: RecordingTemplateAnswer): Record<string, unknown> {
  reply.header('Cache-Control', 'no-store');
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body as ConstructorParameters<typeof ContractError>[1]);
  return answer.body;
}

/** POST /recording-template/egress-call-key */
export const egressCallKey = controller(api.recordingTemplate.egressCallKey, { rateLimit: webhookLimiter, bodyLimit: '16kb' }, async (input, reply) =>
  answered(reply, await recordingTemplateController.egressCallKeyAnswer(input.body)) as { encrypted: boolean },
);

/** POST /recording-template/egress-storage-key */
export const egressStorageKey = controller(api.recordingTemplate.egressStorageKey, { rateLimit: webhookLimiter, bodyLimit: '16kb' }, async (input, reply) =>
  answered(reply, await recordingTemplateController.egressStorageKeyAnswer(input.body)) as { encrypt: boolean },
);

export const recorderEnded = controller(api.recordingTemplate.recorderEnded, { rateLimit: webhookLimiter, bodyLimit: '16kb' }, async (input, reply) =>
  answered(reply, await recordingTemplateController.recorderEndedAnswer(input.body)) as { success: boolean },
);
