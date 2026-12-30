import { FormFieldType } from './types.js';

export type TypedDynamicFieldFilter = {
  fieldType: string;
  values?: ReadonlyArray<string | number | boolean>;
  dateRange?: { start?: number; end?: number };
};

// ILIKE with no wildcards is a case-insensitive equals, so `%`, `_` and `\` are escaped.
const escapeLike = (text: string): string => text.replace(/[\\%_]/g, char => `\\${char}`);

/**
 * A text filter value may be a fingerprint instead of the text: `fp` followed by the 64 hex
 * characters of the value's textHash. A filter on a hidden (DLP-tokenized) value is stored and
 * sent in this form, so the value itself is never kept in a saved view or a URL.
 */
const FINGERPRINT_FILTER_VALUE = /^fp([0-9a-f]{64})$/;
export const toFingerprintFilterValue = (textHash: string): string => `fp${textHash}`;
/** The textHash a fingerprint filter value names, or null when the value is ordinary text. */
export const textHashOfFingerprintFilterValue = (value: string): string | null =>
  FINGERPRINT_FILTER_VALUE.exec(value.trim())?.[1] ?? null;
export const isFingerprintFilterValue = (value: unknown): value is string =>
  typeof value === 'string' && textHashOfFingerprintFilterValue(value) !== null;

const uniqueStrings = (values: ReadonlyArray<string | number | boolean>): string[] =>
  [...new Set(values.map(value => String(value).trim()).filter(Boolean))];

/**
 * Narrows a form_entity_values subquery (already scoped to one field) to the values a typed
 * filter selects, using the typed columns. STRING matches on textHash, which needs the
 * backend's key: callers without it (the browser) pass `hashText = null` and match textValue
 * case-insensitively instead, the same rule the hash follows. A fingerprint value (`fp…`) is
 * matched on textHash in both cases.
 */
export const applyTypedDynamicFieldFilter = (
  fev: any,
  filter: TypedDynamicFieldFilter,
  hashText: ((text: string) => string) | null,
): any => {
  const values = filter.values ?? [];
  switch (filter.fieldType) {
    case FormFieldType.STRING: {
      const texts = uniqueStrings(values);
      if (texts.length === 0) return fev;
      const hashOf = (text: string): string | null => textHashOfFingerprintFilterValue(text) ?? (hashText ? hashText(text) : null);
      if (hashText) return fev.where('textHash', 'IN', [...new Set(texts.flatMap(text => hashOf(text) ?? []))]);
      // No key here: a fingerprint is matched on textHash, typed text on the text itself.
      return fev.where(({ or, cmp }: any) =>
        or(...texts.map(text => {
          const hash = textHashOfFingerprintFilterValue(text);
          return hash ? cmp('textHash', '=', hash) : cmp('textValue', 'ILIKE', escapeLike(text));
        })),
      );
    }
    case FormFieldType.NUMBER: {
      const numbers = [...new Set(values.map(Number).filter(Number.isFinite))];
      return numbers.length > 0 ? fev.where('numberValue', 'IN', numbers) : fev;
    }
    case FormFieldType.BOOLEAN: {
      const booleans = [
        ...new Set(
          values.flatMap(value => {
            const normalized = String(value).trim().toLowerCase();
            return normalized === 'true' ? [true] : normalized === 'false' ? [false] : [];
          }),
        ),
      ];
      if (booleans.length === 0) return fev;
      return fev.where(({ or, cmp }: any) => or(...booleans.map(value => cmp('boolValue', value))));
    }
    case FormFieldType.SINGLE_SELECT:
    case FormFieldType.TICKET:
    case FormFieldType.DOC: {
      const options = uniqueStrings(values);
      return options.length > 0 ? fev.where('plainValue', 'IN', options) : fev;
    }
    case FormFieldType.MULTI_SELECT:
    case FormFieldType.USER: {
      const items = uniqueStrings(values);
      return items.length > 0 ? fev.whereExists('items', (item: any) => item.where('item', 'IN', items)) : fev;
    }
    case FormFieldType.DATE: {
      let query = fev;
      if (filter.dateRange?.start !== undefined) query = query.where('dateValue', '>=', filter.dateRange.start);
      if (filter.dateRange?.end !== undefined) query = query.where('dateValue', '<=', filter.dateRange.end);
      return query;
    }
    default:
      return fev;
  }
};

/**
 * The same for a filter sent without its field type (old clients, old saved views): matches the
 * JSON in actualFieldValue, which STRING values no longer fill, so text also matches as above.
 */
export const applyUntypedDynamicFieldFilter = (
  fev: any,
  values: ReadonlyArray<string | number | boolean>,
  hashText: ((text: string) => string) | null,
): any =>
  fev.where(({ or, cmp }: any) =>
    or(
      ...values.flatMap(value => {
        if (typeof value !== 'string') return [cmp('actualFieldValue', '=', value)];
        const copy = cmp('actualFieldValue', '=', JSON.stringify(value));
        const text = value.trim();
        if (!text) return [copy];
        const fingerprint = textHashOfFingerprintFilterValue(text);
        if (fingerprint) return [cmp('textHash', '=', fingerprint)];
        return [copy, hashText ? cmp('textHash', '=', hashText(text)) : cmp('textValue', 'ILIKE', escapeLike(text))];
      }),
    ),
  );
