// A Xyne Apps bot's v2 Flow UI card, from the JSON text it sent sealed: checked (the flowErrors
// fact) and built into the message content or the popup's flow (compose template appFlowMessage).
// Moved from the backend's chat controller and ephemeral delivery, which held the flow as plaintext.
import { validateFlowDefinition } from './flowSchema.js';
import { flowFallbackLabel } from './flowCardLabel.js';
import { encodeHtmlAttr } from './composeHelpers.js';

type FlowLike = Record<string, unknown> & { screenId?: unknown; components?: unknown; data?: unknown; state?: unknown };

/** The flow parsed from its JSON text; null when it is not a JSON object. */
function parseFlow(json: string): FlowLike | null {
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as FlowLike) : null;
  } catch {
    return null;
  }
}

/** What an app may leave out, filled: screenId (→ `screenId`), components, state.loadingComponentIds. */
function completeFlow(flow: FlowLike, screenId: string): FlowLike {
  const state = flow.state && typeof flow.state === 'object' && !Array.isArray(flow.state) ? (flow.state as Record<string, unknown>) : null;
  return {
    ...flow,
    screenId: flow.screenId ?? screenId,
    components: flow.components ?? [],
    ...(state && { state: { ...state, loadingComponentIds: state.loadingComponentIds ?? [] } }),
  };
}

/** `path: message` per issue, as the apps API has always answered an invalid flow. */
function issuesOf(error: { issues: { path: PropertyKey[]; message: string }[] }): string[] {
  return error.issues.map((issue) => `${issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ` : ''}${issue.message}`);
}

/**
 * The `flowErrors` fact: null when `json` is a valid flow once what an app may leave out is
 * filled, else what is wrong with it.
 */
export function flowErrorsOf(json: string): string[] | null {
  const flow = parseFlow(json);
  if (!flow) return ['flow: must be a JSON object'];
  const result = validateFlowDefinition(completeFlow(flow, 'screen'));
  return result.success ? null : issuesOf(result.error);
}

/** The compose template appFlowMessage (see its declaration in @xyne/spec). */
export function buildAppFlowMessage(input: {
  flow: string;
  appId: string;
  flowId: string;
  complete: boolean;
  idFromScreen: boolean;
  token: string | null;
  output: 'content' | 'json';
}): string {
  const parsed = parseFlow(input.flow);
  if (!parsed) throw new Error('appFlowMessage: the flow is not a JSON object');
  const result = validateFlowDefinition(input.complete ? completeFlow(parsed, input.flowId) : parsed);
  if (!result.success) throw new Error('appFlowMessage: the flow is not a valid flow');
  // The token goes in `data`, after validation: the schema strips unknown top-level keys, while
  // `data` is a passthrough record that survives every round-trip back through context.flowJSON.
  const flowJSON =
    input.token === null ? result.data : { ...result.data, data: { ...(result.data.data ?? {}), __xyneFlowToken: input.token } };
  if (input.output === 'json') return JSON.stringify(flowJSON);
  const flowId = input.idFromScreen ? (result.data.screenId ?? input.flowId) : input.flowId;
  // `&` as a JSON escape: text such as `&amp;` in the flow must not be decoded with the attribute.
  const escapedJSON = JSON.stringify(flowJSON).replace(/&/g, '\\u0026').replace(/"/g, '&quot;');
  // Inner text = notification/preview fallback (shown when the widget isn't rendered).
  const fallback = encodeHtmlAttr(flowFallbackLabel(flowJSON));
  return `<div data-flow-json="${escapedJSON}" data-flow-appid="${encodeHtmlAttr(input.appId)}" data-flow-id="${encodeHtmlAttr(flowId)}">${fallback}</div>`;
}
