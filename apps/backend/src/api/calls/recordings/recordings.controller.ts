import { Prisma } from '@prisma/client';
import { CallStatus, CallType } from '@xyne/shared';
import { api, derive, joinTextTemplate, type RouteBody, type UnreadableString } from '@xyne/spec';
import { callController } from '@/controllers/callController';
import { DatabaseClient, db } from '@/database/client';
import { readRowFacts } from '@/database/readFacts';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { buildParticipantMap, numberTranscriptSegments } from '@/services/callDocumentService';
import { callShareService } from '@/services/callShareService';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { queueTranscriptFieldsUpdate, type TranscriptDocField } from '@/services/callVespaQueue';
import { noteTakerTranscriptService } from '@/services/noteTakerTranscriptService';
import { summaryTemplateService } from '@/services/summaryTemplateService';
import { transcriptService } from '@/services/transcriptService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { readRecordingGoogleDocLinks } from '@/utils/recordingGoogleDocs';
import { isTranscriptUnlinked } from '@/utils/transcriptUnlink';

// ─── Recordings (/calls/recordings/...), the caller's HEADLESS recordings ──────

/** A bad edit body: zod's first message, as the route answered a ZodError. */
const firstIssue = (issues: { message: string }[]) =>
  new ContractError(400, { success: false, error: issues[0]?.message ?? 'Invalid request body' });

/** Cap batch size so a single request can't kick off an unbounded cascade. */
const MAX_BULK_DELETE = 100;

/** POST /calls/recordings/bulk-delete: ids that can't be deleted come back in `failed`. */
export const bulkDeleteRecordings = controller(
  api.calls.recordings.bulkDelete,
  { invalidRequest: () => new ContractError(400, { success: false, error: 'callIds must be a non-empty array of recording ids' }) },
  async ({ body, user }) => {
    const userId = user!.id;
    const uniqueIds = [...new Set(body.callIds)];
    if (uniqueIds.length > MAX_BULK_DELETE) {
      throw new ContractError(400, { success: false, error: `Cannot delete more than ${MAX_BULK_DELETE} recordings at once` });
    }

    try {
      const db = DatabaseClient.getInstance();

      // One query: only the caller's own HEADLESS recordings among the requested ids.
      const owned = await db.call.findMany({
        where: {
          externalId: { in: uniqueIds },
          createdByUserId: userId,
          callType: CallType.HEADLESS,
        },
        select: { id: true, externalId: true, status: true, metadata: true, createdByUserId: true },
      });

      const ownedByExternalId = new Map(owned.map(c => [c.externalId, c]));

      const deleted: string[] = [];
      const failed: Array<{ callId: string; reason: string }> = [];

      // Ids we can't touch — surface them rather than silently dropping.
      for (const id of uniqueIds) {
        if (!ownedByExternalId.has(id)) {
          failed.push({ callId: id, reason: 'Recording not found or not deletable' });
        }
      }

      // Same rule as the single delete: an in-progress recording is not deletable yet.
      const deletable = owned.filter(call => {
        if (call.status !== CallStatus.ACTIVE) return true;
        failed.push({ callId: call.externalId, reason: 'Recording is still in progress' });
        return false;
      });

      // Delete each owned recording independently so one failure doesn't abort the rest.
      const results = await Promise.allSettled(
        deletable.map(call => callController.deleteHeadlessRecordingCascade(call)),
      );

      results.forEach((result, index) => {
        const call = deletable[index]!;
        if (result.status === 'fulfilled') {
          deleted.push(call.externalId);
        } else {
          logger.error(`[CallController] bulkDeleteRecordings failed for ${call.externalId}:`, result.reason);
          failed.push({ callId: call.externalId, reason: 'Failed to delete recording' });
        }
      });

      logger.info(
        `User ${userId} bulk-deleted recordings | requested=${uniqueIds.length}, deleted=${deleted.length}, failed=${failed.length}`,
      );

      return { success: true as const, deleted, failed };
    } catch (error) {
      logger.error('Failed to bulk delete recordings:', error);
      throw new ContractError(500, { success: false, error: 'Failed to delete recordings' });
    }
  },
);

