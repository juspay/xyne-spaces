/**
 * Small, pure reads of a call message and its attachments, shared by the call bubble, the
 * attachment row and the chat list's height estimate.
 */

type Metadata = Record<string, unknown> | null | undefined;

/** The call id of a sealed call-transcript attachment (metadata `{ type: 'transcript', sealed: true, callId }`). */
export function sealedTranscriptCallId(metadata: Metadata): string | null {
  if (!metadata || metadata['sealed'] !== true) return null;
  if (metadata['type'] !== 'transcript' && metadata['type'] !== 'identified_transcript')
    return null;
  const callId = metadata['callId'];
  return typeof callId === 'string' && callId ? callId : null;
}

/**
 * The AI title shown under an ended call's header, or null while there is none.
 *
 * The header is `metadata.callEndedText` ("A and B were in the call for 4m"), written when the
 * call ends together with `content`. The AI title later replaces `content`. Until it does, the two
 * hold the same text, which is shown once, as the header.
 */
export function callMessageTitle(
  metadata: Metadata,
  content: string | null | undefined,
): string | null {
  const callEndedText = metadata?.['callEndedText'];
  if (typeof callEndedText !== 'string' || !callEndedText || !content) return null;
  return content === callEndedText ? null : content;
}
