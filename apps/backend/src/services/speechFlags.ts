import { config, superpositionDefault } from '@/config/env';
import { superpositionClient } from '@/services/superpositionClient';
import { logger } from '@/utils/logger';
import { engineNamed, speechCapabilities } from './neurolinkSpeech';
import { isVoiceServiceConfigured } from './oatsApp/voiceNames';

// Every switch and model of speech in this process: the Xyne Oats app's API and Oats recordings.
//
// Each is a Superposition key, so it can be changed for one user, one workspace or everyone while
// the server runs. Without a value there, SUPERPOSITION_DEFAULTS applies, then the environment (or
// the default below). What a key turns on still needs its engine or model service configured in the
// environment. docs/setup/oats-app-api.md lists the keys.

export interface FlagUser {
  id: string;
  workspaceId?: string;
  email?: string;
}

/** These reads are on the way to a user's words: a slow flag service means the defaults. */
const READ_TIMEOUT_MS = 1_500;

async function read<T extends boolean | string>(key: string, codeDefault: T, user: FlagUser): Promise<T> {
  const fallback = superpositionDefault<T>(key, codeDefault);
  if (!superpositionClient.isReady()) return fallback;
  const context = {
    userId: user.id,
    ...(user.workspaceId && { workspaceId: user.workspaceId }),
    ...(user.email && { email: user.email }),
  };
  const value =
    typeof fallback === 'boolean'
      ? superpositionClient.getBooleanValue(key, fallback, context)
      : superpositionClient.getStringValue(key, fallback, context);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${READ_TIMEOUT_MS} ms`)), READ_TIMEOUT_MS);
  });
  try {
    return (await Promise.race([value, timeout])) as T;
  } catch (error) {
    logger.error(`[SpeechFlags] ${key} could not be read, using its default`, { error: error instanceof Error ? error.message : String(error) });
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

/** A name from a flag; an empty one means the environment's. */
const readName = async (key: string, fromEnv: string, user: FlagUser): Promise<string> => (await read(key, fromEnv, user)).trim() || fromEnv;

async function readEngine(key: string, fromEnv: string, user: FlagUser): Promise<string> {
  const name = await readName(key, fromEnv, user);
  const engine = engineNamed(name);
  if (name && !engine) logger.warn(`[SpeechFlags] ${key} names an engine that NEUROLINK_STT_ENDPOINTS does not have`, { name });
  return engine ?? fromEnv;
}

export interface SpeechSettings {
  /** The engine to use when a client names none. */
  engine: string;
  /** The engine that tells speakers apart; empty: nothing does. */
  diarizeEngine: string;
  /** The LiteLLM model that corrects, formats and translates; empty: nothing is rewritten. */
  rewriteModel: string;
  /** Ask a decision model whether a dictionary term was meant. */
  decide: boolean;
  /** The engine to ask when the first one fails or hears nothing, unless a client names one; empty: none. */
  fallbackEngine: string;
  /** The engine for dictations, whatever the client names; empty: the client's choice. */
  dictationEngine: string;
  /** Hear a dictation's finished sentences again as a whole. */
  sentencePass: boolean;
  /** Refuse a correction that changes a number or a "not". */
  strictMeaning: boolean;
  /** Let the engine choose only between a user's own languages, once they are known. */
  onlyKnownLanguages: boolean;
}

export async function speechSettings(user: FlagUser): Promise<SpeechSettings> {
  const env = config.neurolinkSpeech;
  const [
    engine,
    diarize,
    diarizeEngine,
    rewrite,
    rewriteModel,
    decide,
    fallbackEngine,
    dictationEngine,
    sentencePass,
    strictMeaning,
    onlyKnownLanguages,
  ] = await Promise.all([
    readEngine('speech_engine', env.provider, user),
    read('speech_diarize_enabled', true, user),
    readEngine('speech_diarize_engine', env.diarizeProvider, user),
    read('speech_rewrite_enabled', true, user),
    readName('speech_rewrite_model', env.rewriteModel, user),
    read('speech_decide_enabled', true, user),
    readEngine('speech_fallback_engine', env.fallbackProvider, user),
    readEngine('speech_dictation_engine', env.dictationProvider, user),
    read('speech_sentence_pass_enabled', false, user),
    read('speech_strict_meaning_enabled', true, user),
    read('speech_known_languages_only', false, user),
  ]);
  return {
    engine,
    diarizeEngine: diarize ? diarizeEngine : '',
    rewriteModel: rewrite && speechCapabilities.text ? rewriteModel : '',
    decide: decide && speechCapabilities.decide,
    fallbackEngine,
    dictationEngine,
    sentencePass,
    strictMeaning,
    onlyKnownLanguages,
  };
}

/** Whether a user may use the Xyne Oats app here. Off until the flag says otherwise. */
export const isOatsAppEnabled = (user: FlagUser): Promise<boolean> => read('oats_app_enabled', false, user);

/** The model that writes a user's meeting notes; empty: none does. */
export async function oatsAppNotesModel(user: FlagUser): Promise<string> {
  const [enabled, model] = await Promise.all([read('oats_notes_enabled', true, user), readName('oats_notes_model', config.oatsApp.notesModel, user)]);
  return enabled && speechCapabilities.text ? model : '';
}

export const areOatsAppCaptionsEnabled = (user: FlagUser): Promise<boolean> => read('oats_captions_enabled', true, user);

/** Whether the languages a user speaks are counted and used as a hint. */
export const isLanguageLearningEnabled = (user: FlagUser): Promise<boolean> => read('oats_language_learning_enabled', true, user);

/** Whether a user's calls get names for their speakers. Voices are personal data: off until the flag says otherwise. */
export const areVoiceNamesEnabled = async (user: FlagUser): Promise<boolean> =>
  isVoiceServiceConfigured && (await read('oats_voice_names_enabled', false, user));

/** Whether the app's comparisons of two transcripts are taken. Only numbers about them are logged. */
export const areQualityReportsEnabled = (user: FlagUser): Promise<boolean> => read('oats_quality_reports_enabled', true, user);

type OatsEngine = typeof config.oats.sttEngine;

const isOatsEngineReady: Record<OatsEngine, () => boolean> = {
  deepgram: () => Boolean(config.deepgram.apiKey),
  neurolink: () => Boolean(config.oats.neurolink.token),
  'neurolink-sdk': () => Boolean(config.neurolinkSpeech.provider),
};
const isOatsEngine = (name: string): name is OatsEngine => Object.keys(isOatsEngineReady).includes(name);

/** What transcribes a user's Oats recording, or null when that is not configured. */
export async function oatsEngine(user: FlagUser): Promise<OatsEngine | null> {
  const fromEnv = config.oats.sttEngine;
  const name = await readName('oats_stt_engine', fromEnv, user);
  if (isOatsEngine(name) && isOatsEngineReady[name]()) return name;
  if (name !== fromEnv) logger.warn('[SpeechFlags] oats_stt_engine names an engine that is not configured here', { name });
  return isOatsEngineReady[fromEnv]() ? fromEnv : null;
}
