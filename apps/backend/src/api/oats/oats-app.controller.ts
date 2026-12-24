import type { NextFunction, Request, Response } from 'express';
import type { TranscribeOptions, TranscribeResult } from '@juspay/neurolink';
import multer from 'multer';
import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { ContractError, controller, file, type InvalidRequest } from '@/framework/api';
import { oatsAppEventsLimiter, oatsAppNotesLimiter, oatsAppSpeechLimiter } from '@/middleware/rateLimiters';
import { authSessionService, AuthSessionRevokeReason } from '@/services/authSessionService';
import { generateText, MAX_RECORDING_BYTES, transcribe } from '@/services/neurolinkSpeech';
import { redisService } from '@/services/redisService';
import { sdkSsoService } from '@/services/sdkSsoService';
import {
  areQualityReportsEnabled,
  areVoiceNamesEnabled,
  isLanguageLearningEnabled,
  oatsAppNotesModel,
  speechSettings,
  type FlagUser,
} from '@/services/speechFlags';
import { languageStats, learnedLanguages, rememberLanguage } from '@/services/oatsApp/oatsLanguages';
import { latestRelease, releaseStream } from '@/services/oatsApp/oatsRelease';
import {
  askedOfForm,
  isMeeting,
  isOff,
  isOn,
  isOwnVoice,
  namesOf,
  secondsOf,
  speechOptions,
  type OatsAppSpeechConfig,
} from '@/services/oatsApp/oatsSpeech';
import { differenceBetween } from '@/services/oatsApp/speechQuality';
import { confirmVoice, nameSpeakers } from '@/services/oatsApp/voiceNames';
import { logger } from '@/utils/logger';

// ─── The Xyne Oats app's API (/oats). What was said or typed is never logged. ──────────────────

/** Hearing up to twenty minutes of audio, on a busy engine. */
const TRANSCRIBE_TIMEOUT_MS = 5 * 60 * 1000;
const NOTES_TIMEOUT_MS = 3 * 60 * 1000;
const NOTES_MAX_TOKENS = 4_000;
const LOGS_TIMEOUT_MS = 10_000;
/** How long an event's id is remembered, for one sent twice. */
const EVENT_TTL_SECONDS = 24 * 60 * 60;

/** The app shows `error.message`, and reads 401, 403, 404, 405 and 503 as "not offered here". */
const refused = (status: number, message: string): ContractError => new ContractError(status, { error: { message } });
const invalidRequest: InvalidRequest = (issues) => refused(400, `Not a valid request (${issues[0]?.path.join('.') || 'body'})`);

/** The SDK's reasons that are about the recording itself. */
const RECORDING_ERRORS = new Set(['STT_AUDIO_EMPTY', 'STT_AUDIO_TOO_LONG', 'STT_INVALID_AUDIO_FORMAT', 'STT_LANGUAGE_NOT_SUPPORTED']);

async function heard(options: TranscribeOptions): Promise<TranscribeResult> {
  try {
    return await transcribe({ ...options, abortSignal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS), timeoutMs: TRANSCRIBE_TIMEOUT_MS });
  } catch (error) {
    const code = String((error as { code?: unknown }).code ?? '');
    if (RECORDING_ERRORS.has(code)) throw refused(400, 'The recording could not be read');
    logger.error('[OatsApp] Transcription failed', { code, engine: options.provider, error: error instanceof Error ? error.name : 'unknown' });
    throw refused(502, 'Transcription failed');
  }
}

const learnFrom = async (user: FlagUser, asked: OatsAppSpeechConfig, result: TranscribeResult): Promise<void> => {
  if (asked.language || !isOwnVoice(asked) || !(await isLanguageLearningEnabled(user))) return;
  await rememberLanguage(user.id, {
    text: result.raw,
    seconds: secondsOf(result),
    language: result.language,
    languageDetected: result.languageDetected,
  });
};

// ─── The user ───────────────────────────────────────────────────────────────────────────────

