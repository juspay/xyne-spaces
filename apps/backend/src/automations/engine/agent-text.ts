import { UnreadableString } from '@xyne/spec';
import { isStorageCiphertext } from '@/workflowsV2/encryption/workflowTransit';
import { collectRefs, extractRefPath, isPureRef } from '../util/variable-ref';
import type { AutomationContext } from '../types/context';

/**
 * An agent's answer in a run's saved data: a JSON object whose texts are the workspace's ciphertext
 * (the claw-callback stores it), its keys, numbers and booleans readable. Steps get each text as an
 * UnreadableString, which only their `unreadableTextFields` take.
 */
const AGENT_STEP = 'RUN_AGENT';

export const isAgentStep = (context: AutomationContext, stepId: string): boolean =>
  context.steps[stepId]?.type === AGENT_STEP;

/** `value` with each stored text in it as an UnreadableString. */
export function openAgentAnswer(value: unknown): unknown {
  if (isStorageCiphertext(value)) return UnreadableString.make(value);
  if (Array.isArray(value)) return value.map(openAgentAnswer);
  if (value && typeof value === 'object' && !(value instanceof UnreadableString)) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, openAgentAnswer(inner)]));
  }
  return value;
}

export function holdsUnreadable(value: unknown): boolean {
  if (value instanceof UnreadableString) return true;
  return !!value && typeof value === 'object' && Object.values(value).some(holdsUnreadable);
}

/** Why a setting can't be filled with an agent's text, for the author. */
export const agentTextRefused = (setting: string, ref: string): string =>
  `"${setting}" can't be filled with {{${ref}}}: an agent's text answer is encrypted, so an automation can only put it in the text of a message, an email or a webhook. Choose a fixed value here.`;

/** The same for a whole answer as a text setting's only content. */
export const wholeAnswerRefused = (setting: string, ref: string): string =>
  `"${setting}" can't be only {{${ref}}}: that is an agent's whole answer, not a text. Pick one of its fields, or write text around it.`;

/** Why a later step can't read what a step with an agent's text doesn't keep. */
export const agentTextNotKept = (ref: string): string =>
  `{{${ref}}} isn't kept, because that step used an agent's text answer, which is encrypted. Use the agent step's own output.`;

/** Throws for a path that reads what isn't kept of a step with an agent's text: that setting, or a webhook's reply to it. */
export function assertKept(context: AutomationContext, segments: readonly string[]): void {
  const [stepId = '', part, field = ''] = segments;
  const step = context.steps[stepId];
  if (!step?.agentTextIn?.length) return;
  // A GET sends no body, and its reply is kept as usual.
  const noReply = part === 'output' && step.type === 'TRIGGER_WEBHOOK' && step.input?.['method'] !== 'GET' && step.agentTextIn.includes('body') && ['', 'responseBody', 'responseJson'].includes(field);
  if (noReply || (part === 'input' && (!field || step.agentTextIn.includes(field)))) throw new Error(agentTextNotKept(segments.join('.')));
}

/** Whether a step's field at `location` (`title`, `headers.X`) takes an agent's text: its `agentTextFields` (else its `unreadableTextFields`) name it. */
export const takesAgentText = (location: string, unreadableTextFields: readonly string[] | undefined): boolean =>
  !!unreadableTextFields?.includes(location);

/**
 * The settings of `config` that hold an agent's text. Throws when one of them can't take it: a run never
 * goes on with it empty.
 */
export function assertAgentTextAllowed(
  config: Record<string, unknown>,
  resolve: (path: string) => unknown,
  unreadableTextFields: readonly string[],
): string[] {
  const holding = new Set<string>();
  for (const { refPath, location } of collectRefs(config, 'config')) {
    if (refPath.startsWith('trigger.')) continue;
    const value = resolve(refPath);
    if (!holdsUnreadable(value)) continue;
    const setting = location.slice('config.'.length);
    const raw = config[setting];
    // A whole object is no text: only its JSON inside longer text is.
    const wholeObject = !(value instanceof UnreadableString) && typeof raw === 'string' && isPureRef(raw) && extractRefPath(raw) === refPath;
    if (!takesAgentText(setting, unreadableTextFields)) throw new Error(agentTextRefused(setting, refPath));
    if (wholeObject) throw new Error(wholeAnswerRefused(setting, refPath));
    holding.add(setting);
  }
  return [...holding];
}
