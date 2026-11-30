import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Voice input (/voice-input): dashboard login. ────────────────────────────────────────
// A short recording (multipart `audio`, up to 10 MB) transcribed for the chat composer.
// Refusals are `{ success: false, error }`.

/** `/voice-input`: chat voice input. */
export const voiceInput = route('/voice-input', {
  /** Transcribe the `audio` file; `language` and `hints` (a JSON string[]) are optional fields. */
  transcribe: {
    method: 'POST',
    path: '/transcribe',
    // Multipart text fields; the handler reads them only when they are strings.
    body: z.object({ language: z.unknown().optional(), hints: z.unknown().optional() }).optional(),
    response: z.object({
      success: z.literal(true),
      text: z.string(),
      // Passed through from the transcription agent, which may leave them out (or null).
      language: z.string().nullish(),
      durationS: z.number().nullish(),
    }),
  },
});