/** POST /calls/recordings/:callId/participants: add or remove a recording's participant (edit access). */
export const manageRecordingParticipants = controller(
  api.calls.recordings.participants,
  // Every failure of this route, a bad body included, has answered this 400.
  { invalidRequest: () => new ContractError(400, { success: false, error: 'Failed to update participants' }) },
  async ({ params, body, user }) => {
    const { callId } = params;
    const userId = user!.id;
    const workspaceId = user!.workspaceId;
    try {
      const call = await repositories.calls.findByExternalId(callId);
      if (!call || call.callType !== CallType.HEADLESS || (call.workspaceId !== null && call.workspaceId !== workspaceId)) {
        throw new ContractError(404, { success: false, error: 'Recording not found' });
      }

      if (!(await callShareService.hasAtLeast(call, userId, workspaceId, 'edit'))) {
        throw new ContractError(403, { success: false, error: 'Access denied' });
      }

      if (body.action === 'add') {
        const participant = await repositories.users.findById(body.userId);
        if (!participant || participant.workspaceId !== workspaceId || participant.leftAt !== null) {
          throw new ContractError(400, { success: false, error: 'User not found in this workspace' });
        }
      }

      await repositories.calls.updateRecordingParticipants(callId, body.action, body.userId);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Failed to manage recording participants', { error, callId });
      throw new ContractError(400, { success: false, error: 'Failed to update participants' });
    }
  },
);

/** POST /calls/recordings/:callId/delete: the recording and its thread (messages get a placeholder). */
export const deleteRecording = controller(api.calls.recordings.delete, async ({ params, user }) => {
  const { callId } = params;
  const userId = user!.id;
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (!call) throw new ContractError(404, { success: false, error: 'Recording not found' });
    if (call.createdByUserId !== userId) {
      throw new ContractError(403, { success: false, error: 'You can only delete your own recordings' });
    }
    if (call.callType !== CallType.HEADLESS) {
      throw new ContractError(400, { success: false, error: 'Only recordings can be deleted' });
    }

    // Deleting mid-recording only removes the DB rows: the LiveKit room and
    // transcription agent keep running, every later webhook 404s on "Call not found",
    // and the audio + transcript end up orphaned in storage. Refuse until it has ended.
    if (call.status === CallStatus.ACTIVE) {
      throw new ContractError(409, { success: false, error: 'Recording is still in progress. Stop it before deleting.' });
    }

    await callController.deleteHeadlessRecordingCascade(call);
    logger.info(`User ${userId} deleted HEADLESS recording ${callId}`);
    return { success: true as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Failed to delete recording:', error);
    throw new ContractError(500, { success: false, error: 'Failed to delete recording' });
  }
});

/** GET /calls/recordings: the caller's HEADLESS recordings, newest first, a page at a time. */
export const listRecordings = controller(api.calls.recordings.list, async ({ query, user }) => {
  const userId = user!.id;
  try {
    const limit = Math.min(parseInt(query.limit ?? '') || 20, 100);

    let cursor: { startedAt: Date; id: string } | undefined;
    if (query.cursor) {
      try {
        const decoded = Buffer.from(query.cursor, 'base64').toString('utf-8');
        const pipeIdx = decoded.lastIndexOf('|');
        if (pipeIdx < 0) throw new Error('invalid format');
        const startedAt = new Date(decoded.slice(0, pipeIdx));
        const id = decoded.slice(pipeIdx + 1);
        if (isNaN(startedAt.getTime()) || !id) throw new Error('invalid date or id');
        cursor = { startedAt, id };
      } catch {
        throw new ContractError(400, { success: false, error: 'Invalid cursor' });
      }
    }

    const { calls, nextCursor: nextCursorObj } = await repositories.calls.findByUserAndType(
      userId,
      CallType.HEADLESS,
      { limit, cursor },
    );

    const nextCursor = nextCursorObj
      ? Buffer.from(`${nextCursorObj.startedAt.toISOString()}|${nextCursorObj.id}`).toString('base64')
      : null;

    // hasRecording is derived from the call_recordings table (single source of
    // truth — the legacy calls.recordingUrl column is frozen). Bulk-fetch once.
    const callsWithRecording = await repositories.callRecordings.callIdsWithRecording(calls.map((call) => call.id));

    const recordings = calls.map((call) => {
      const metadata = call.metadata as { systemMessageId?: string } | null;
      return {
        id: call.id,
        externalId: call.externalId,
        title: call.title,
        status: call.status,
        createdByUserId: call.createdByUserId,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        durationMs: call.endedAt ? new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime() : null,
        hasTranscript: !!call.transcript,
        hasSummary: !!call.aiSummary,
        hasRecording: callsWithRecording.has(call.id),
        labels: call.labels,
        markedItems: call.markedItems,
        summaryTemplateId: call.summaryTemplateId,
        messageId: metadata?.systemMessageId || null,
      };
    });

    return { success: true as const, recordings, nextCursor, hasMore: nextCursor !== null };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Failed to fetch recordings:', error);
    throw new ContractError(500, { success: false, error: 'Failed to fetch recordings' });
  }
});

