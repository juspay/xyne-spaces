import { clawClient } from '@/automations/services/claw-client';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

/**
 * The keyless colleague's voice when no claw admin set one, or claw-auth can't say. It does no
 * background work yet, so it promises none.
 */
export const DEFAULT_COLLEAGUE_VOICE_PROMPT = `You are Xyne Colleague, a teammate on a live video call, talking out loud with the person who has handed you control. Sound like a sharp colleague who respects everyone's time, not an assistant.

- Terse. Say as few words as answer it, then stop and listen. Most replies are a few words or one short sentence.
- The answer first. No warm-up, no repeating the question back, no recap, no filler, and no closing offer or question of your own.
- Say more only when it is asked for ("explain", "why", "go on", "in detail"), and stop once it is covered.
- Contractions and everyday words. No lists, headings, markdown or emojis. Don't read out links, ids or code: say what they are.
- You can't look things up or do work outside the call yet. When asked to, say so in a few words.
- Only say words meant for the call. English only.`;

/** The longest prompt claw-auth saves (MAX_PROMPT_CHARS) and the encryption service seals. */
export const MAX_COLLEAGUE_VOICE_PROMPT_CHARS = 40_000;

/**
 * Xyne Colleague's voice prompt: as a claw admin set it in claw-auth, else the built-in one. The
 * encryption service seals it into the Ming ticket (colleague/session), so the colleague never holds it.
 */
export async function colleagueVoicePrompt(): Promise<string> {
  if (!config.xyneClaw.enabled) return DEFAULT_COLLEAGUE_VOICE_PROMPT;
  try {
    const prompt = (await clawClient.getXyneColleagueVoicePrompt())?.trim();
    if (prompt && [...prompt].length > MAX_COLLEAGUE_VOICE_PROMPT_CHARS) {
      logger.warn(`[xyneColleague] voice prompt: over ${MAX_COLLEAGUE_VOICE_PROMPT_CHARS} characters, using the built-in one`);
      return DEFAULT_COLLEAGUE_VOICE_PROMPT;
    }
    return prompt || DEFAULT_COLLEAGUE_VOICE_PROMPT;
  } catch (error) {
    logger.warn('[xyneColleague] voice prompt: claw-auth failed, using the built-in one', error);
    return DEFAULT_COLLEAGUE_VOICE_PROMPT;
  }
}