export const oatsAppMe = controller(api.oats.account.me, async ({ user }) => ({
  data: {
    user: { id: user!.id, email: user!.email, name: user!.displayName || user!.name },
    grant: { deviceName: user!.sid ? await sdkSsoService.deviceNameOf(user!.sid) : null },
  },
}));

export const oatsAppRevoke = controller(api.oats.account.revoke, async ({ user }) => {
  if (user!.sid) await authSessionService.revokeById(user!.sid, AuthSessionRevokeReason.LOGOUT);
  return { data: { revoked: true as const } };
});

export const oatsAppLanguages = controller(api.oats.account.languages, async ({ user }) => {
  const stats = await languageStats(user!.id);
  return { data: { learned: learnedLanguages(stats), stats } };
});

// ─── The app's newest build ─────────────────────────────────────────────────────────────────

export const oatsAppLatestRelease = controller(api.oats.release.latest, async () => {
  const release = await latestRelease();
  if (!release) return { data: { available: false as const, reason: 'No build has been published' } };
  const { file: _file, ...rest } = release;
  return { data: { available: true as const, ...rest, downloadUrl: '/api/dashboard/downloads/xyne-oats/file' } };
});

export const oatsAppReleaseFile = controller(api.oats.release.file, async (_input, reply) => {
  const release = await latestRelease();
  if (!release) throw refused(404, 'No build has been published');
  reply.header('Content-Type', 'application/x-apple-diskimage');
  reply.header('Content-Length', String(release.size));
  reply.header('Content-Disposition', `attachment; filename="${release.file}"`);
  return file(await releaseStream(release));
});

// ─── Speech ─────────────────────────────────────────────────────────────────────────────────

/** Recordings one user may have in the works: each is held in memory until its answer. */
const MAX_RECORDINGS_PER_USER = 3;
const TOO_MANY_RECORDINGS = {
  error: { message: 'Other recordings are still being transcribed. Please try again in a minute.', code: 'RATE_LIMITED' },
};
// ponytail: counted in this process, as the live sessions are.
const recordingsOf = new Map<string, number>();

/** Counts a recording in, and returns what counts it out again. Undefined when the user has too many. */
function holdRecording(userId: string): (() => void) | undefined {
  const held = recordingsOf.get(userId) ?? 0;
  if (held >= MAX_RECORDINGS_PER_USER) return undefined;
  recordingsOf.set(userId, held + 1);
  return () => {
    const left = (recordingsOf.get(userId) ?? 1) - 1;
    if (left > 0) recordingsOf.set(userId, left);
    else recordingsOf.delete(userId);
  };
}

/** `data:audio/wav;base64,…`, or the base64 alone. */
function audioOf(given: string): Buffer {
  const base64 = given.startsWith('data:') ? given.slice(given.indexOf(',') + 1) : given;
  const audio = Buffer.from(base64, 'base64');
  if (audio.length === 0) throw refused(400, 'There is no audio in the request');
  return audio;
}

export const oatsAppTranscribe = controller(
  api.oats.speech.transcribe,
  { rateLimit: oatsAppSpeechLimiter, bodyLimit: '40mb', invalidRequest },
  async ({ body, user }) => {
    const { audio, ...asked } = body;
    const done = holdRecording(user!.id);
    if (!done) throw new ContractError(429, TOO_MANY_RECORDINGS);
    let result: TranscribeResult;
    try {
      result = await heard({ ...(await speechOptions(user!, await speechSettings(user!), asked)), audio: audioOf(audio) });
    } finally {
      done();
    }
    void learnFrom(user!, asked, result);
    const { text, raw, language, engine, timings, steps } = result;
    return { data: { text, raw, language, engine, timings: { totalMs: timings.totalMs }, steps } };
  },
);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RECORDING_BYTES, files: 1, fields: 30, fieldSize: 256 * 1024 },
}).single('file');

