import type { Prisma } from '@prisma/client';

/** The host chose at end of call to discard the transcript; its files are deleted in the background. */
export function isTranscriptDiscarded(
  call: { metadata?: Prisma.JsonValue | null } | null | undefined,
): boolean {
  const metadata = call?.metadata;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  return metadata.transcriptDisposition === 'discard';
}
