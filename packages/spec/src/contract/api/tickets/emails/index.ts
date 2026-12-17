import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';

// ── A ticket's telephony calls (/tickets/:ticketId/emails/...) ──
// An Ozonetel call is an Email row (JSON body: caller, recording URL, transcription). emails.body is
// sealed: the backend reads the call through the body's `callState` fact; the summary stays sealed.

/** `/tickets/:ticketId/emails/...`. Key order is the mount order. */
export const emails = route('', {
  /** Queue the transcription of a call's recording (202); the transcript arrives as an attachment. */
  transcribe: {
    method: 'POST',
    path: '/:ticketId/emails/:emailId/transcribe',
    params: z.object({ ticketId: z.string().min(1), emailId: z.string().min(1) }),
    response: z.object({ status: z.literal('queued') }),
  },
  /** The AI summary of a transcribed call (made now, or the one it already has). */
  summarize: {
    method: 'POST',
    path: '/:ticketId/emails/:emailId/summarize',
    params: z.object({ ticketId: z.string().min(1), emailId: z.string().min(1) }),
    response: z.object({ summary: unreadableString() }),
  },
});