const recordingUpload = (req: Request, res: Response, next: NextFunction): void => {
  const done = holdRecording(req.user!.id);
  if (!done) {
    res.status(429).json(TOO_MANY_RECORDINGS);
    return;
  }
  res.once('close', done);
  upload(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      res.status(tooLarge ? 413 : 400).json({ error: { message: tooLarge ? 'The recording is too large' : 'The upload could not be read' } });
      return;
    }
    next(error);
  });
};

export const oatsAppTranscribeFile = controller(
  api.oats.speech.transcribeFile,
  { rateLimit: oatsAppSpeechLimiter, upload: recordingUpload, invalidRequest },
  async ({ body, files, user }) => {
    const audio = files?.[0]?.buffer;
    if (!audio?.length) throw refused(400, 'There is no recording in the request');
    const diarize = isOn(body.diarize);
    const settings = await speechSettings(user!);
    if (diarize && !settings.diarizeEngine) throw refused(503, 'Telling speakers apart is not offered here');

    const asked = askedOfForm(body);
    const result = await heard({
      ...(await speechOptions(user!, settings, asked, { alwaysRewrite: isMeeting(body) })),
      ...(diarize && { provider: settings.diarizeEngine, fallback: undefined, diarization: true }),
      ...(body.chunking === 'utterances' && !diarize && { chunking: 'utterances' as const }),
      audio,
    });
    void learnFrom(user!, asked, result);

    const { text, language, duration, steps } = result;
    const segments = (result.segments ?? []).map((segment, id) => ({
      id,
      start: segment.start ?? segment.startTime ?? 0,
      end: segment.end ?? segment.endTime ?? 0,
      text: segment.text,
      speaker: segment.speaker,
    }));
    if (diarize && !isOff(body.voices) && (await areVoiceNamesEnabled(user!))) {
      const turns = segments.flatMap(({ speaker, start, end }) => (speaker ? [{ speaker, start, end }] : []));
      const self = [body.user_name, user!.displayName || user!.name].filter((name) => name !== undefined);
      const speakers = await nameSpeakers(audio, turns, {
        owner: user!.id,
        expected: [...namesOf(body), ...(body.call_title ? [body.call_title] : [])],
        exclude: body.channel === 'others' ? self : [],
      });
      const sure = new Map(speakers.flatMap((one) => (one.decision === 'sure' ? [[one.speaker, one.name] as const] : [])));
      const named = segments.map((segment) => ({ ...segment, speaker_name: segment.speaker && sure.get(segment.speaker) }));
      return {
        task: 'transcribe' as const,
        text,
        language,
        duration,
        segments: named,
        speakers,
        engine: { provider: result.engine.provider },
        steps,
      };
    }
    return { task: 'transcribe' as const, text, language, duration, segments, engine: { provider: result.engine.provider }, steps };
  },
);

export const oatsAppConfirmVoice = controller(
  api.oats.speech.confirmVoice,
  { rateLimit: oatsAppEventsLimiter, invalidRequest },
  async ({ body, user }) => {
    if (body.answer === 'renamed' && !body.name) throw refused(400, 'Not a valid request (name)');
    return { ok: (await areVoiceNamesEnabled(user!)) && (await confirmVoice({ owner: user!.id, ...body })) };
  },
);

export const oatsAppNotes = controller(api.oats.speech.notes, { rateLimit: oatsAppNotesLimiter, invalidRequest }, async ({ body, user }) => {
  const model = await oatsAppNotesModel(user!);
  if (!model) throw refused(503, 'Meeting notes are not offered here');
  try {
    const content = await generateText({
      model,
      system: body.systemPrompt,
      prompt: body.input.text,
      temperature: body.temperature,
      maxTokens: body.maxTokens ?? NOTES_MAX_TOKENS,
      timeoutMs: NOTES_TIMEOUT_MS,
    });
    return { data: { content } };
  } catch (error) {
    logger.error('[OatsApp] Meeting notes failed', { error: error instanceof Error ? error.name : 'unknown' });
    throw refused(502, 'The notes could not be written');
  }
});

