import { UnreadableString } from '@xyne/spec';

/** A sealed column as the indexing templates take it: as it was read, or empty when the row has none. */
export function sealedValue(value: UnreadableString | string | null | undefined): UnreadableString {
  if (value instanceof UnreadableString) {
    return value;
  }
  return UnreadableString.make(value ?? '');
}