/**
 * GET /calls/recordings/:callId: a recording with its transcripts and summary. `scope=status`
 * answers only whether the recording file is there; `scope=metadata` skips the transcript reads.
 */
export const getRecordingDetail = controller(api.calls.recordings.detail, async ({ params, query, user }) => {
  const { callId } = params;
  const userId = user!.id;
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (
      !call ||
      call.callType !== CallType.HEADLESS ||
      (call.workspaceId !== null && call.workspaceId !== user!.workspaceId)
    ) {
      throw new ContractError(404, { success: false, error: 'Recording not found' });
    }

    if (!(await callShareService.hasAtLeast(call, userId, user!.workspaceId, 'view'))) {
      throw new ContractError(403, { success: false, error: 'Access denied' });
    }

    const { scope } = query;
    if (scope === 'status') {
      const uploadedRecording = await repositories.callRecordings.findLatestUploadedByCallId(call.id).catch(() => null);
      return {
        success: true as const,
        recording: {
          hasRecording: !!uploadedRecording,
          durationMs: call.endedAt ? new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime() : null,
          recordingType: uploadedRecording?.recordingType ?? null,
          attachmentId: uploadedRecording?.attachmentId ?? null,
        },
      };
    }

    // ?scope=metadata only needs presence, not text — skip the GCS reads below.
    let transcriptContent: string | null = null;
    let identifiedTranscriptContent: string | null = null;
    let hasTranscript: boolean;
    let hasIdentifiedTranscript: boolean;
    // Admin unlink keeps the storage files, and every read below goes to storage by
    // call id, so an unlinked transcript has to be treated as absent here.
    const transcriptUnlinked = isTranscriptUnlinked(call);

    if (scope === 'metadata') {
      [hasTranscript, hasIdentifiedTranscript] = transcriptUnlinked
        ? [false, false]
        : await Promise.all([
            transcriptService.transcriptExists(call.externalId),
            transcriptService.identifiedTranscriptExists(call.externalId),
          ]);
    } else {
      if (call.transcript) {
        try {
          // Fetch transcript content from storage (handles both legacy gs:// URIs and plain paths)
          transcriptContent = await transcriptService.getTranscriptContent(call.externalId);
        } catch (fetchError) {
          logger.warn(`Failed to fetch transcript from storage: ${fetchError}`);
        }
      }

      // Fetch real-time identified transcript (written during call by the Python agent)
      if (!transcriptUnlinked) {
        try {
          identifiedTranscriptContent = await transcriptService.getIdentifiedTranscriptContent(call.externalId);
        } catch (fetchError) {
          logger.warn(`Failed to fetch identified transcript: ${fetchError}`);
        }
      }
      hasTranscript = !!transcriptContent;
      hasIdentifiedTranscript = !!identifiedTranscriptContent;
    }

    // A sealed transcript is opened in the browser (GET /calls/:callId/sealed-transcript): the
    // backend has no text for it, nor citation segments; the dashboard builds those itself.
    const transcriptSealed = !transcriptUnlinked && (await transcriptService.transcriptIsSealed(call.externalId));
    if (transcriptSealed) hasTranscript = true;

    // AI summary format, from the sealed summary's markupFormat fact: html when it has tags, else markdown.
    let aiSummaryFormat: 'markdown' | 'html' | undefined;
    if (call.aiSummary) {
      const workspaceId = call.workspaceId ?? user!.workspaceId;
      const facts = await readRowFacts('Call', call, { aiSummary: { markupFormat: derive.markupFormat } }, workspaceId);
      aiSummaryFormat = facts.aiSummary?.markupFormat === 'html' ? 'html' : 'markdown';
    }

    // Build citation segment map from the best available transcript so the
    // frontend can resolve [clf-N] tokens in the AI summary to timestamps/speakers.
    const transcriptForCitations = identifiedTranscriptContent || transcriptContent;
    let citationSegments: Array<{ n: number; timestamp: string; speaker: string; speakerId?: string; snippet: string }> = [];
    if (transcriptForCitations) {
      const segs = numberTranscriptSegments(transcriptForCitations).segments;
      // Resolve speaker→userId for avatar display. Channel participants first,
      // then fall back to workspace users (recordings are HEADLESS — no channel).
      let participantMap: Map<string, { userId: string }> = new Map();
      if (call.channelId) {
        participantMap = await buildParticipantMap(call.channelId).catch(() => new Map());
      }
      if (participantMap.size === 0 && call.workspaceId) {
        const users = await db.user.findMany({
          where: { workspaceId: call.workspaceId, leftAt: null },
          select: { id: true, name: true, displayName: true },
        });
        for (const u of users) {
          const n = (u.displayName || u.name).toLowerCase();
          if (n) participantMap.set(n, { userId: u.id });
        }
      }
      citationSegments = segs.map((s) => {
        const info = participantMap.get(s.speaker.toLowerCase());
        return {
          n: s.n,
          timestamp: s.timestamp,
          speaker: s.speaker,
          ...(info?.userId ? { speakerId: info.userId } : {}),
          snippet: s.text.slice(0, 300),
        };
      });
    }

    // Find the call message's messageId for sharing functionality
    let messageId: string | null = null;
    let conversationId: string | null = null;
    let channelId: string | null = null;
    try {
      const callMessage = await repositories.messages.findHeadMessageByCallId(callId);
      messageId = callMessage?.messageId || null;
      conversationId = callMessage?.conversationId || null;
      if (conversationId) {
        const conversation = await repositories.conversations.findById(conversationId);
        channelId = conversation?.channelId || null;
      }
    } catch (msgError) {
      logger.warn(`Failed to find message for call ${callId}: ${msgError}`);
    }

    // hasRecording is derived from the call_recordings table (single source of
    // truth — the legacy calls.recordingUrl column is frozen), same as the
    // recordings-list endpoint. Not message-attachment-based: NOTE_TAKER
    // (headless) calls never create a message/attachment for their recording.
    const uploadedRecording = await repositories.callRecordings.findLatestUploadedByCallId(call.id).catch(() => null);
    // Backward-compat: historical call rows stored the notes canvas link as
    // `notesCanvasViewAccessId`. Fall back to that key if the new one isn't
    // present so the notes tab keeps rendering for pre-migration calls.
    const callMetadata = call.metadata as Record<string, unknown> | null;
    const notesCanvasId = callMetadata?.notesCanvasId ?? callMetadata?.notesCanvasViewAccessId;

    return {
      success: true as const,
      recording: {
        id: call.id,
        externalId: call.externalId,
        title: call.title,
        status: call.status,
        createdByUserId: call.createdByUserId,
        visibility: call.visibility,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        durationMs: call.endedAt ? new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime() : null,
        hasTranscript,
        transcriptSealed,
        hasSummary: !!call.aiSummary,
        transcript: transcriptContent,
        identifiedTranscript: identifiedTranscriptContent,
        hasIdentifiedTranscript,
        aiSummary: call.aiSummary,
        aiSummaryFormat,
        labels: call.labels,
        markedItems: call.markedItems,
        summaryTemplateId: call.summaryTemplateId,
        messageId,
        conversationId,
        channelId,
        notesCanvasId: typeof notesCanvasId === 'string' ? notesCanvasId : null,
        detailedSummaryCanvasId:
          typeof callMetadata?.detailedSummaryCanvasId === 'string' ? callMetadata.detailedSummaryCanvasId : null,
        // Tri-state, not a plain boolean: `true`/`false` are recordings
        // created after this flag existed (still generating vs done);
        // `null` means the key is entirely absent from metadata (a
        // recording from before this flag existed at all) — those already
        // finished generating long ago, so the frontend treats `null` the
        // same as `true` and only treats an explicit `false` as "not ready".
        detailedSummaryReady:
          typeof callMetadata?.detailedSummaryReady === 'boolean' ? callMetadata.detailedSummaryReady : null,
        // Explicit tri-state that layers on top of detailedSummaryReady:
        // 'pending' during a live generation attempt, 'failed' when the
        // final Bull retry gave up, 'ready' on success, null on older
        // recordings that predate this field. The frontend prefers this
        // over detailedSummaryReady when present.
        detailedSummaryStatus:
          callMetadata?.detailedSummaryStatus === 'pending' ||
          callMetadata?.detailedSummaryStatus === 'ready' ||
          callMetadata?.detailedSummaryStatus === 'failed'
            ? (callMetadata.detailedSummaryStatus as 'pending' | 'ready' | 'failed')
            : null,
        linkedTicketId: typeof callMetadata?.linkedTicketId === 'string' ? callMetadata.linkedTicketId : null,
        linkedTicketMessageId:
          typeof callMetadata?.linkedTicketMessageId === 'string' ? callMetadata.linkedTicketMessageId : null,
        // Google Docs exported from this recording's summary, newest first.
        googleDocs: readRecordingGoogleDocLinks(call.metadata),
        // Which model tier produced the current summary. `null` for recordings
        // generated before this feature — the frontend treats null as "offer the
        // thinking-model upgrade" (only an explicit 'thinking' hides it).
        summaryModelUsed:
          callMetadata?.summaryModelUsed === 'fast' || callMetadata?.summaryModelUsed === 'thinking'
            ? (callMetadata.summaryModelUsed as 'fast' | 'thinking')
            : null,
        citationSegments,
        hasRecording: !!uploadedRecording,
        recordingType: uploadedRecording?.recordingType ?? null,
        attachmentId: uploadedRecording?.attachmentId ?? null,
      },
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Failed to fetch recording detail:', error);
    throw new ContractError(500, { success: false, error: 'Failed to fetch recording' });
  }
});

