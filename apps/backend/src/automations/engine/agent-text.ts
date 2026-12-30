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

/** Whether a step's field at `location` (`title`, `headers.X`) takes an agent's text: its `agentTextFields` (else its `unreadableTextFields`) name it. */
export const takesAgentText = (location: string, unreadableTextFields: readonly string[] | undefined): boolean =>
  !!unreadableTextFields?.includes(location);

/** Throws when `config` puts an agent's text in a setting that can't take it: a run never goes on with it empty. */
export function assertAgentTextAllowed(
  config: Record<string, unknown>,
  resolve: (path: string) => unknown,
  unreadableTextFields: readonly string[],
): void {
  for (const { refPath, location } of collectRefs(config, 'config')) {
    if (refPath.startsWith('trigger.')) continue;
    const value = resolve(refPath);
    if (!holdsUnreadable(value)) continue;
    const setting = location.slice('config.'.length);
    const raw = config[setting];
    // A whole object is no text: only its JSON inside longer text is.
    const wholeObject = !(value instanceof UnreadableString) && typeof raw === 'string' && isPureRef(raw) && extractRefPath(raw) === refPath;
    if (!takesAgentText(setting, unreadableTextFields) || wholeObject) throw new Error(agentTextRefused(setting, refPath));
  }
}
