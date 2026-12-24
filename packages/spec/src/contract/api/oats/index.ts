import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── The Xyne Oats desktop app (/oats): dictation and call transcription on the user's Mac. ────
// The app's server address is `<backend>/api/oats`. The paths below that prefix, and the field
// names, are the ones released apps already use, so they keep their own style.
// Mounted only when OATS_APP_ENABLED is on. The live transcription socket is routes/oatsAppStream.ts.

/** A value a released app may get wrong without losing the rest of its request. */
const lenient = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

/** A BCP 47 tag, e.g. `hi`, `en-IN`, `hi-Latn`. */
const languageTag = z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/);

/** The items of a list that fit `item`; the others are dropped. */
const listOf = <T extends z.ZodType>(item: T, max: number) =>
  z.array(z.unknown()).transform((given): z.output<T>[] =>
    given
      .flatMap((one) => {
        const parsed = item.safeParse(one);
        return parsed.success ? [parsed.data] : [];
      })
      .slice(0, max),
  );

const dictionaryEntry = z.object({
  term: z.string().trim().min(1).max(200),
  heardAs: lenient(listOf(z.string().trim().min(1).max(200), 50)),
  meaning: lenient(z.string().max(1000)),
});

const outputLanguages = listOf(z.union([languageTag, z.literal('source')]), 8);

/** How a recording or a live stream is to be transcribed. */
const transcriptionConfig = {
  /** A speech engine's name (`NEUROLINK_STT_ENDPOINTS`); an unknown one means the default engine. */
  provider: lenient(z.string().max(100)),
  fallback: lenient(z.object({ provider: z.string().max(100) })),
  language: lenient(languageTag),
  /** The languages the speaker is likely to use: a hint, never a limit. */
  languages: lenient(listOf(languageTag, 7)),
  /** Whose voice it is. The other side of a call teaches nothing about the user's languages. */
  channel: lenient(z.enum(['dictation', 'you', 'others'])),
  dictionary: lenient(listOf(dictionaryEntry, 500)),
  correction: lenient(
    z.object({
      enabled: lenient(z.boolean()),
      punctuate: lenient(z.boolean()),
      /** `false` keeps the speaker's own words; anything else leaves it to the server. */
      rewrite: z.unknown().optional(),
      cleanup: lenient(z.enum(['verbatim', 'clean'])),
      transliterate: lenient(z.enum(['latin', 'native'])),
      context: lenient(z.string().transform((text) => text.slice(0, 1000))),
      format: lenient(
        z.object({
          target: z.enum(['prose', 'notes', 'email', 'chat', 'code', 'terminal']),
          app: lenient(z.string().transform((text) => text.slice(0, 100))),
          smart: lenient(z.boolean()),
          commands: lenient(z.boolean()),
          content: lenient(z.enum(['auto', 'message', 'command'])),
        }),
      ),
    }),
  ),
  streaming: lenient(
    z.object({
      sampleRate: lenient(z.number().int().min(8000).max(48000)),
      endSilenceMs: lenient(z.number().min(200).max(5000)),
    }),
  ),
  /** Captions: every utterance rendered in these languages as well. */
  output: lenient(
    z.object({
      languages: outputLanguages,
      contextUtterances: lenient(z.number().int().min(0).max(10)),
      glossary: lenient(z.boolean()),
    }),
  ),
};

/** The live socket's first message (routes/oatsAppStream.ts). */
export const oatsAppStreamConfigSchema = z.object({
  ...transcriptionConfig,
  /** For the names of a call's speakers: who is on it, and `voices: false` for none. */
  names: lenient(listOf(z.string().trim().min(1).max(100), 50)),
  call: lenient(z.object({ title: lenient(z.string().max(300)) })),
  voices: lenient(z.boolean()),
});

/** What the live socket's client may say after its config: `end`, or new caption languages. */
export const oatsAppStreamControlSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('end') }),
  z.object({ type: z.literal('output'), languages: outputLanguages }),
]);

const text = z.string().optional();

const oatsAppUser = z.object({ id: z.string(), email: z.string(), name: z.string() });

const signInRequest = z.object({ requestId: z.string().min(1).max(100) });

