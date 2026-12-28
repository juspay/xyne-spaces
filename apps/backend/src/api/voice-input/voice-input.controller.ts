// POST /voice-input/transcribe is commented out (no client calls it); the whole file with it.
// import type { NextFunction, Request, Response } from 'express';
// import multer, { MulterError } from 'multer';
// import { api } from '@xyne/spec';
// import { ContractError, controller } from '@/framework/api';
// import { voiceInputService } from '@/services/voiceInputService';
// import { logger } from '@/utils/logger';

// // ─── Voice input (/voice-input): moved from controllers/voiceInputController.ts and
// // routes/voiceInput.ts (its upload step) ──────────────────────────────────────────────

// const ALLOWED_AUDIO_TYPES = [
  // 'audio/wav',
  // 'audio/wave',
  // 'audio/x-wav',
  // 'audio/ogg',
  // 'audio/mpeg',
  // 'audio/mp3',
  // 'audio/webm',
  // 'video/webm',
  // 'audio/mp4',
  // 'audio/x-m4a',
  // 'audio/m4a',
// ];

// const MAX_AUDIO_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

// const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_AUDIO_SIZE_BYTES } });

// /** The `audio` file, in memory; a file over 10 MB is the same 413 as before. */
// const audioUpload = (req: Request, res: Response, next: NextFunction): void => {
  // upload.single('audio')(req, res, err => {
    // if (err instanceof MulterError && err.code === 'LIMIT_FILE_SIZE') {
      // res.status(413).json({ success: false, error: 'Audio file too large (max 10 MB)' });
      // return;
    // }
    // next(err);
  // });
// };

// /**
 // * POST /voice-input/transcribe: multipart `audio`, optional `language` and `hints` (JSON string[]).
 // * Commented out: no client calls it since dictation moved to the
 // * `/voice-input/stream` WebSocket (#2831), so it is no plaintext audio path.
 // */
// export const transcribe = controller(api.voiceInput.transcribe, { upload: audioUpload }, async (input) => {
  // try {
    // const userId = input.user?.id;
    // if (!userId) {
      // throw new ContractError(401, { success: false, error: 'Unauthorized' });
    // }

    // const file = input.files?.[0];
    // if (!file) {
      // throw new ContractError(400, { success: false, error: 'No audio file provided' });
    // }

    // if (!ALLOWED_AUDIO_TYPES.includes(file.mimetype)) {
      // throw new ContractError(400, {
        // success: false,
        // error: `Unsupported audio format: ${file.mimetype}`,
      // });
    // }

    // if (file.size > MAX_AUDIO_SIZE_BYTES) {
      // throw new ContractError(413, {
        // success: false,
        // error: 'Audio file too large (max 10 MB)',
      // });
    // }

    // const body = input.body ?? {};
    // const language = typeof body.language === 'string' ? body.language : undefined;

    // // hints: JSON-encoded string[] of workspace user display names for STT keyword boosting
    // let hints: string[] | undefined;
    // if (typeof body.hints === 'string' && body.hints) {
      // try {
        // const parsed: unknown = JSON.parse(body.hints);
        // if (Array.isArray(parsed)) {
          // hints = (parsed as unknown[]).filter((h): h is string => typeof h === 'string');
        // }
      // } catch {
        // // malformed hints — transcription proceeds without them
      // }
    // }

    // logger.info(
      // `[VoiceInputController] Transcribing | user=${userId} | size=${(file.size / 1024).toFixed(1)}KB` +
        // ` | mime=${file.mimetype} | language=${language ?? '(default)'} | hints=${hints?.length ?? 0}`,
    // );

    // const transcript = await voiceInputService.transcribeAudio(file, { language, hints });

    // logger.info(
      // `[VoiceInputController] Success | user=${userId} | chars=${transcript.text.length}` +
        // ` | language=${transcript.language ?? 'unknown'}`,
    // );
    // return {
      // success: true as const,
      // text: transcript.text,
      // language: transcript.language,
      // durationS: transcript.duration_s,
    // };
  // } catch (error) {
    // if (error instanceof ContractError) throw error;
    // logger.error('[VoiceInputController] Failed to transcribe voice input:', error);
    // throw new ContractError(500, {
      // success: false,
      // error: error instanceof Error ? error.message : 'Failed to transcribe audio',
    // });
  // }
// });
