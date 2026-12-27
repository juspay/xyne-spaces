import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Text to speech (/tts): dashboard login, rate limited (ttsLimiter). ─────────────────
// Reading text aloud: ElevenLabs when configured, else none (the browser then uses its own voice).
// The audio comes back base64-encoded in JSON. Refusals are `{ success: false, error }`.

const speech = z.object({ audioBase64: z.string(), mimeType: z.string() });

/** `/tts`: the voices and speech synthesis. Key order is the mount order. */
export const tts = route('/tts', {
  /** The ElevenLabs voices to choose from; none (and an empty default) when ElevenLabs is not configured. */
  voices: {
    method: 'GET',
    path: '/voices',
    response: z.object({
      success: z.literal(true),
      data: z.object({
        voices: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
        defaultVoiceId: z.string(),
      }),
    }),
  },
  /**
   * Synthesizes `text` (at most 2000 characters) with the optional `voice`. The handler checks
   * the fields itself (its own 400s); 502 when no server voice is configured or synthesis fails.
   */
  synthesize: {
    method: 'POST',
    path: '',
    body: z.object({ text: z.unknown().optional(), voice: z.unknown().optional() }),
    response: z.object({ success: z.literal(true), data: speech }),
  },
});
