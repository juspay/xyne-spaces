/**
 * An attachment's display name made safe to store and show: the extension keeps letters, digits,
 * `.`, `_` and `-`; the rest of the name also keeps spaces, with runs of `_` collapsed, no `..`,
 * no leading dots or trailing dots/spaces, at most 255 characters in all. An empty name becomes
 * `unnamed_file`'s base, an empty base `file_<now>`.
 *
 * Clients run it before sending a name to `draft.createAttachments`: the name travels encrypted,
 * so the server stores it as it arrives and cannot clean it itself.
 */
export function sanitizeAttachmentFilename(originalFilename: string | null | undefined): string {
  const rawName = originalFilename || 'unnamed_file';
  const lastDotIdx = rawName.lastIndexOf('.');

  let ext = '';
  let nameWithoutExt = rawName;

  if (lastDotIdx === 0) {
    ext = rawName;
    nameWithoutExt = '';
  } else if (lastDotIdx > 0) {
    ext = rawName.substring(lastDotIdx);
    nameWithoutExt = rawName.substring(0, lastDotIdx);
  }
  ext = ext.replace(/[^a-zA-Z0-9._-]/g, '_');

  const maxBaseLength = Math.max(1, 255 - ext.length);

  let sanitizedBase = nameWithoutExt
    .replace(/[^a-zA-Z0-9 ._-]/g, '_')
    .replace(/\.\./g, '_')
    .replace(/^\.+/, '')
    .replace(/[\s.]+$/, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .substring(0, maxBaseLength)
    .trim();

  if (!sanitizedBase) {
    sanitizedBase = `file_${Date.now()}`;
  }

  return sanitizedBase + ext;
}