// ─── How the app itself behaves ─────────────────────────────────────────────────────────────

/** Keys an event may not carry, at any depth: what was said or typed has no place in one. */
const CONTENT_KEYS = new Set(['text', 'transcript', 'raw', 'content', 'prompt', 'title', 'email', 'name', 'names']);
/** Longer than any code, model or reason an event names. */
const MAX_EVENT_STRING = 200;
const MAX_EVENT_CHARS = 8_000;

function withoutContent(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > MAX_EVENT_STRING ? undefined : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth > 5) return undefined;
  if (Array.isArray(value)) return value.map((item) => withoutContent(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => (CONTENT_KEYS.has(key.trim().toLowerCase()) ? [] : [[key, withoutContent(item, depth + 1)]])),
  );
}

export const oatsAppEvents = controller(api.oats.telemetry.events, { rateLimit: oatsAppEventsLimiter, invalidRequest }, async ({ body, user }) => {
  const { client, events } = body;
  let accepted = 0;
  for (const { id, type, ts, call_id: callId, data } of events) {
    if (!(await redisService.set(`oats:event:${user!.id}:${id}`, '1', EVENT_TTL_SECONDS, true))) continue;
    accepted += 1;
    const details = withoutContent(data);
    const fits = JSON.stringify(details ?? null).length <= MAX_EVENT_CHARS;
    logger.info('[OatsApp] App event', { userId: user!.id, client, type, ts, callId, data: fits ? details : undefined });
  }
  return { accepted, duplicates: events.length - accepted };
});

/** What two engines made of the same speech. It is compared here and not kept. */
export const oatsAppQuality = controller(api.oats.telemetry.quality, { rateLimit: oatsAppEventsLimiter, invalidRequest }, async ({ body, user }) => {
  if (!(await areQualityReportsEnabled(user!))) throw refused(404, 'Quality reports are not collected here');
  const { call_id: callId, models, segments } = body;
  const textOf = (source: 'primary' | 'shadow'): string => segments.flatMap((segment) => (segment.source === source ? [segment.text] : [])).join(' ');
  const primary = textOf('primary');
  const shadow = textOf('shadow');
  logger.info('[OatsApp] Speech quality', {
    userId: user!.id,
    callId,
    models,
    seconds: Math.max(0, ...segments.map((segment) => segment.end_time)),
    ...(primary && shadow && { difference: differenceBetween(primary, shadow) }),
  });
  return { accepted: segments.length };
});

const withoutUser = (attributes: readonly unknown[]): unknown[] =>
  attributes.filter((attribute) => (attribute as { key?: unknown } | null)?.key !== 'enduser.id');

export const oatsAppLogs = controller(api.oats.telemetry.logs, { rateLimit: oatsAppEventsLimiter, invalidRequest }, async ({ body, user }) => {
  // The app stops sending until its next start.
  if (!config.oatsApp.otlpLogsUrl) throw refused(404, 'Diagnostic logs are not collected here');
  // Whose log it is, by this server's word and not the app's.
  const resourceLogs = body.resourceLogs.map((entry) => ({
    ...entry,
    scopeLogs: entry.scopeLogs?.map((scope) => ({
      ...scope,
      logRecords: scope.logRecords?.map((record) => ({ ...record, attributes: withoutUser(record.attributes ?? []) })),
    })),
    resource: {
      ...entry.resource,
      attributes: [...withoutUser(entry.resource?.attributes ?? []), { key: 'enduser.id', value: { stringValue: user!.id } }],
    },
  }));
  const answer = await fetch(config.oatsApp.otlpLogsUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resourceLogs }),
    signal: AbortSignal.timeout(LOGS_TIMEOUT_MS),
  }).catch(() => null);
  if (!answer?.ok) {
    logger.warn('[OatsApp] The log collector did not take a batch', { status: answer?.status });
    throw refused(502, 'The log collector did not answer');
  }
  return {};
});
