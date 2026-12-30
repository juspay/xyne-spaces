import type { IncomingSharePayload } from './nativeShareTarget';

export const isLocalFileUri = (value: string): boolean => value.trim().startsWith('file://');

export const fileNameFromUri = (uri: string): string => {
  const trimmed = uri.trim();
  const withoutQuery = trimmed.split('?')[0] ?? trimmed;
  const segment = withoutQuery.split('/').pop() ?? 'shared-file';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** Drop local file paths the share sheet sometimes copies into the text field. */
export const sanitizeShareText = (text: string | null | undefined): string => {
  if (!text) return '';
  return text
    .split('\n')
    .filter(line => !isLocalFileUri(line))
    .join('\n')
    .trim();
};

/**
 * Shared text never becomes files: a path in it can point anywhere, our own private files
 * included. Files come only from the share extension, which copies them after checking where they
 * are from (iOS ShareViewController storeSharedFile, Android's share module); a path in the text
 * is dropped.
 */
export const normalizeIncomingSharePayload = (
  payload: IncomingSharePayload,
): IncomingSharePayload => ({ ...payload, text: sanitizeShareText(payload.text) });
