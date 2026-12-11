import { apiInstance } from './clients/apiClient';
import {
  validateAppActionResponse,
  formatValidationErrors,
  type ActionRequest,
  type AppActionResponse,
  type FlowDefinition,
} from '@xyne/shared';
import type { ToolCall } from '../../../../packages/xyne-claw-shared/browser/device';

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
    /**
     * This browser's proof: over a write card's tool call (signedWriteAction), or over the run
     * a question card's answers continue into (startsSignedContinuation).
     */
    deviceSignature?: string;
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
 * Whether submitting this card continues the task in a run claw-auth starts for us
 * (flow-action.ts, actionType "user-answer" on the /ai surface — dispatchXyneAiContinuationRun).
 * That run needs a signature of this browser's and the server has none of its own, so the
 * click signs for the conversation. Every other card returns false: no needless passkey work.
 */
export function startsSignedContinuation(
  flowJSON: FlowDefinition,
  type: 'submit' | 'inputChange',
): boolean {
  const data = flowJSON.data;
  return (
    type === 'submit' && data?.['actionType'] === 'user-answer' && data['surface'] === 'xyne-ai'
  );
}

/**
 * The tool call a Claw write card's `actionId` would run, when it runs one: the card's
 * `data.serverType`, `data.tool`, `data.params` (JSON text), `data.agentSlug` and
 * `data.subagentId`, in `conversationId`. The clicking browser signs it (clawToolSignature).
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
    conversation: conversationId,
    agent: text(data['agentSlug']),
    subagent: text(data['subagentId']),
  };
}
