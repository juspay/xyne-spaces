import { api } from '@xyne/shared';
import { backgroundImagePath, setBackgroundImageHeaders } from '@/controllers/callBackgroundController';
import { callController, recordingFile, type RecordingDownload } from '@/controllers/callController';
import { repositories } from '@/database/repositories';
import { ContractError, controller, file } from '@/framework/api';
import { uploadSingle } from '@/middleware/upload';
import { storageService } from '@/services/storage';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── Calls for Claw (/calls/claw/...) ───────────────────────────────────────────
// The same logic as the dashboard's Express call routes (CallController, callBackgroundController),
// with the Claw login. The transcript is CallController.loadTranscript, shared with the
// dashboard's text-file download.

/**
 * GET /calls/claw/:callId/download-transcript: the transcript as `{ transcript }`. It is stored
 * encrypted, so through the transit proxy `transcript` is sealed and re-encrypted for the proxy.
 */
export const clawCallTranscript = controller(
  api.calls.claw.transcript,
  { encryptAnswer: { seal: [['transcript']] } },
  async ({ params, user }) => {
    const { callId } = params;
    if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
    try {
      const loaded = await callController.loadTranscript(user.id, callId);
      if (!loaded.ok) throw new ContractError(loaded.status, loaded.body);
      return { transcript: loaded.buffer.toString('utf-8') };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`[${callId}] download_transcript_failed | user_id=${user.id}, error=${error}`);
      throw new ContractError(500, { success: false, error: 'Failed to download transcript' });
    }
  },
);

/**
 * The caller with the display name the session login carries (authMiddleware): the app login
 * does not set it, and the LiveKit token's name is `displayName || name`.
 */
async function withDisplayName(user: AuthenticatedUser | undefined): Promise<AuthenticatedUser | undefined> {
  if (!user) return user;
  const stored = await repositories.users.findById(user.id);
  return { ...user, displayName: stored?.displayName ?? null };
}

/** POST /calls/claw/initiate: CallController.initiate. */
export const clawInitiateCall = controller(api.calls.claw.initiate, async ({ body, user }, reply) =>
  callController.initiate({ body, user: await withDisplayName(user), authToken: undefined }, (name, value) => reply.header(name, value)),
);

/** POST /calls/claw/join: CallController.join, workspace-scoped as /calls/join is. */
export const clawJoinCall = controller(api.calls.claw.join, { workspaceScoped: true }, async ({ body, user }, reply) =>
  callController.join({ body, user: await withDisplayName(user), authToken: undefined }, (name, value) => reply.header(name, value)),
);

/** POST /calls/claw/:callId/leave: the legacy leave answer. */
export const clawLeaveCall = controller(api.calls.claw.leave, async () => callController.leave());

/** POST /calls/claw/:callId/save-whiteboard (multipart `file`, at most 15 MB): CallController.saveWhiteboard. */
export const clawSaveWhiteboard = controller(
  api.calls.claw.saveWhiteboard,
  { upload: uploadSingle({ fieldName: 'file', maxBytes: 15 * 1024 * 1024 }) },
  async ({ params, body, files, user }) =>
    callController.saveWhiteboard({ user, callId: params.callId, file: files?.[0], body }),
);

/** GET /calls/claw/:callId/download-recording: the call's latest uploaded recording. */
export const clawDownloadRecording = controller(api.calls.claw.downloadRecording, async ({ params, user }, reply) => {
  const { callId } = params;
  if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  let download: RecordingDownload;
  try {
    download = await callController.openLatestRecording(user.id, callId);
  } catch (error) {
    logger.error(`[${callId}] download_recording_failed | user_id=${user.id}, error=${error}`);
    throw new ContractError(500, { success: false, error: 'Failed to download recording' });
  }
  return recordingFile(download, reply);
});

/** GET /calls/claw/:callId/recordings/:recordingId/download: one recording of the call. */
export const clawDownloadCallRecording = controller(api.calls.claw.downloadCallRecording, async ({ params, user }, reply) => {
  const { callId, recordingId } = params;
  if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  let download: RecordingDownload;
  try {
    download = await callController.openCallRecording(user.id, callId, recordingId);
  } catch (error) {
    logger.error(`[CallController] downloadCallRecording failed | callId=${callId}, recordingId=${recordingId}, error=`, error);
    throw new ContractError(500, { success: false, error: 'Failed to download recording' });
  }
  return recordingFile(download, reply);
});

/**
 * GET /calls/claw/backgrounds/:id/image[?variant=thumb]: a preset background. The image (at most
 * 2 MB) is read whole before it is sent, so a storage failure is answered 404 `{ error }` as the
 * Express route answers a stream that fails before its first byte.
 */
export const clawBackgroundImage = controller(api.calls.claw.backgroundImage, async ({ params, query }, reply) => {
  const path = backgroundImagePath(params.id, query.variant);
  if (!path) throw new ContractError(404, { error: 'Background not found' });
  let stream: NodeJS.ReadableStream;
  try {
    stream = await storageService.createReadStream(path);
  } catch (error) {
    logger.warn(`[CallBackgrounds] Background not readable ${path}:`, error);
    throw new ContractError(404, { error: 'Background not found' });
  }
  setBackgroundImageHeaders(reply);
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of stream as AsyncIterable<Buffer | string>) chunks.push(Buffer.from(chunk));
    return file(Buffer.concat(chunks));
  } catch (error) {
    logger.warn(`[CallBackgrounds] Failed to stream ${path}:`, error);
    throw new ContractError(404, { error: 'Background not found' });
  }
});