/** Edit a recording's title, labels, marked items or summary template (an editor action). */
async function editRecording(
  callId: string,
  input: RouteBody<typeof api.calls.recordings.update>,
  user: AuthenticatedUser,
  titleFacts?: { textIsEmpty: boolean; textLength: number },
): Promise<{ success: true; message: string }> {
  const userId = user.id;
  if (input.title !== undefined && (!titleFacts || titleFacts.textIsEmpty)) {
    throw new ContractError(400, { success: false, error: 'Title is required' });
  }
  if ((titleFacts?.textLength ?? 0) > 255) {
    throw new ContractError(400, { success: false, error: 'Title must be at most 255 characters' });
  }
  try {
    const call = await repositories.calls.findByExternalId(callId);
    if (
      !call ||
      call.callType !== CallType.HEADLESS ||
      (call.workspaceId !== null && call.workspaceId !== user.workspaceId)
    ) {
      throw new ContractError(404, { success: false, error: 'Recording not found' });
    }

    // Editing a recording's title, labels or template is an editor action.
    if (!(await callShareService.hasAtLeast(call, userId, user.workspaceId, 'edit'))) {
      throw new ContractError(403, { success: false, error: 'Access denied' });
    }

    if (input.summaryTemplateId) {
      const template = await summaryTemplateService.findAccessibleById(input.summaryTemplateId, user.workspaceId, userId);
      if (!template) throw new ContractError(400, { success: false, error: 'Invalid summary template' });
    }

    // Labels arrive as a mix of already-applied Tag ids and raw text just typed
    // in the dashboard — resolve creates a real Tag row (method=manual) for any
    // raw text, so Call.labels only ever holds Tag ids, never bare strings.
    const resolvedLabels = input.labels
      ? await noteTakerTranscriptService.resolveLabelsToTagIds(call, input.labels)
      : undefined;

    await repositories.calls.update(call.id, {
      ...(input.title ? { title: input.title } : {}),
      ...(resolvedLabels ? { labels: resolvedLabels } : {}),
      ...(input.markedItems !== undefined ? { markedItems: input.markedItems as Prisma.InputJsonValue[] } : {}),
      ...(input.summaryTemplateId !== undefined ? { summaryTemplateId: input.summaryTemplateId } : {}),
    });

    const changedFields: TranscriptDocField[] = [];
    if (input.title) changedFields.push('fileName');
    if (resolvedLabels) changedFields.push('labels');
    void queueTranscriptFieldsUpdate(call, changedFields);

    // For headless recordings, update the system message content
    if (input.title) {
      try {
        const callMessage = await repositories.messages.findHeadMessageByCallId(callId);
        if (callMessage) {
          await repositories.messages.update(callMessage.messageId, {
            content: await recordingSavedContent(input.title, user.workspaceId),
            metadata: {
              ...((callMessage.metadata as Record<string, unknown>) || {}),
              operation: 'call_ended',
              messageSubtype: 'call_ended',
            },
          });
          logger.info(`Updated message content for headless recording: ${callId}`);
        }
      } catch (messageError) {
        // Don't fail the request if message update fails
        logger.error('Failed to update message for headless recording:', messageError);
      }
    }

    return { success: true, message: 'Recording updated' };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Failed to update recording title:', error);
    throw new ContractError(500, { success: false, error: 'Failed to update recording' });
  }
}

/** A headless recording's message text, `Recording Saved: <title>`: the title is an UnreadableString, so the line is composed. */
async function recordingSavedContent(title: UnreadableString, workspaceId: string): Promise<UnreadableString> {
  const result = await composeSafe({ template: joinTextTemplate, inputs: { parts: ['Recording Saved: ', { sealed: title }] } }, { workspaceId });
  if (result.unchanged) throw new Error('recording saved message: compose returned unchanged without a current value');
  return result.value;
}

/** POST /calls/recordings/:callId/update: edit a recording. */
export const updateRecording = controller(
  api.calls.recordings.update,
  { invalidRequest: firstIssue },
  ({ params, body, derived, user }) => editRecording(params.callId, body, user!, derived?.fields.title),
);
