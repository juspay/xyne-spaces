import { z } from 'zod';

/**
 * Files counterpart of `unreadableString()`: a multipart file field the client sends encrypted,
 * `files: unreadableFile()`. The route's manifest rule leaves the field out of its
 * `plaintextFields`, so the client sends each of its files as a transit container; the encryption
 * service re-encrypts it under the workspace storage key as it is stored, and the backend never
 * reads its bytes. A file arriving as plaintext is refused, as is a container on any other field.
 *
 * Files are not part of the parsed body (the upload step takes them), so the field is never there:
 * the schema only accepts it absent.
 */
const unreadableFileSchemas = new WeakSet<object>();

export function unreadableFile() {
  // Optional: zod 4 treats a required key as missing when it is absent, even for z.undefined().
  const marked = z.undefined().optional();
  unreadableFileSchemas.add(marked);
  return marked;
}

/** Whether a field schema is `unreadableFile()`, looking through `.optional()` and `.nullable()`. */
export function isUnreadableFileSchema(schema: unknown): boolean {
  let current = schema;
  while (current && typeof current === 'object') {
    if (unreadableFileSchemas.has(current)) return true;
    current = (current as { def?: { innerType?: unknown } }).def?.innerType;
  }
  return false;
}
