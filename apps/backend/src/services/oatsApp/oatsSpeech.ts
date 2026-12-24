import type { STTDictionaryEntry, TranscribeOptions, TranscribeResult } from '@juspay/neurolink';
import { type api, oatsAppStreamConfigSchema } from '@xyne/spec';
import type { z } from 'zod';
import { engineNamed } from '@/services/neurolinkSpeech';
import { isLanguageLearningEnabled, type FlagUser, type SpeechSettings } from '@/services/speechFlags';
import { expectedLanguages } from './oatsLanguages';

// What the Xyne Oats app asks for, as options of the NeuroLink SDK. The app and this server are
// released apart, so what an app asks for and this deployment cannot do is left out, never refused.

export type OatsAppSpeechConfig = z.output<typeof oatsAppStreamConfigSchema>;

type SpeechOptions = Omit<TranscribeOptions, 'audio'>;

/** Whether it is a dictation. The channel says; a request that names none is one by its shape. */
export const isDictation = ({ channel, correction }: OatsAppSpeechConfig): boolean =>
  channel === undefined ? correction?.format !== undefined || /^\s*dictation\b/i.test(correction?.context ?? '') : channel === 'dictation';

/** Whether the voice is the app's user: only that teaches their languages. */
export const isOwnVoice = (asked: OatsAppSpeechConfig): boolean => asked.channel === 'you' || isDictation(asked);

// `strictMeaning`, `profile`, `replacesRewrite`, `languageCandidates` and the streaming options below
// are the SDK's next release's. They are passed on already: 13.35.0 ignores what it does not know.

/** A dictation is corrected and formatted in one call. */
const IN_ONE_CALL = { replacesRewrite: true };

const MAX_DICTIONARY = 500;

/** The dictionary with the people on a call in it, so that their names are spelled right. */
export function withNames(dictionary: OatsAppSpeechConfig['dictionary'] = [], names: readonly (string | undefined)[]): STTDictionaryEntry[] {
  const entries = dictionary as STTDictionaryEntry[];
  const terms = new Set(entries.map(({ term }) => term.toLowerCase()));
  const people = names
    .filter((name) => name !== undefined)
    .map((name) => name.trim().slice(0, 100))
    .filter((name) => name && !terms.has(name.toLowerCase()));
  return [...entries, ...[...new Set(people)].map((term) => ({ term, meaning: 'Someone on this call' }))].slice(0, MAX_DICTIONARY);
}

/** A form's flags are words. */
export const isOn = (value: string | undefined): boolean => /^(1|true|yes|on)$/i.test(value?.trim() ?? '');
export const isOff = (value: string | undefined): boolean => /^(0|false|no|off)$/i.test(value?.trim() ?? '');

function jsonOf(value: string | undefined): unknown {
  try {
    return value ? JSON.parse(value) : undefined;
  } catch {
    return undefined;
  }
}

type RecordingForm = z.output<typeof api.oats.speech.transcribeFile.body>;

/** The names of the people on a call. */
export function namesOf({ names }: RecordingForm): string[] {
  const given = jsonOf(names);
  return Array.isArray(given) ? given.filter((name): name is string => typeof name === 'string') : [];
}

export const isMeeting = ({ cleanup }: RecordingForm): boolean => cleanup === 'meeting';

/** A recording's form is the live socket's config in other words, so it is read by the same rules. */
export function askedOfForm(form: RecordingForm): OatsAppSpeechConfig {
  const asked = oatsAppStreamConfigSchema.parse({
    provider: form.model,
    fallback: form.fallback ? { provider: form.fallback } : undefined,
    language: form.language,
    channel: form.channel,
    dictionary: jsonOf(form.dictionary),
    correction: {
      enabled: !isOff(form.correct),
      // The app sends `rewrite=0` with a meeting too: `cleanup` is what asks for one there.
      rewrite: !isMeeting(form) && isOff(form.rewrite) ? false : 'auto',
      context: form.context,
      ...(form.format_target && { format: { target: form.format_target, app: form.format_app, content: form.format_content } }),
    },
  });
  if (!isMeeting(form)) return asked;
  return { ...asked, dictionary: withNames(asked.dictionary, [form.user_name, ...namesOf(form)]) };
}

interface SpeechNeeds {
  /** Correct every line, also one that looks right: for a call, where names are misheard. */
  alwaysRewrite?: boolean;
}

function correctionOf(
  asked: OatsAppSpeechConfig,
  { decide, rewriteModel, strictMeaning }: SpeechSettings,
  { alwaysRewrite }: SpeechNeeds,
): SpeechOptions['correction'] {
  const { correction } = asked;
  const guard = decide ? 'decide' : 'none';
  const checks = { strictMeaning, ...(isDictation(asked) && { profile: 'dictation' }) };
  if (!correction || correction.enabled === false) return { enabled: false, guard };
  const textModel = { provider: 'litellm', model: rewriteModel };
  const { punctuate, rewrite, cleanup, transliterate, context, format } = correction;
  return {
    enabled: true,
    guard,
    ...checks,
    rewrite: rewrite !== false && rewriteModel ? { ...textModel, mode: alwaysRewrite ? 'always' : 'auto' } : false,
    ...(punctuate !== undefined && { punctuate }),
    ...(cleanup && { cleanup }),
    ...(transliterate && { transliterate }),
    ...(context && { context }),
    ...(format && { format: rewriteModel ? { ...format, ...textModel, ...(isDictation(asked) && IN_ONE_CALL) } : { ...format, smart: false } }),
  };
}

export async function speechOptions(
  user: FlagUser,
  settings: SpeechSettings,
  asked: OatsAppSpeechConfig,
  needs: SpeechNeeds = {},
): Promise<SpeechOptions> {
  const provider = (isDictation(asked) && settings.dictationEngine) || (engineNamed(asked.provider) ?? settings.engine);
  const fallback = engineNamed(asked.fallback?.provider) ?? settings.fallbackEngine;
  const languagePreferences = asked.language
    ? undefined
    : await expectedLanguages(user.id, { named: asked.languages, learn: await isLanguageLearningEnabled(user) });
  return {
    provider,
    ...(fallback && fallback !== provider && { fallback: { provider: fallback, when: ['empty', 'error'] } }),
    ...(asked.language && { language: asked.language }),
    ...(languagePreferences && { languagePreferences }),
    ...(languagePreferences && settings.onlyKnownLanguages && isOwnVoice(asked) && { languageCandidates: Object.keys(languagePreferences) }),
    ...(asked.dictionary?.length && { dictionary: asked.dictionary as STTDictionaryEntry[] }),
    correction: correctionOf(asked, settings, needs),
    routing: { probe: false },
  };
}

/**
 * How a live stream is heard, beside its engine. A dictation's sentences are heard again as a
 * whole; in a call, lines heard in another language than the speaker turns out to use are.
 */
export const streamingOptions = (asked: OatsAppSpeechConfig, { sentencePass, rewriteModel }: SpeechSettings) => ({
  languageHistory: true,
  ...(isDictation(asked)
    ? sentencePass && rewriteModel && asked.correction?.format && { sentencePass: { enabled: true } }
    : { reviseLanguages: true, rereadShort: true }),
});

/** Seconds of audio an answer covers. */
export const secondsOf = ({ duration, segments }: TranscribeResult): number =>
  duration ?? Math.max(0, ...(segments ?? []).map((segment) => segment.end ?? segment.endTime ?? 0));
