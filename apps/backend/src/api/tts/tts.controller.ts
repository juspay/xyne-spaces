import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { ttsLimiter } from '@/middleware/rateLimiters';
import { synthesizeSpeech } from '@/services/clawAgentService';
import { isElevenLabsTtsConfigured, synthesizeWithElevenLabs } from '@/services/elevenLabsTts';
import { getElevenLabsVoices, isElevenLabsVoiceId } from '@/services/elevenLabsVoices';
import { logger } from '@/utils/logger';

// ─── Text to speech (/tts): moved from routes/tts.ts ──────────────────────────────────────

const MAX_TEXT_LENGTH = 2000;

/** GET /tts/voices */
export const ttsVoices = controller(api.tts.voices, { rateLimit: ttsLimiter }, async () => {
  const data = isElevenLabsTtsConfigured()
    ? getElevenLabsVoices()
    : { voices: [], defaultVoiceId: '' };
  return { success: true as const, data };
});

/** POST /tts: `text` (required, at most 2000 characters), optional `voice`. */
export const ttsSynthesize = controller(api.tts.synthesize, { rateLimit: ttsLimiter }, async (input) => {
  const body = input.body as { text?: unknown; voice?: unknown };
  if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > MAX_TEXT_LENGTH) {
    throw new ContractError(400, {
      success: false,
      error: `text must be a non-empty string of at most ${MAX_TEXT_LENGTH} characters`,
    });
  }
  if (body.voice !== undefined && (typeof body.voice !== 'string' || !body.voice.trim())) {
    throw new ContractError(400, { success: false, error: 'voice must be a non-empty string' });
  }
  const voice = typeof body.voice === 'string' ? body.voice.trim() : undefined;
  const elevenLabsVoice = voice && isElevenLabsVoiceId(voice) ? voice : undefined;
  if (isElevenLabsTtsConfigured()) {
    try {
      const data = await synthesizeWithElevenLabs(body.text, elevenLabsVoice);
      return { success: true as const, data };
    } catch (error) {
      // Never log the text.
      logger.warn(
        `[TTS] ElevenLabs synthesis failed, falling back to Azure: ${error instanceof Error ? error.message : 'unknown error'}`
      );
    }
  }
  try {
    const data = await synthesizeSpeech({
      text: body.text,
      ...(voice && !elevenLabsVoice ? { voice } : {}),
    });
    return { success: true as const, data };
  } catch {
    throw new ContractError(502, { success: false, error: 'TTS synthesis failed' });
  }
});
