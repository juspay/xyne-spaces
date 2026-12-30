import type { UseQueryOptions } from '@tanstack/react-query';
import { hasAnyMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';
import { sealedClawCreate } from './clawDevice';
import { clawApiRequest, ClawApiError } from './clawRequest';

/** The agent draft card's flow-state key: what was retyped or re-picked on it. */
export const AGENT_EDITS_KEY = 'agent-edits';

export const AGENT_CARD_APPROVE = 'agent-draft-approve';

/**
 * The prompt of the draft `requestId`, opened for this browser (a `⟦text⟧` marker it can't open
 * stays). The card holds none. `phase` keys it: a created agent's prompt may have been retyped.
 */
export const agentDraftPromptQuery = (
  requestId: string,
  phase: string,
): UseQueryOptions<string, Error, string, string[]> => ({
  queryKey: ['claw-agent-draft-prompt', requestId, phase],
  queryFn: async (): Promise<string> =>
    (
      await clawApiRequest<{ systemPrompt: string }>(
        `/agents/draft-requests/${encodeURIComponent(requestId)}/prompt`,
        { texts: 'draftPrompt' },
      )
    ).systemPrompt,
  retry: false,
});

/** What stands in the prompt's place while there is none to show. */
export function draftPromptNote(prompt: string | undefined, error: Error | null): string | null {
  if (prompt !== undefined) return null;
  if (!error) return 'Loading the system prompt…';
  return error instanceof ClawApiError && error.status === 404
    ? 'Only the person who asked for this agent can see its system prompt.'
    : "Couldn't load the system prompt. Close this and open it again.";
}

/** Whether `prompt` is one this browser read, not a marker it couldn't open. */
export const isOpenPrompt = (prompt: string | undefined): prompt is string =>
  prompt !== undefined && !hasAnyMarker(prompt);

/** A draft card's submitted `values` with a retyped prompt sealed here for the agent approval makes; declining sends no edits. */
export async function withSealedDraftPrompt(
  actionId: string,
  values: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const edits = values[AGENT_EDITS_KEY];
  if (!edits || typeof edits !== 'object' || !('systemPrompt' in edits)) return values;
  if (actionId !== AGENT_CARD_APPROVE) {
    const { [AGENT_EDITS_KEY]: _, ...rest } = values;
    return rest;
  }
  return {
    ...values,
    [AGENT_EDITS_KEY]: await sealedClawCreate(edits as { systemPrompt?: unknown }, {
      systemPrompt: ['agent-prompt', {}],
    }),
  };
}
