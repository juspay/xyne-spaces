import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── A ticket's telephony calls (/tickets/:ticketId/emails/...) ──
// An Ozonetel call is an Email row (JSON body: caller, recording URL, transcription); emails.body
// is not stored encrypted. The summarize route is not moved.

/** `/tickets/:ticketId/emails/...`. Key order is the mount order. */
export const emails = route('', {
  /** Queue the transcription of a call's recording (202); the transcript arrives as an attachment. */
  transcribe: {
    method: 'POST',
    path: '/:ticketId/emails/:emailId/transcribe',
    params: z.object({ ticketId: z.string().min(1), emailId: z.string().min(1) }),
    response: z.object({ status: z.literal('queued') }),
  },
});
