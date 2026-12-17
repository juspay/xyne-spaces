import type { UnreadableString } from '@xyne/spec';
import { matchKeywordsSafe } from '@/services/encryption/unreadableBuilder';
import { logger } from '@/utils/logger';
import type { FormFieldChanges, FormFieldCondition, TicketChange } from './ticket-updated-schema';

export type FormFieldTexts = Record<string, UnreadableString>;

/** An event's form-field part. Changed text goes only in `_transient`, which is never stored with the run. */
export function formFieldChangesPayload(changes: FormFieldChanges): {
  formFieldChanges: Record<string, TicketChange>;
  _transient?: { formFieldTexts: FormFieldTexts };
} {
  const formFieldChanges: Record<string, TicketChange> = {};
  const formFieldTexts: FormFieldTexts = {};
  for (const [key, { text, ...change }] of Object.entries(changes)) {
    formFieldChanges[key] = change;
    if (text) formFieldTexts[key] = text;
  }
  return {
    formFieldChanges,
    ...(Object.keys(formFieldTexts).length > 0 ? { _transient: { formFieldTexts } } : {}),
  };
}

/** The payload as stored with the run: for changed text, only whether a "contains" condition matched it. */
export async function projectFormFieldTexts(
  conditions: readonly FormFieldCondition[],
  payload: Record<string, unknown>,
  workspaceId: string,
): Promise<Record<string, unknown>> {
  const { _transient, ...rest } = payload as { _transient?: { formFieldTexts?: FormFieldTexts } };
  const texts = _transient?.formFieldTexts ?? {};
  const checks = conditions.flatMap(({ fieldId, match, value }) => {
    const word = (value ?? '').trim();
    const text = texts[fieldId];
    return match === 'contains' && word && text ? [{ fieldId, text, word }] : [];
  });
  if (checks.length === 0) return rest;
  const matches = await Promise.all(
    checks.map(async ({ fieldId, text, word }) => {
      try {
        return (await matchKeywordsSafe(text, new Map([[fieldId, [word]]]), { workspaceId })).size > 0;
      } catch (error) {
        // Not matched: the automation's other conditions still decide.
        logger.warn('[automations] "contains" check on a text field failed', {
          workspaceId,
          fieldId,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    }),
  );
  return { ...rest, formFieldTextMatched: matches.includes(true) };
}
