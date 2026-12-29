import { isVoiceAgentIdentity } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { isLiveKitNotFoundError, livekitService } from '@/services/liveKitService';
import { isHumanParticipant } from '@/services/livekitParticipants';
import { logger } from '@/utils/logger';

/**
 * POST /calls/:callId/colleague-control: a participant's control of the call's voice agent (Xyne
 * Colleague). The browsers' own data messages are end-to-end encrypted, and the keyless colleague
 * holds no call key to read them, so the control goes to it from the server instead: a data message
 * to the agent only, which carries who sent it as LiveKit has them (their login's identity), never
 * as the request says. Identities only: the backend reads no participant names (the gateway lets
 * none through), and the colleague has them from the room itself. Control only: who talks with the
 * agent, never what is said.
 */
export const sendColleagueControl = controller(
  api.calls.call.colleagueControl,
  { invalidRequest: () => new ContractError(400, { success: false, error: 'agent and command (talk, stop, ask, approve) are required' }) },
  async ({ params, body, user }) => {
    const { callId } = params;
    const { agent, command, newControllerId } = body;
    if (!isVoiceAgentIdentity(agent)) throw new ContractError(400, { success: false, error: 'agent must be a voice agent' });
    if (command === 'approve' && !newControllerId) {
      throw new ContractError(400, { success: false, error: 'approve needs newControllerId' });
    }

    try {
      // One look at the room (none when it is gone): every check sees the same participants.
      const listed = await livekitService.listParticipantsOrThrow(callId).catch((error: unknown) => {
        if (isLiveKitNotFoundError(error)) return [];
        throw error;
      });
      const inRoom = new Map(listed.map((p) => [p.identity, p]));
      const me = inRoom.get(user!.id);
      if (!me || !isHumanParticipant(me)) throw new ContractError(403, { success: false, error: 'You are not in this call' });
      if (!inRoom.has(agent)) {
        throw new ContractError(404, { success: false, error: 'The agent is not in this call' });
      }
      const from = { id: me.identity };

      let message: Record<string, unknown>;
      switch (command) {
        case 'talk':
        case 'stop':
          message = { type: 'ai_voice_toggle', enabled: command === 'talk' };
          break;
        case 'ask':
          // eslint-disable-next-line @typescript-eslint/naming-convention
          message = { type: 'ai_control_request', requester_id: from.id };
          break;
        case 'approve': {
          const to = inRoom.get(newControllerId!);
          if (!to || !isHumanParticipant(to)) {
            throw new ContractError(409, { success: false, error: 'Who would get control is not in this call' });
          }
          // eslint-disable-next-line @typescript-eslint/naming-convention
          message = { type: 'ai_control_transfer', new_controller_id: to.identity };
          break;
        }
      }

      await livekitService.sendDataTo(callId, [agent], { ...message, agent, from });
      logger.info(`[ColleagueControl] sent | callId=${callId}, agent=${agent}, command=${command}, from=${from.id}`);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`[ColleagueControl] failed | callId=${callId}, agent=${agent}, command=${command}, error=`, error);
      throw new ContractError(502, { success: false, error: 'Could not reach the agent' });
    }
  },
);
