import WebSocket, { WebSocketServer, type RawData } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'http';
import type { Socket } from 'net';
import type { TranscribeStreamEvent } from '@juspay/neurolink';
import { oatsAppStreamConfigSchema, oatsAppStreamControlSchema } from '@xyne/spec';
import type { AuthenticatedUser } from '@/types/express';
import { config } from '@/config/env';
import { isLoginLive } from '@/bypassAcl/sdkSsoServices';
import { authenticateOatsAppUpgrade } from '@/middleware/oatsAuth';
import { AudioQueue, LivePace } from '@/services/audioQueue';
import { transcribeStream } from '@/services/neurolinkSpeech';
import { areOatsAppCaptionsEnabled, areVoiceNamesEnabled, isLanguageLearningEnabled, isOatsAppEnabled, speechSettings } from '@/services/speechFlags';
import { rememberLanguage } from '@/services/oatsApp/oatsLanguages';
import { isOwnVoice, speechOptions, streamingOptions, type OatsAppSpeechConfig } from '@/services/oatsApp/oatsSpeech';
import { LiveVoiceNames } from '@/services/oatsApp/voiceNames';
import { logger } from '@/utils/logger';

/**
 * Live transcription for the Xyne Oats app: dictation, and each side of a call.
 *
 * Client → server: one JSON config (`oatsAppStreamConfigSchema`), then binary PCM16 LE mono frames,
 * then `{"type":"end"}`. In between, `{"type":"output","languages":[…]}` changes the captions.
 * Server → client: the SDK's events as JSON text frames, `{"type":"speaker",…}` when a call's speaker
 * is recognised, and a normal close after the last one.
 *
 * Transcript text is never logged.
 */

const STREAM_PATH = '/api/oats/v1/audio/transcriptions/stream';
const TAG = '[OatsAppStream]';
const MAX_FRAME_BYTES = 1024 * 1024;
const CONFIG_TIMEOUT_MS = 10_000;
const PING_MS = 20_000;
/** How often an open session's sign-in and flag are read again. */
const RECHECK_MS = 60_000;
const DEFAULT_SAMPLE_RATE = 16_000;
/** Both sides of a call, a dictation meanwhile, and one that is just closing. */
const MAX_SESSIONS_PER_USER = 4;
/** After this the app connects again. */
const MAX_SESSION_MS = 4 * 60 * 60 * 1000;

/** The app gives up on 1008 and takes 1000 for the end; on any other code it connects again. */
const CLOSE = { done: 1000, policy: 1008, failed: 1011, restart: 1012 } as const;

// ponytail: counted in this process, so the limit is per pod (as voice input's is). Move to Redis if it must hold across pods.
const openSessions = new Map<string, number>();

function parsed(data: RawData): unknown {
  try {
    return JSON.parse(data.toString());
  } catch {
    return undefined;
  }
}

