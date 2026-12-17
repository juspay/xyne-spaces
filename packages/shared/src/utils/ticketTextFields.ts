import { FormFieldType, UNREADABLE_PRISMA_COLUMNS } from '@xyne/spec';

type FieldValues = Record<string, string | string[]>;

/**
 * A new ticket's custom field values as its create request carries them: the STRING fields' text
 * apart, as one JSON text the client encrypts. Until form field text is sealed at rest, all of
 * them stay in `dynamicFields`.
 */
export function ticketCreateFieldValues(
  fields: ReadonlyArray<{ fieldName: string; fieldType: string }>,
  values: FieldValues,
  textIsSealed: boolean = 'FormEntityValues' in UNREADABLE_PRISMA_COLUMNS,
): { dynamicFields: FieldValues; textFields?: string } {
  const textNames = new Set(
    textIsSealed ? fields.filter((field) => field.fieldType === FormFieldType.STRING).map((field) => field.fieldName) : [],
  );
  const entries = Object.entries(values);
  const texts = entries.filter(([name]) => textNames.has(name));
  return {
    dynamicFields: Object.fromEntries(entries.filter(([name]) => !textNames.has(name))),
    ...(texts.length > 0 && {
      textFields: JSON.stringify(Object.fromEntries(texts.map(([name, value]) => [name, Array.isArray(value) ? value[0] : value]))),
    }),
  };
}
