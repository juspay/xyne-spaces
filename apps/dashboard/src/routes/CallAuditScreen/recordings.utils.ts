import type { ListedRecording, UploadLimits } from '@/services/clients/callAuditApi';

const megabytes = (bytes: number): number => Math.floor(bytes / 1024 / 1024);

const extensionOf = (fileName: string): string => {
  const dot = fileName.lastIndexOf('.');
  return dot === -1 ? '' : fileName.slice(dot + 1).toLowerCase();
};

export const tooLarge = ({ maxBytes }: UploadLimits): string =>
  `Larger than ${megabytes(maxBytes)} MB`;

/** Why a file can't be uploaded, or null when it can. The server checks the same again. */
export function uploadProblem(
  file: { name: string; size: number },
  limits: UploadLimits,
): string | null {
  if (!limits.extensions.includes(extensionOf(file.name))) {
    return 'Not a recording that can be audited';
  }
  if (file.size === 0) return 'This file is empty';
  return file.size > limits.maxBytes ? tooLarge(limits) : null;
}

/** What can be uploaded, in words: "mp3, wav or mp4 files, up to 40 MB each". */
export function acceptsText({ extensions, maxBytes }: UploadLimits): string {
  const last = extensions[extensions.length - 1] ?? '';
  const kinds = extensions.length > 1 ? `${extensions.slice(0, -1).join(', ')} or ${last}` : last;
  return `${kinds} files, up to ${megabytes(maxBytes)} MB each`;
}

/** The same for a file input's `accept`. */
export const acceptedTypes = ({ extensions }: UploadLimits): string =>
  extensions.map(extension => `.${extension}`).join(',');

/**
 * Whether a recording goes into the next audit. One that no audit took yet does to begin with: it was
 * uploaded to be audited. `flippedIds` are those the user ticked or unticked since.
 */
export const isPicked = (
  { id, auditCount }: Pick<ListedRecording, 'id' | 'auditCount'>,
  flippedIds: ReadonlySet<string>,
): boolean => (auditCount === 0) !== flippedIds.has(id);

export function auditedText(auditCount: number): string {
  if (auditCount === 0) return 'Not audited yet';
  return auditCount === 1 ? 'Audited once' : `Audited ${auditCount} times`;
}

/** How far an upload is, in words. Once all of it is sent, the server still has to keep it. */
export const sentText = (sent: number): string =>
  sent >= 1 ? 'Saving' : `${Math.floor(sent * 100)}%`;
