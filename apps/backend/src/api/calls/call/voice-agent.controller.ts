import { api, CallStatus } from '@xyne/shared';
import { callController } from '@/controllers/callController';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { voiceAgentSandbox } from '@/services/voiceAgentSandbox';
import { logger } from '@/utils/logger';

// ─── Ming, the voice agent, in a call (/calls/:callId/voice-agent); see services/voiceAgentSandbox.ts ──

async function participantCall(callId: string, userId: string) {
  const call = await repositories.calls.findByExternalId(callId);
  if (!call) throw new ContractError(404, { success: false, error: 'Call not found' });
  if (!(await callController.assertCallParticipant(callId, userId))) {
    throw new ContractError(403, { success: false, error: 'Only call participants can do this' });
  }
  return call;
}

/** Runs `fn`; a refusal passes through, anything else is logged and answered as a 500. */
async function guarded<T>(what: string, callId: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`[VoiceAgentController] ${what} failed | callId=${callId}, error=`, error);
    throw new ContractError(500, { success: false, error: `Failed to ${what} the voice agent` });
  }
}

export const getVoiceAgent = controller(api.calls.call.voiceAgent, ({ params, user }) =>
  guarded('check', params.callId, async () => {
    await participantCall(params.callId, user!.id);
    const available = voiceAgentSandbox.isConfigured();
    return { success: true as const, available, busyElsewhere: available && (await voiceAgentSandbox.busyElsewhere(params.callId)) };
  }));

export const addVoiceAgent = controller(api.calls.call.voiceAgentAdd, ({ params, user }) =>
  guarded('add', params.callId, async () => {
    const call = await participantCall(params.callId, user!.id);
    if (call.status !== CallStatus.ACTIVE) throw new ContractError(409, { success: false, error: 'The call is not active' });
    if (!voiceAgentSandbox.isConfigured()) throw new ContractError(503, { success: false, error: 'The voice agent is not set up' });
    if (await voiceAgentSandbox.busyElsewhere(params.callId)) throw new ContractError(409, { success: false, error: 'Ming is in another call' });
    await voiceAgentSandbox.add(params.callId);
    return { success: true as const };
  }));

export const removeVoiceAgent = controller(api.calls.call.voiceAgentRemove, ({ params, user }) =>
  guarded('remove', params.callId, async () => {
    await participantCall(params.callId, user!.id);
    await voiceAgentSandbox.remove(params.callId);
    return { success: true as const };
  }));
