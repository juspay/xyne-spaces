/**
 * Custom-field activity rows. A STRING field's text is an UnreadableString, so its row is a
 * CUSTOM_FIELD one that carries no text: plain `{ field: 'customField', fieldName, change }`,
 * `change` saying whether the text was set, updated or cleared. Every other type's value is plain
 * and stays a METADATA row with its old and new values.
 */
import { ActivityType, FormFieldType } from '@xyne/shared';
import type { UnreadableString } from '@xyne/spec';

export type CustomFieldChange = {
  fieldName: string;
  fieldType: FormFieldType;
  oldValue: string | UnreadableString | null;
  newValue: string | UnreadableString | null;
  contextName?: string;
  isAutomation?: boolean;
  isAiClassification?: boolean;
};

/** Whether a text has a value: a plain one when not empty, an UnreadableString always. */
const hasText = (value: string | UnreadableString | null): boolean => value !== null && value !== '';

/** Each change's `activityType` and `value`, in order. */
export function customFieldActivityRows(changes: readonly CustomFieldChange[]) {
  return changes.map(({ fieldName, fieldType, oldValue, newValue, contextName, isAutomation, isAiClassification }) => {
    const facts = {
      field: 'customField',
      fieldName,
      ...(contextName && { contextName }),
      ...(isAutomation && { isAutomation }),
      ...(isAiClassification && { isAiClassification }),
    };
    if (fieldType !== FormFieldType.STRING) {
      return { activityType: ActivityType.METADATA, value: { ...facts, oldValue, newValue } };
    }
    const change = !hasText(newValue) ? 'cleared' : hasText(oldValue) ? 'updated' : 'set';
    return { activityType: ActivityType.CUSTOM_FIELD, value: { ...facts, change } };
  });
}
