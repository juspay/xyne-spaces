import type { Prisma } from '@prisma/client';
import { api, type RouteQuery } from '@xyne/spec';
import { clawReader, type ClawReader } from '@/api/clawReader';
import { backgroundImagePath, setBackgroundImageHeaders } from '@/controllers/callBackgroundController';
import { callController, recordingFile, type RecordingDownload } from '@/controllers/callController';
import { repositories } from '@/database/repositories';
import { ContractError, controller, file } from '@/framework/api';
import { uploadSingle } from '@/middleware/upload';
import { storageService } from '@/services/storage';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

// ─── Calls for Claw (/calls/claw/...) ───────────────────────────────────────────
// The same logic as the dashboard's call routes (CallController, callBackgroundController),
// with the Claw login. The transcript is CallController.loadTranscript, shared with the
// dashboard's text-file download. The list and the lookup read the replica with the caller's
// ACL and workspace for each model they answer (calls, participants, users).

/** At most this many participants across one answer's calls (as the tools asked for). */
const MAX_PARTICIPANTS = 1000;

/** The contract's fields, and what `hasTranscript` and `conversationId` are read from. */
const callFields = {
  id: true,
  externalId: true,
  title: true,
  description: true,
  callType: true,
  status: true,
  channelId: true,
  organizerId: true,
  createdByUserId: true,
  aiSummary: true,
  transcript: true,
  startsAt: true,
  endsAt: true,
  startedAt: true,
  lastActivityAt: true,
  isRecurring: true,
  recurrenceRule: true,
  roomLink: true,
  metadata: true,
} as const;

/** The filters as a where. */
function callWhere(q: RouteQuery<typeof api.calls.claw.list>): Prisma.CallWhereInput {
  return {
    channelId: q.channelId,
    status: q.status && { in: q.status },
    callType: q.callType,
    callOrigin: q.callOrigin,
    organizerId: q.organizerId,
    createdByUserId: q.createdByUserId ?? (q.notCreatedByUserId ? { not: q.notCreatedByUserId } : undefined),
    participants: q.participantId ? { some: { userId: q.participantId } } : undefined,
    startedAt: { gte: q.startedFrom, lte: q.startedTo },
    isRecurring: q.isRecurring,
  };
}

const iso = (date: Date | null) => date?.toISOString() ?? null;

/** The calls as answered: each with its participants, and the users they name, each model read with its own ACL. */
async function answerCalls(reader: ClawReader, rows: Awaited<ReturnType<typeof readCalls>>) {
  const participants = rows.length
    ? await reader.db.callParticipant.findMany({
        where: await reader.scope('callParticipant', { callId: { in: rows.map((call) => call.id) } }),
        select: { callId: true, userId: true, displayName: true, isExternal: true, response: true, meetingStatus: true },
        orderBy: [{ invitedAt: 'asc' }, { id: 'asc' }],
        take: MAX_PARTICIPANTS,
      })
    : [];
  const userIds = new Set<string>();
  for (const call of rows) {
    userIds.add(call.createdByUserId);
    if (call.organizerId) userIds.add(call.organizerId);
  }
  const byCall = new Map<string, Omit<(typeof participants)[number], 'callId'>[]>();
  for (const { callId, ...participant } of participants) {
    const list = byCall.get(callId);
    if (list) list.push(participant);
    else byCall.set(callId, [participant]);
    userIds.add(participant.userId);
  }
  const users = await reader.users([...userIds]);
  return {
    calls: rows.map(({ transcript, metadata, startsAt, endsAt, startedAt, lastActivityAt, ...call }) => {
      const conversationId = (metadata as { conversationId?: unknown } | null)?.conversationId;
      return {
        ...call,
        hasTranscript: !!transcript,
        startsAt: iso(startsAt),
        endsAt: iso(endsAt),
        startedAt: startedAt.toISOString(),
        lastActivityAt: lastActivityAt.toISOString(),
        conversationId: typeof conversationId === 'string' ? conversationId : null,
        participants: byCall.get(call.id) ?? [],
      };
    }),
    users,
  };
}

/** The calls the caller can see matching `where`. */
async function readCalls(reader: ClawReader, where: Prisma.CallWhereInput, page: { take: number; skip?: number }) {
  return reader.db.call.findMany({
    where: await reader.scope('call', where),
    select: callFields,
    orderBy: [{ lastActivityAt: 'desc' }, { id: 'desc' }],
    ...page,
  });
}

/** GET /calls/claw: the matching calls the caller can see, latest activity first. */
export const clawCalls = controller(api.calls.claw.list, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  return answerCalls(reader, await readCalls(reader, callWhere(query), { take: query.limit, skip: query.offset }));
});

/** GET /calls/claw/:callId: one call by its id or its externalId. */
export const clawCall = controller(api.calls.claw.get, { encryptAnswer: true }, async ({ params, user }) => {
  const reader = clawReader(user);
  const ref = params.callId;
  const rows = await readCalls(reader, { OR: [{ id: ref }, { externalId: ref }] }, { take: 2 });
  const row = rows.find((call) => call.id === ref) ?? rows[0];
  if (!row) throw new ContractError(404, { error: 'Call not found' });
  const { calls, users } = await answerCalls(reader, [row]);
  return { call: calls[0]!, users };
});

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
  callController.initiate({ body, user: await withDisplayName(user), signedIn: false }, (name, value) => reply.header(name, value)),
);

/** POST /calls/claw/join: CallController.join, workspace-scoped as /calls/join is. */
export const clawJoinCall = controller(api.calls.claw.join, { workspaceScoped: true }, async ({ body, user }, reply) =>
  callController.join({ body, user: await withDisplayName(user), signedIn: false }, (name, value) => reply.header(name, value)),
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
 * GET /calls/claw/backgrounds/:id/image[?variant=thumb]: a preset background of the caller's
 * workspace. The image (at most 2 MB) is read whole before it is sent, so a storage failure is
 * answered 404 `{ error }` as the Express route answers a stream that fails before its first byte.
 */
export const clawBackgroundImage = controller(api.calls.claw.backgroundImage, async ({ user, params, query }, reply) => {
  const path = backgroundImagePath(user?.workspaceId, params.id, query.variant);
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