/** `/oats`: everything the Xyne Oats app calls, and the page where its user lets it sign in. */
export const oats = route('/oats', {
  signIn: route('', {
    /**
     * OAuth 2.0 for native apps (RFC 8252, PKCE): sends the browser on to the consent page. A
     * request with a wrong client, callback or challenge gets an HTML page that says so.
     */
    authorize: {
      method: 'GET',
      path: '/api/auth/app/authorize',
      query: z.object({
        client_id: z.unknown().optional(),
        redirect_uri: z.unknown().optional(),
        response_type: z.unknown().optional(),
        code_challenge: z.unknown().optional(),
        code_challenge_method: z.unknown().optional(),
        state: z.unknown().optional(),
        device_name: z.unknown().optional(),
      }),
      redirect: true,
      html: true,
      response: z.never(),
    },
    /** Form-encoded: a code or a refresh token for a new pair of tokens. Refusals are RFC 6749's. */
    token: {
      method: 'POST',
      path: '/api/auth/app/token',
      body: z.object({
        grant_type: z.string(),
        client_id: z.string(),
        code: text,
        code_verifier: text,
        redirect_uri: text,
        refresh_token: text,
      }),
      response: z.object({
        access_token: z.string(),
        token_type: z.literal('Bearer'),
        /** Seconds the access token lasts. */
        expires_in: z.number(),
        refresh_token: z.string(),
        user: oatsAppUser,
      }),
    },
    /** A sign-in waiting for its user's decision, for the consent page (login). */
    request: {
      method: 'GET',
      path: '/sign-in/:requestId',
      params: signInRequest,
      response: z.object({
        app: z.string(),
        deviceName: z.string().nullable(),
        ip: z.string().nullable(),
        /** Milliseconds since the epoch. */
        createdAt: z.number(),
        /** Seconds an approved sign-in lasts. */
        sessionExpiresIn: z.number(),
      }),
    },
    /** Lets the app sign in as the caller, or not. Answers where to send the browser (login). */
    decide: {
      method: 'POST',
      path: '/sign-in/:requestId',
      params: signInRequest,
      body: z.object({ approved: z.boolean() }),
      response: z.object({ redirectTo: z.string() }),
    },
  }),
  account: route('', {
    me: {
      method: 'GET',
      path: '/api/auth/app/me',
      response: z.object({
        data: z.object({
          user: oatsAppUser,
          grant: z.object({ deviceName: z.string().nullable() }),
        }),
      }),
    },
    /** Signs this copy of the app out. */
    revoke: {
      method: 'POST',
      path: '/api/auth/app/revoke',
      response: z.object({ data: z.object({ revoked: z.literal(true) }) }),
    },
    /** The languages heard in the user's own voice, most spoken first. */
    languages: {
      method: 'GET',
      path: '/api/dashboard/languages',
      response: z.object({
        data: z.object({
          learned: z.array(z.string()),
          stats: z.array(z.object({ language: z.string(), seconds: z.number() })),
        }),
      }),
    },
  }),
  release: route('', {
    /** The app's newest release, for its updater. */
    latest: {
      method: 'GET',
      path: '/api/dashboard/downloads/xyne-oats',
      response: z.object({
        data: z.union([
          z.object({ available: z.literal(false), reason: z.string() }),
          z.object({
            available: z.literal(true),
            version: z.string(),
            build: text,
            size: z.number(),
            sha256: z.string(),
            minimumSystemVersion: text,
            notes: z.array(z.string()).optional(),
            builtAt: text,
            /** Relative to the app's server address. */
            downloadUrl: z.string(),
          }),
        ]),
      }),
    },
    file: {
      method: 'GET',
      path: '/api/dashboard/downloads/xyne-oats/file',
      file: true,
      response: z.never(),
    },
  }),
  speech: route('', {
    /** A recording as a base64 `data:` URL. */
    transcribe: {
      method: 'POST',
      path: '/api/agent/transcribe',
      body: z.object({ ...transcriptionConfig, audio: z.string().min(1) }),
      response: z.object({
        data: z.object({
          text: z.string(),
          /** What the engine heard, before any correction. */
          raw: z.string(),
          language: text,
          engine: z.object({
            provider: z.string(),
            model: text,
            fallbackUsed: z.boolean().optional(),
          }),
          timings: z.object({ totalMs: z.number() }),
          steps: z.array(z.string()),
        }),
      }),
    },
    /**
     * A recording as multipart `file`, in the shape of OpenAI's transcription API. `diarize=1`
     * tells the speakers apart; `cleanup=meeting` corrects every line, with the names of the people on the call.
     */
    transcribeFile: {
      method: 'POST',
      path: '/v1/audio/transcriptions',
      body: z.object({
        model: text,
        fallback: text,
        language: text,
        channel: text,
        /** `0` turns correction off; the dictionary still applies. */
        correct: text,
        rewrite: text,
        diarize: text,
        chunking: text,
        context: text,
        /** JSON: `[{ term, heardAs, meaning }]`. */
        dictionary: text,
        cleanup: text,
        format_target: text,
        format_app: text,
        format_content: text,
        user_name: text,
        /** JSON: the names of the people on the call. */
        names: text,
        call_title: text,
        /** `0`: do not name the speakers by their voices. */
        voices: text,
      }),
      response: z.object({
        task: z.literal('transcribe'),
        text: z.string(),
        language: text,
        duration: z.number().optional(),
        segments: z.array(
          z.object({
            id: z.number(),
            start: z.number(),
            end: z.number(),
            text: z.string(),
            speaker: text,
            /** Whose voice it is, when that is certain. */
            speaker_name: text,
          }),
        ),
        /** Who each speaker is, where voices are recognised. The app asks its user about an `ask`. */
        speakers: z
          .array(
            z.object({
              speaker: z.string(),
              decision: z.enum(['sure', 'ask', 'unknown']),
              name: text,
              voice: text,
            }),
          )
          .optional(),
        engine: z.object({ provider: z.string() }),
        steps: z.array(z.string()),
      }),
    },
    /** The user's answer about a voice: theirs to name, and remembered for them alone. */
    confirmVoice: {
      method: 'POST',
      path: '/v1/voices/confirm',
      body: z.object({
        voice: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
        answer: z.enum(['yes', 'no', 'renamed']),
        name: z.string().trim().min(1).max(80).optional(),
      }),
      response: z.object({ ok: z.boolean() }),
    },
    /** Meeting notes: the app's own prompt, answered by the server's model. */
    notes: {
      method: 'POST',
      path: '/api/agent/execute',
      body: z.object({
        input: z.object({ text: z.string().min(1).max(400_000) }),
        systemPrompt: z.string().max(40_000).optional(),
        temperature: z.number().min(0).max(2).optional(),
        maxTokens: z.number().int().min(1).max(8000).optional(),
      }),
      response: z.object({ data: z.object({ content: z.string() }) }),
    },
  }),
  telemetry: route('', {
    /**
     * What one or two engines made of the same speech. The server logs how far they are apart, and
     * keeps no text. 404 where it does not.
     */
    quality: {
      method: 'POST',
      path: '/v1/evals/stt',
      body: z.object({
        call_id: z.string().min(1).max(500),
        models: z.object({ primary: z.string().max(200), shadow: z.string().max(200) }),
        segments: z
          .array(z.object({ source: z.enum(['primary', 'shadow']), text: z.string().max(20_000), end_time: z.number().min(0) }))
          .max(5000),
      }),
      response: z.object({ accepted: z.number() }),
    },
    /** How the app itself behaves: timings and outcomes, never what was said or typed. */
    events: {
      method: 'POST',
      path: '/v1/evals/stt/events',
      body: z.object({
        client: z.object({
          name: lenient(z.string().max(100)),
          version: lenient(z.string().max(100)),
          os: lenient(z.string().max(200)),
          install_id: lenient(z.string().max(200)),
        }),
        events: z
          .array(
            z.object({
              id: z.string().max(200),
              type: z.string().max(100),
              ts: z.number(),
              call_id: lenient(z.string().max(500)),
              data: lenient(z.record(z.string(), z.unknown())),
            }),
          )
          .max(200),
      }),
      response: z.object({ accepted: z.number(), duplicates: z.number() }),
    },
    /** The app's diagnostic log as OTLP/HTTP JSON, passed on to the collector. 404 without one. */
    logs: {
      method: 'POST',
      path: '/opentelemetry/v1/logs',
      body: z.object({
        resourceLogs: z
          .array(
            z.looseObject({
              resource: z.looseObject({ attributes: z.array(z.unknown()).optional() }).optional(),
              scopeLogs: z
                .array(z.looseObject({ logRecords: z.array(z.looseObject({ attributes: z.array(z.unknown()).optional() })).optional() }))
                .optional(),
            }),
          )
          .max(50),
      }),
      response: z.object({}),
    },
  }),
});
