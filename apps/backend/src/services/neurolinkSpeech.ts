import { context } from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import type { NeuroLink, TranscribeOptions, TranscribeResult, TranscribeStreamEvent, TranscribeStreamOptions } from '@juspay/neurolink';
import { config } from '@/config/env';

// Speech in this process: the NeuroLink SDK over the engines NEUROLINK_STT_ENDPOINTS names. The
// Xyne Oats API (api/oats, routes/oatsAppStream.ts) and Oats recordings (OATS_STT_ENGINE=neurolink-sdk)
// share the one instance.
//
// Every credential is handed over here and `strictCredentials` keeps the SDK from reading any other
// from the environment. Without it an OPENAI_API_KEY set for chat would silently make OpenAI the
// speech engine, and with nothing configured the SDK would fall back to a small local model.

/** The SDK's own limit is 25 MB, less than twenty minutes of 16 kHz PCM. */
export const MAX_RECORDING_BYTES = 60 * 1024 * 1024;

const speech = config.neurolinkSpeech;
/** Where the SDK's own path starts: it appends `/v1/systemone` to a base URL. */
const JEV_PATH = /\/v1\/systemone\/?$/;
/** Customer content goes only to a decision service the deployer named (see config.jev). */
const guard = Boolean(config.jev.apiKey && config.jev.urlIsExplicit && JEV_PATH.test(config.jev.url));
/** What this deployment has besides speech engines. services/speechFlags.ts decides whether a user gets it. */
export const speechCapabilities = {
  /** A decision model tells a dictionary term from the everyday words it sounds like. */
  decide: guard,
  /** LiteLLM, for text models. */
  text: Boolean(config.litellm.baseUrl && config.litellm.apiKey),
} as const;

/** The configured engine of that name, or undefined. */
export function engineNamed(name: string | undefined): string | undefined {
  const key = name?.trim().toLowerCase();
  return key && Object.keys(speech.endpoints).includes(key) ? key : undefined;
}

let instance: Promise<NeuroLink> | null = null;

/** The SDK is an ES module and takes a moment to load: only a process that hears speech loads it. */
function neurolink(): Promise<NeuroLink> {
  instance ??= import('@juspay/neurolink')
    .then(({ NeuroLink: Client }) => {
      const client = new Client({
        strictCredentials: true,
        conversationMemory: { enabled: false },
        observability: { langfuse: false },
        stt: { provider: speech.provider },
        credentials: {
          stt: { endpoints: speech.endpoints },
          ...(speechCapabilities.text && { litellm: { apiKey: config.litellm.apiKey, baseURL: config.litellm.baseUrl } }),
          ...(guard && {
            typesafe: { apiKey: config.jev.apiKey, baseURL: config.jev.url.replace(JEV_PATH, ''), transport: 'direct' as const },
          }),
        },
      });
      // The SDK's decisions name no model, and it would take its own default for JEV_MODEL.
      const decide = client.decide.bind(client);
      client.decide = (options) => decide({ model: config.jev.model, ...options });
      return client;
    })
    .catch((error: unknown) => {
      instance = null;
      throw error;
    });
  return instance;
}

/**
 * Runs a call of the SDK without spans. The SDK writes prompts and answers on its spans, and this
 * process exports every span to a tracing backend (services/otel): what people said would go along.
 * The SDK's own `langfuse: false` only turns off its own exporter.
 */
const untraced = <T>(call: () => T): T => context.with(suppressTracing(context.active()), call);

export async function transcribe(options: TranscribeOptions): Promise<TranscribeResult> {
  const client = await neurolink();
  return untraced(() => client.transcribe({ maxAudioBytes: MAX_RECORDING_BYTES, ...options }));
}

export async function* transcribeStream(options: TranscribeStreamOptions): AsyncGenerator<TranscribeStreamEvent> {
  const client = await neurolink();
  const events = untraced(() => client.transcribeStream(options)[Symbol.asyncIterator]());
  try {
    for (;;) {
      const next = await untraced(() => events.next());
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await untraced(() => events.return?.());
  }
}

export interface TextRequest {
  system?: string;
  prompt: string;
  /** A LiteLLM model. */
  model: string;
  temperature?: number;
  maxTokens: number;
  timeoutMs: number;
}

/** One answer from a text model, without tools or memory. */
export async function generateText(request: TextRequest): Promise<string> {
  const client = await neurolink();
  const result = await untraced(() =>
    client.generate({
      provider: 'litellm',
      model: request.model,
      input: { text: request.prompt },
      ...(request.system && { systemPrompt: request.system }),
      ...(request.temperature !== undefined && { temperature: request.temperature }),
      maxTokens: request.maxTokens,
      timeout: request.timeoutMs,
      disableTools: true,
    }),
  );
  return result.content;
}