function runSession(ws: WebSocket, user: AuthenticatedUser): void {
  const startedAt = Date.now();
  const gone = new AbortController();
  let captions: readonly string[] = [];
  let configured = false;
  let voices: LiveVoiceNames | undefined;
  let pace: LivePace | undefined;
  const audio = new AudioQueue();

  const send = (message: object): void => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  };
  const fail = (message: string, code: number): void => {
    send({ type: 'error', message, recoverable: false });
    ws.close(code, message);
  };

  const learn = async (asked: OatsAppSpeechConfig, event: Extract<TranscribeStreamEvent, { type: 'final' }>): Promise<void> => {
    if (asked.language || !isOwnVoice(asked) || !(await isLanguageLearningEnabled(user))) return;
    const { startTime = 0, endTime = 0 } = event.segment;
    const { text, language, languageDetected } = event;
    await rememberLanguage(user.id, { text, seconds: endTime - startTime, language, languageDetected });
  };

  /** One side of a call, if its speakers are to be named. The user cannot be heard on the other side. */
  const voiceNamesFor = (asked: OatsAppSpeechConfig): LiveVoiceNames | undefined => {
    const isCall = asked.channel === 'you' || asked.channel === 'others';
    if (!isCall || asked.voices === false || (asked.streaming?.sampleRate ?? DEFAULT_SAMPLE_RATE) !== DEFAULT_SAMPLE_RATE) return undefined;
    const self = user.displayName || user.name;
    return new LiveVoiceNames(
      {
        owner: user.id,
        expected: [...(asked.names ?? []), ...(asked.call?.title ? [asked.call.title] : [])],
        exclude: asked.channel === 'others' && self ? [self] : [],
      },
      send,
    );
  };

  const transcribeAll = async (asked: OatsAppSpeechConfig): Promise<void> => {
    const { sampleRate = DEFAULT_SAMPLE_RATE, endSilenceMs } = asked.streaming ?? {};
    captions = asked.output?.languages ?? [];
    let engine: string | undefined;
    let utterances = 0;
    try {
      const [settings, hasCaptions, hasVoiceNames] = await Promise.all([
        speechSettings(user),
        areOatsAppCaptionsEnabled(user),
        areVoiceNamesEnabled(user),
      ]);
      if (!hasVoiceNames) {
        voices?.close();
        voices = undefined;
      }
      const options = await speechOptions(user, settings, asked);
      engine = options.provider;
      const events = transcribeStream({
        ...options,
        audio,
        streaming: { sampleRate, ...(endSilenceMs && { endSilenceMs }), ...streamingOptions(asked, settings) },
        // A dictation has no captions. Any other session may ask for them later.
        ...(hasCaptions &&
          settings.rewriteModel &&
          asked.channel !== 'dictation' && {
            output: {
              provider: 'litellm',
              model: settings.rewriteModel,
              languages: { current: () => captions },
              contextUtterances: asked.output?.contextUtterances,
              glossary: asked.output?.glossary,
            },
          }),
        abortSignal: gone.signal,
      });
      for await (const event of events) {
        if (event.type === 'error') {
          logger.warn(`${TAG} engine_error`, { engine, code: event.code, recoverable: event.recoverable });
          if (!event.recoverable) return fail('Transcription failed', CLOSE.failed);
          send({ ...event, message: 'Transcription failed' });
          continue;
        }
        if (event.type === 'final') {
          utterances += 1;
          void learn(asked, event);
        }
        // Audio heard a second time is this server's affair (the SDK's next release tells of it).
        if ((event.type as string) !== 'reread') send(event);
        if (event.type === 'final') voices?.ended(event.utterance, event.segment.startTime ?? 0, event.segment.endTime ?? 0);
      }
      ws.close(CLOSE.done);
    } catch (error) {
      if (gone.signal.aborted) return;
      logger.error(`${TAG} failed`, { engine, code: (error as { code?: unknown }).code, error: error instanceof Error ? error.name : 'unknown' });
      fail('Transcription failed', CLOSE.failed);
    } finally {
      logger.info(`${TAG} finished`, { engine, channel: asked.channel, utterances, durationMs: Date.now() - startedAt });
    }
  };

  const configTimer = setTimeout(() => fail('No configuration arrived in time', CLOSE.policy), CONFIG_TIMEOUT_MS);
  const sessionTimer = setTimeout(() => ws.close(CLOSE.restart, 'Connect again'), MAX_SESSION_MS);
  const ping = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.ping();
  }, PING_MS);

  const recheck = setInterval(() => {
    void Promise.all([isLoginLive(user), isOatsAppEnabled(user)])
      .then(([isLive, isEnabled]) => {
        if (!isLive || !isEnabled) fail('Signed out', CLOSE.policy);
      })
      // Not known this time: asked again in a minute.
      .catch((error: unknown) => logger.warn(`${TAG} recheck_failed`, { error: error instanceof Error ? error.name : 'unknown' }));
  }, RECHECK_MS);

  ws.on('message', (data, isBinary) => {
    if (!configured) {
      const asked = isBinary ? undefined : oatsAppStreamConfigSchema.safeParse(parsed(data)).data;
      if (!asked) return fail('The first message must be the configuration, as JSON text', CLOSE.policy);
      configured = true;
      clearTimeout(configTimer);
      // It hears from the first frame; whether the user has it is read meanwhile.
      voices = voiceNamesFor(asked);
      pace = new LivePace(ws, (asked.streaming?.sampleRate ?? DEFAULT_SAMPLE_RATE) * 2);
      void transcribeAll(asked);
      return;
    }
    if (isBinary) {
      // ws hands binary frames over as a Buffer (its default binaryType).
      audio.push(data as Buffer);
      voices?.heard(data as Buffer);
      pace?.took(data as Buffer);
      return;
    }
    const control = oatsAppStreamControlSchema.safeParse(parsed(data)).data;
    if (control?.type === 'end') audio.end();
    else if (control?.type === 'output') captions = control.languages;
  });
  ws.on('close', () => {
    clearTimeout(configTimer);
    clearTimeout(sessionTimer);
    clearInterval(ping);
    clearInterval(recheck);
    pace?.stop();
    gone.abort();
    audio.end();
    voices?.close();
  });
  ws.on('error', (error) => logger.warn(`${TAG} socket_error`, { error: error.message }));
}

export function attachOatsAppStreamHandler(httpServer: HttpServer): void {
  if (!config.oatsApp.enabled) return;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    if ((req.url ?? '').split('?')[0] !== STREAM_PATH) return;

    const refuse = (status: string): void => {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    socket.on('error', () => socket.destroy());

    void (async () => {
      try {
        const user = await authenticateOatsAppUpgrade(req);
        if (!user) return refuse('401 Unauthorized');
        // The app stays signed in on 403, and says that it was refused.
        if (!(await isOatsAppEnabled(user))) return refuse('403 Forbidden');
        const open = openSessions.get(user.id) ?? 0;
        if (open >= MAX_SESSIONS_PER_USER) return refuse('503 Service Unavailable');
        wss.handleUpgrade(req, socket, head, (ws) => {
          openSessions.set(user.id, (openSessions.get(user.id) ?? 0) + 1);
          ws.once('close', () => {
            const left = (openSessions.get(user.id) ?? 1) - 1;
            if (left > 0) openSessions.set(user.id, left);
            else openSessions.delete(user.id);
          });
          runSession(ws, user);
        });
      } catch (error) {
        logger.error(`${TAG} Upgrade error:`, error);
        refuse('500 Internal Server Error');
      }
    })();
  });

  logger.info(`${TAG} WS upgrade handler registered at ${STREAM_PATH}`);
}
