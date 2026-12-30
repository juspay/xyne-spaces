import { apiInstance } from './clients/apiClient';
import {
  validateAppActionResponse,
  formatValidationErrors,
  type ActionRequest,
  type AppActionResponse,
  type FlowDefinition,
} from '@xyne/shared';
import type { ToolCall } from '../../../../packages/xyne-claw-shared/browser/device';
import { cardClickStartsRun } from '../../../../packages/xyne-claw-shared/src/flow/card-runs';

export const flowActionService = {
  /**
   * Execute a flow action.
   * Sends the full current screen JSON (stateless) and returns the app backend response.
   */
  execute: async (params: {
    actionId: string;
    type: 'submit' | 'inputChange';
    values: Record<string, unknown>;
    flowJSON: FlowDefinition;
    messageId: string;
    conversationId: string;
    applyToDraft?: boolean;
    /** This browser's signature over a write card's tool call (signedWriteAction). */
    deviceSignature?: string;
    /** This browser's signature for the Claw agent run the click starts (signedCardRun). */
    runSignature?: string;
  }): Promise<AppActionResponse> => {
    // Ephemeral cards are never persisted, so the server cannot look up which app
    // owns this one. It signs a token into the flow's `data` at post time and
    // re-mints it on every screen advance; read it back out here so neither
    // FlowRenderer nor any other caller has to know the mechanism exists.
    const token = params.flowJSON.data?.['__xyneFlowToken'];

    const body: ActionRequest = {
      actionId: params.actionId,
      type: params.type,
      values: params.values,
      context: {
        flowJSON: params.flowJSON,
        messageId: params.messageId,
        conversationId: params.conversationId,
        ...(typeof token === 'string' && token ? { token } : {}),
      },
      ...(params.applyToDraft ? { applyToDraft: true } : {}),
      ...(params.deviceSignature ? { deviceSignature: params.deviceSignature } : {}),
      ...(params.runSignature ? { runSignature: params.runSignature } : {}),
    };

    const response = await apiInstance.post('/flow/action', body);
    const raw: unknown = response.data;

    const result = validateAppActionResponse(raw);
    if (!result.success) {
      const errors = formatValidationErrors(result);
      throw new Error(`Invalid response from server: ${errors.join(', ')}`);
    }

    return result.data as AppActionResponse;
  },
};

/** The write card buttons that run the tool (decline and twin/schedule cards don't). */
const SIGNED_WRITE_ACTIONS = new Set([
  'approve-write',
  'approve-continue',
  'retry-write',
  'retry-continue',
]);

/**
 * The tool call a Claw write card's `actionId` would run, when it runs one: the card's
 * `data.serverType`, `data.tool`, `data.params` (JSON text), `data.agentSlug` and
 * `data.subagentId`, in `conversationId`, or in `data.runConversationId` when its texts were written
 * in another one. The clicking browser signs it (clawToolSignature).
 */
export function signedWriteAction(
  flowJSON: FlowDefinition,
  actionId: string,
  conversationId: string,
): ToolCall | null {
  const data = flowJSON.data;
  if (!data || data['actionType'] !== 'write' || !SIGNED_WRITE_ACTIONS.has(actionId)) return null;
  const server = data['serverType'];
  const tool = data['tool'];
  const paramsText = data['params'];
  if (typeof server !== 'string' || typeof tool !== 'string' || typeof paramsText !== 'string') {
    return null;
  }
  let params: unknown;
  try {
    params = JSON.parse(paramsText);
  } catch {
    return null;
  }
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return {
    server,
    tool,
    params,
    conversation: text(data['runConversationId']) ?? conversationId,
    agent: text(data['agentSlug']),
    subagent: text(data['subagentId']),
  };
}

/** claw-auth's refusal of a run whose browser isn't approved (start-run.ts RUN_APPROVAL_REQUIRED), at the end of its message. */
const RUN_APPROVAL_REQUIRED = /\bapproval-required$/;

/**
 * Whether the click's run was refused because Claw doesn't know this browser: it signed, but with a key
 * that was revoked, has expired, or was approved for another account in this browser. Nothing started.
 */
export function isRunApprovalRefusal(response: AppActionResponse): boolean {
  return response.type === 'error' && RUN_APPROVAL_REQUIRED.test((response.message ?? '').trim());
}

/**
 * Whether a refused click on this card can be sent again: the Brain card's Build all can. An agent-call
 * card marks itself handled before its run starts, so a second click would answer "Already handled".
 */
export function canResendRefusedRun(flowJSON: FlowDefinition): boolean {
  return flowJSON.data?.['actionType'] === 'brain-build';
}

/** A card click that starts a Claw agent run: what the clicking browser signs for it. */
export interface CardRun {
  /** The conversation the run starts in. */
  conversation: string;
  /** The card's message. */
  message: string;
  action: string;
}

/**
 * The run a click on a Claw agent's card starts, when it starts one (cardClickStartsRun): in the
 * card's `data.conversationId` (a write card's continuation runs in the card's own
 * `conversationId`), answering the card's `messageId`. The clicking browser signs it with the
 * values it sends (clawCardRunSignature); claw-auth starts the run only with that signature.
 */
export function signedCardRun(
  flowJSON: FlowDefinition,
  actionId: string,
  conversationId: string,
  messageId: string,
): CardRun | null {
  const data = flowJSON.data;
  if (!data || !cardClickStartsRun(data['actionType'], actionId)) return null;
  const cardConversation = data['conversationId'];
  const conversation =
    data['actionType'] !== 'write' && typeof cardConversation === 'string' && cardConversation
      ? cardConversation
      : conversationId;
  return { conversation, message: messageId, action: actionId };
}
