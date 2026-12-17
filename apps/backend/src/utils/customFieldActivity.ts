/**
 * Custom-field activity rows. A STRING field's text is encrypted at rest, so its row is a
 * CUSTOM_FIELD one whose value is built by compose and sealed as a whole (SEALED_ON_ROW). Every
 * other type's value is stored in plain columns and stays a plain METADATA row.
 */
import { ActivityType, FormFieldType } from '@xyne/shared';
import { customFieldActivityTemplate, type UnreadableString } from '@xyne/spec';
import { composeBatch } from '@/services/encryption/sealedBuilder';
import { asSealed } from './descriptionActivity';

export type CustomFieldChange = {
  fieldName: string;
  fieldType: FormFieldType;
  oldValue: string | UnreadableString | null;
  newValue: string | UnreadableString | null;
  contextName?: string;
  isAutomation?: boolean;
  isAiClassification?: boolean;
};

const plainValue = ({ fieldName, oldValue, newValue, contextName, isAutomation, isAiClassification }: CustomFieldChange) => ({
  field: 'customField',
  fieldName,
  oldValue,
  newValue,
  ...(contextName && { contextName }),
  ...(isAutomation && { isAutomation }),
  ...(isAiClassification && { isAiClassification }),
});

/** Each change's `activityType` and `value`, in order. */
export async function customFieldActivityRows(changes: readonly CustomFieldChange[], workspaceId: string) {
  const texts = changes.filter((change) => change.fieldType === FormFieldType.STRING);
  const composed = await composeBatch(
    texts.map(({ fieldType: _, oldValue, newValue, ...facts }) => ({
      template: customFieldActivityTemplate,
      inputs: { ...facts, oldValue: asSealed(oldValue), newValue: asSealed(newValue) },
    })),
    { workspaceId },
  );
  const sealed = new Map(texts.map((change, index) => [change, composed[index]]));
  return changes.map((change) => {
    const result = sealed.get(change);
    if (result) {
      if (result.unchanged) throw new Error('customFieldActivity: compose returned no value');
      return { activityType: ActivityType.CUSTOM_FIELD, value: result.value };
    }
    return { activityType: ActivityType.METADATA, value: plainValue(change) };
  });
}
