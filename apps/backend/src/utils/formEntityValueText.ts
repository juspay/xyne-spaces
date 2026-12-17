import type { Prisma } from '@prisma/client';
import { UnreadableString } from '@xyne/spec';
import { normalizeVespaFieldValue } from '@/zero/vespa-injection/core/form-fields';

/** A custom field's value as an answer carries it: always text, sealed. Lists are joined. */
export const sealedFieldText = (value: unknown): UnreadableString | null => {
  if (value instanceof UnreadableString) return value;
  if (value === null || value === undefined) return null;
  return UnreadableString.make(Array.isArray(value) ? value.join(', ') : String(value));
};

/** A custom field's value as an app event carries it. Sealed text stays sealed: the webhook egress opens it. */
export const toEventFieldValue = (value: unknown): string | UnreadableString | null =>
  value instanceof UnreadableString ? value : normalizeVespaFieldValue(value as Prisma.JsonValue);
