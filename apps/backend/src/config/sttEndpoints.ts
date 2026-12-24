import { z } from 'zod';

/** A speech engine that speaks OpenAI's transcription API, as NEUROLINK_STT_ENDPOINTS describes it. */
const endpointSchema = z.strictObject({
  baseURL: z.url({ protocol: /^https?$/ }),
  apiKey: z.string().optional(),
  model: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  /** The engine's name for a language it was told of before, e.g. `{lang}`. */
  priorLanguageForm: z.string().optional(),
  /** A model that names the language of a clip. */
  lidModel: z.string().optional(),
  /** The engine takes a list of words to expect. */
  vocabularyPrompt: z.boolean().optional(),
  /** The engine takes the languages the speaker is likely to use. */
  languagePreferences: z.boolean().optional(),
  maxConcurrent: z.number().int().positive().optional(),
  /** With `maxConcurrent`: a request's time starts when it is sent, not when it begins to wait. */
  timeoutExcludesQueue: z.boolean().optional(),
  /** Answer pure silence with no text, for an engine that never answers it. */
  skipDigitalSilence: z.boolean().optional(),
});
const endpointsSchema = z.record(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/), endpointSchema);

export type SttEndpoints = z.output<typeof endpointsSchema>;

/** The engines by name. Throws with what is wrong, never with a value: they hold API keys. */
export function parseSttEndpoints(raw: string): SttEndpoints {
  if (!raw.trim()) return {};
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('NEUROLINK_STT_ENDPOINTS is not valid JSON');
  }
  const parsed = endpointsSchema.safeParse(json);
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(top level)'}: ${issue.code}`);
    throw new Error(`NEUROLINK_STT_ENDPOINTS is not valid (${where.join('; ')})`);
  }
  return parsed.data;
}

export interface EngineNames {
  provider: string;
  diarizeProvider: string;
  /** Asked when the first engine fails or hears nothing. */
  fallbackProvider: string;
  /** What dictations go to, whatever the app names. */
  dictationProvider: string;
}

export interface SpeechSettings extends EngineNames {
  endpoints: string;
  /** The settings that need a speech engine in this process, by name. */
  neededBy: string[];
}

/** The engines and which of them to use. Throws when a name has no engine, or one is needed and none is named. */
export function speechEngines({ endpoints: raw, neededBy, ...names }: SpeechSettings): EngineNames & { endpoints: SttEndpoints } {
  const endpoints = parseSttEndpoints(raw);
  for (const [name, engine] of [
    ['NEUROLINK_STT_PROVIDER', names.provider],
    ['NEUROLINK_STT_DIARIZE_PROVIDER', names.diarizeProvider],
    ['NEUROLINK_STT_FALLBACK_PROVIDER', names.fallbackProvider],
    ['NEUROLINK_STT_DICTATION_PROVIDER', names.dictationProvider],
  ]) {
    if (engine && !Object.keys(endpoints).includes(engine)) throw new Error(`${name} names "${engine}", which NEUROLINK_STT_ENDPOINTS does not have`);
  }
  if (neededBy.length > 0 && !names.provider) throw new Error(`${neededBy.join(' and ')} needs NEUROLINK_STT_ENDPOINTS and NEUROLINK_STT_PROVIDER`);
  return { endpoints, ...names };
}
