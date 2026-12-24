import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';

// The languages a Xyne Oats user speaks, learned from their own voice: seconds heard per language, kept
// in Redis. A hint for the speech engine, so losing it costs a few less certain guesses.

const KEY = 'oats:languages:';
const TTL_SECONDS = 180 * 24 * 60 * 60;

/** One clip counts from three seconds and for a minute at most. */
const CLIP_SECONDS = { min: 3, max: 60 };
/** A language is taken as the user's after two minutes, if it is a twentieth of their speech. */
const LEARNED = { seconds: 120, share: 0.05, most: 5 };

export interface LanguageStat {
  language: string;
  seconds: number;
}

export interface HeardSpeech {
  text: string;
  seconds: number;
  language?: string;
  /** False when the engine was told the language, or only guessed at it. */
  languageDetected?: boolean;
}

/** What a clip adds to its speaker's languages, if its language is certain enough. */
export function countedSpeech({ text, seconds, language, languageDetected }: HeardSpeech): LanguageStat | undefined {
  const code = language?.trim().toLowerCase() ?? '';
  if (!/^[a-z]{2,3}$/.test(code) || languageDetected === false || !text.trim() || seconds < CLIP_SECONDS.min) return undefined;
  return { language: code, seconds: Math.min(seconds, CLIP_SECONDS.max) };
}

/** The user's languages, given what was heard of them, most spoken first. */
export function learnedLanguages(stats: readonly LanguageStat[]): string[] {
  const enough = Math.max(LEARNED.seconds, LEARNED.share * stats.reduce((sum, { seconds }) => sum + seconds, 0));
  return stats
    .filter(({ seconds }) => seconds >= enough)
    .slice(0, LEARNED.most)
    .map(({ language }) => language);
}

/** What has been heard of a user, most spoken first. */
export async function languageStats(userId: string): Promise<LanguageStat[]> {
  const heard = await redisService.getClient().hgetall(`${KEY}${userId}`);
  return Object.entries(heard)
    .map(([language, seconds]) => ({ language, seconds: Math.round(Number(seconds) * 10) / 10 }))
    .filter(({ seconds }) => Number.isFinite(seconds))
    .sort((a, b) => b.seconds - a.seconds);
}

/** Counts a piece of the user's own speech. A count that cannot be written never fails its call. */
export async function rememberLanguage(userId: string, speech: HeardSpeech): Promise<void> {
  const counted = countedSpeech(speech);
  if (!counted) return;
  try {
    const key = `${KEY}${userId}`;
    await redisService.getClient().multi().hincrbyfloat(key, counted.language, counted.seconds).expire(key, TTL_SECONDS).exec();
  } catch (error) {
    logger.warn('[OatsApp] A language count was not written', { error: error instanceof Error ? error.message : String(error) });
  }
}

interface LanguageHints {
  /** The languages the app names. */
  named?: readonly string[];
  /** Without any, take the learned ones. */
  learn: boolean;
}

/** The languages to expect of a user. All weigh the same. */
export async function expectedLanguages(userId: string, { named = [], learn }: LanguageHints): Promise<Record<string, number> | undefined> {
  const languages = named.length > 0 || !learn ? named : await languageStats(userId).then(learnedLanguages, () => []);
  return languages.length > 0 ? Object.fromEntries(languages.map((language) => [language, 1])) : undefined;
}
