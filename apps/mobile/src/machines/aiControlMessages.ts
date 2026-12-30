import {
  AI_DATA_TOPIC,
  parseAIDataMessage,
  type AIInviteUser,
  type decodeDataPayload,
} from '@xyne/shared';

import { isAiAgentIdentity } from '../components/call/callIdentity';

type DataMessage = NonNullable<ReturnType<typeof decodeDataPayload>>;

/** The room machine events a call data message can turn into. */
export type AIControlMachineEvent =
  | { type: 'AI_INVITE_ACTION'; users: AIInviteUser[]; suggestedMessage: string }
  | {
      type: 'AI_CREATE_TICKET_ACTION';
      title: string;
      description: string;
      assignedToName?: string;
      boardId?: string;
    }
  | { type: 'AI_CONTROLLER_CHANGED'; controller: string | null; controllerName: string | null }
  | { type: 'AI_CONTROL_REQUEST'; requesterId: string; requesterName: string }
  | { type: 'AI_CONTROL_REQUEST_DENIED'; senderId: string; fromAgent: boolean };

/** Who LiveKit says sent a data message; the message's own fields can say anything. */
export interface DataSender {
  identity: string;
  name?: string | undefined;
}

/**
 * Turns an AI control message into a room machine event, trusting only what its sender may
 * say, as the web app does. Anyone in the call can publish data, so:
 * - who controls the AI comes only from the agent's own `ai_controller_changed`. People's
 *   `ai_voice_toggle` and `ai_control_transfer` are commands to the agent, which announces
 *   the outcome itself;
 * - a control request counts only from the person it names, shown under their call name;
 * - a denial carries who sent it: the room machine takes it only from whoever can decide on the
 *   request, the AI's controller or the agent;
 * - invite and ticket actions come only from the agent.
 */
export function aiControlEventFromData(
  data: DataMessage,
  sender: DataSender | undefined,
  topic: string | undefined,
): AIControlMachineEvent | null {
  const fromAgent = isAiAgentIdentity(sender?.identity);

  switch (data.type) {
    case 'ai_control_transfer':
    case 'ai_voice_toggle':
      return null;
    case 'ai_control_request_denied':
      return sender?.identity
        ? { type: 'AI_CONTROL_REQUEST_DENIED', senderId: sender.identity, fromAgent }
        : null;
  }

  const event = parseAIDataMessage(data);
  if (!event) return null;

  switch (event.type) {
    case 'AI_INVITE':
      return fromAgent && topic === AI_DATA_TOPIC
        ? { type: 'AI_INVITE_ACTION', users: event.users, suggestedMessage: event.suggestedMessage }
        : null;
    case 'AI_CREATE_TICKET':
      return fromAgent && topic === AI_DATA_TOPIC
        ? {
            type: 'AI_CREATE_TICKET_ACTION',
            title: event.title,
            description: event.description,
            ...(event.assignedToName && { assignedToName: event.assignedToName }),
            ...(event.boardId && { boardId: event.boardId }),
          }
        : null;
    case 'AI_CONTROLLER_CHANGED':
      return fromAgent
        ? {
            type: 'AI_CONTROLLER_CHANGED',
            controller: event.controller,
            controllerName: event.controllerName,
          }
        : null;
    case 'AI_CONTROL_REQUEST':
      return sender && !fromAgent && event.requesterId === sender.identity
        ? {
            type: 'AI_CONTROL_REQUEST',
            requesterId: sender.identity,
            requesterName: sender.name || sender.identity,
          }
        : null;
    default:
      return null;
  }
}

/** A denial counts only from the AI's controller, who decides on requests, or the agent. */
export function canDenyControlRequest(
  event: { senderId: string; fromAgent: boolean },
  aiController: { id: string } | null,
): boolean {
  return event.fromAgent || (aiController !== null && event.senderId === aiController.id);
}
