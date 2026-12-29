// Hidden (DLP-tokenized) values on a board: how they are grouped, counted and kept out of a new
// ticket's seed.
//
// Every stored copy of one hidden value has its own token, so a token says nothing about which
// tickets share a value. What they share is the row's `textHash`, the fingerprint of the original
// value. A group of a hidden value is keyed on it, as the counts service keys it.
import { FormFieldType, containsDlpToken, isFingerprintFilterValue } from '@xyne/shared';

/** The group for a hidden value whose fingerprint is not known yet (the DLP scan sets it). */
export const HIDDEN_VALUE_GROUP = 'Hidden value';

const TEXT_HASH = /^[0-9a-f]{64}$/;
// A token's text in any letter case: a group key is folded to lower case, and a folded token no
// longer parses as one.
const TOKEN_TEXT = /dlp1[.-]/i;

/** Whether text holds a DLP token, in any letter case. */
export const holdsTokenText = (text: unknown): boolean =>
  typeof text === 'string' && TOKEN_TEXT.test(text);

/**
 * The group key of a STRING value that holds a token: the row's fingerprint, or HIDDEN_VALUE_GROUP
 * when it has none yet. Null for ordinary text, which is grouped by its folded spelling.
 */
export const hiddenValueGroupKey = (
  value: unknown,
  textHash: string | null | undefined,
): string | null => {
  if (typeof value !== 'string' || !containsDlpToken(value)) {
    return null;
  }
  return textHash && TEXT_HASH.test(textHash) ? textHash : HIDDEN_VALUE_GROUP;
};

/** Whether a group key is a fingerprint, so its page is selected on `textHash`. */
export const isTextHashGroupKey = (groupKey: string | undefined): groupKey is string =>
  typeof groupKey === 'string' && TEXT_HASH.test(groupKey);

/**
 * What a group header shows. A group named by a hidden value shows that value as a chip (the name
 * the counts sent, which is a token); with no such name it shows a plain label, never its key.
 */
export const hiddenValueGroupName = (groupKey: string, displayName: string): string | null => {
  if (containsDlpToken(displayName)) {
    return displayName;
  }
  if (groupKey === HIDDEN_VALUE_GROUP || holdsTokenText(displayName)) {
    return HIDDEN_VALUE_GROUP;
  }
  return isTextHashGroupKey(groupKey) && displayName === groupKey ? HIDDEN_VALUE_GROUP : null;
};

/** A new ticket never takes a hidden value from a group: the token belongs to another row. */
export const canSeedGroupValue = (groupKey: string, value: unknown): boolean =>
  groupKey !== HIDDEN_VALUE_GROUP && !isTextHashGroupKey(groupKey) && !holdsTokenText(value);

type CountsRequestShape = {
  filters?: { dynamicFields?: Record<string, unknown> | undefined } | undefined;
  groupBy?: unknown;
};
type CountsSnapshotShape = { formFieldValues?: Record<string, unknown> } | null | undefined;

/**
 * Whether a live count event has to be answered with a refetch. A count event carries a field's
 * value but not its fingerprint, so the browser cannot tell whether a ticket matches a filter on a
 * hidden value, nor which hidden-value group it belongs to.
 */
export const countsNeedRefetchForHiddenValues = (
  request: CountsRequestShape,
  event: { ticket: CountsSnapshotShape; previousTicket?: CountsSnapshotShape },
): boolean => {
  const filtered = Object.values(request.filters?.dynamicFields ?? {}).some(
    value => Array.isArray(value) && value.some(isFingerprintFilterValue),
  );
  if (filtered) {
    return true;
  }
  const groupBy = request.groupBy as { type?: unknown; fieldId?: unknown; fieldType?: unknown };
  if (
    typeof groupBy !== 'object' ||
    groupBy === null ||
    groupBy.type !== 'formField' ||
    groupBy.fieldType !== FormFieldType.STRING ||
    typeof groupBy.fieldId !== 'string'
  ) {
    return false;
  }
  const fieldId = groupBy.fieldId;
  return [event.ticket, event.previousTicket].some(snapshot =>
    holdsTokenText(snapshot?.formFieldValues?.[fieldId]),
  );
};
