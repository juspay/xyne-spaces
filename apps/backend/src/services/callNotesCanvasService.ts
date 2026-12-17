import type { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { CanvasRole } from '@xyne/shared';
import { joinTextTemplate } from '@xyne/spec';
import { db } from '@/database/client';
import { resolveCanvasConnectId } from '@/database/connectGroup';
import { repositories } from '@/database/repositories';
import { canvasAuthService } from '@/services/canvasAuthService';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { convertBlockNoteToMarkdown } from '@/services/canvasService';
import { acquireLock, releaseLock } from '@/utils/distributedLock';
import { keyNewCanvas, readCanvasContent } from '@/utils/canvasContentWriter.js';
import type { CanvasRef } from '@/services/encryption';
import { logger } from '@/utils/logger';
import type { DbCall } from '@/database/db';

const NOTES_CANVAS_KEY = 'notesCanvasId';
// Keeps a long-running series' notes from crowding out the transcript in the summary prompt.
const MAX_NOTES_CONTEXT_CHARS = 20_000;

type NotesCall = Pick<DbCall, 'id' | 'recurringSeriesId'>;

function toMetadataObject(metadata: Prisma.JsonValue | null | undefined): Record<string, unknown> {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};
}

/**
 * Collaborative notes canvas for live calls. A recurring series shares one canvas
 * across every occurrence (id on RecurringCallSeries.metadata); any other call owns
 * its own (id on Call.metadata, the same key recordings use).
 */
class CallNotesCanvasService {
  /** Metadata of the record that owns the notes canvas: the series, or the call itself. */
  private async loadOwnerMetadata(call: NotesCall): Promise<Record<string, unknown>> {
    const owner = call.recurringSeriesId
      ? await repositories.recurringCallSeries.findById(call.recurringSeriesId)
      : await repositories.calls.findById(call.id);
    return toMetadataObject(owner?.metadata);
  }

  async resolveNotesCanvasId(call: NotesCall): Promise<string | null> {
    const canvasId = (await this.loadOwnerMetadata(call))[NOTES_CANVAS_KEY];
    return typeof canvasId === 'string' && canvasId ? canvasId : null;
  }

  async getOrCreate(
    call: NotesCall & Pick<DbCall, 'externalId' | 'workspaceId' | 'channelId' | 'title'>,
    userId: string,
  ): Promise<string> {
    // Serialize get-or-create so participants opening Notes at the same time share one canvas.
    const lockKey = `call-notes-canvas:${call.recurringSeriesId ?? call.id}`;

    const lock = await acquireLock(lockKey, { ttlSeconds: 30, waitTimeoutMs: 10_000, retryDelayMs: 100 });
    if (!lock) throw new Error(`Timed out waiting for notes canvas lock: ${lockKey}`);

    let canvasId: string;
    try {
      const metadata = await this.loadOwnerMetadata(call);
      const existing = metadata[NOTES_CANVAS_KEY];
      if (typeof existing === 'string' && existing) {
        canvasId = existing;
      } else {
        canvasId = uuidv4();
        // The call title is sealed: "Notes: <title>" is composed, "Call Notes" when there is none.
        const title = call.title
          ? await composeSafe(
              {
                template: joinTextTemplate,
                inputs: { parts: ['Notes: ', { sealed: call.title }] },
              },
              { workspaceId: call.workspaceId },
            )
          : null;
        await canvasAuthService.createCanvasForUser(canvasId, userId, {
          title: title && !title.unchanged ? title.value : 'Call Notes',
          metadata: {
            source: 'call_notes',
            callId: call.externalId,
            isRecording: false,
            ...(call.recurringSeriesId && { recurringSeriesId: call.recurringSeriesId }),
          },
        });
        // keyed now, so the first open needs no migration; if this fails, the first editor's open migrates it.
        await keyNewCanvas(canvasId, { emptyRow: true });

        const nextMetadata = { ...metadata, [NOTES_CANVAS_KEY]: canvasId };
        if (call.recurringSeriesId) {
          await repositories.recurringCallSeries.update(call.recurringSeriesId, { metadata: nextMetadata });
        } else {
          await repositories.calls.update(call.id, { metadata: nextMetadata });
        }
      }
    } finally {
      await releaseLock(lock);
    }

    // Slack Connect: stamp these EDITOR rows with the canvas's connectId (this write site is not
    // covered by a canvas create-site stamp). Without it, both rows are NULL and vanish once
    // connect_query_enabled_canvas flips on (queries.canvasParticipants → where('connectId')),
    // dropping the channel-wide edit grant. NULL when the canvas predates backfill (matches the
    // canvas row, which also still queries by canvasId).
    const canvasConnectId = await resolveCanvasConnectId(db, canvasId);

    // Channel members edit through the channel share; invitees outside the channel get a direct share.
    await db.canvasParticipant.createMany({
      data: [
        { id: uuidv4(), canvasId, canvasConnectId, workspaceId: call.workspaceId, userId, role: CanvasRole.EDITOR },
        ...(call.channelId
          ? [{ id: uuidv4(), canvasId, canvasConnectId, workspaceId: call.workspaceId, channelId: call.channelId, role: CanvasRole.EDITOR }]
          : []),
      ],
      skipDuplicates: true,
    });

    return canvasId;
  }

  /**
   * Notes canvas content for the summary prompt: Markdown, or for a keyed canvas a ref the egress
   * proxy fills in (same tail cut). null when there is none.
 */
  async getNotesMarkdown(
    call: NotesCall & Pick<DbCall, 'externalId' | 'createdByUserId'>,
  ): Promise<{ markdown: string } | { ref: CanvasRef } | null> {
    try {
      const canvasId = await this.resolveNotesCanvasId(call);
      if (!canvasId) return null;

      const canvas = await db.canvas.findUnique({
        where: { id: canvasId },
        select: { id: true, workspaceId: true, content: true, isCollaborative: true },
      });
      if (!canvas) return null;
      const content = await readCanvasContent(canvas);
      if (content.encrypted) {
        return {
          ref: { canvasId, workspaceId: canvas.workspaceId, content: content.blob, maxChars: MAX_NOTES_CONTEXT_CHARS, keep: 'tail', encode: 'json' },
        };
      }
      const blocks = content.blocks;
      if (blocks.length === 0) return null;

      const markdown = (await convertBlockNoteToMarkdown(blocks)).trim();
      if (markdown.length <= MAX_NOTES_CONTEXT_CHARS) return markdown ? { markdown } : null;

      // Series notes accumulate over time; keep the most recent part, starting at a line boundary.
      const tail = markdown.slice(-MAX_NOTES_CONTEXT_CHARS);
      return { markdown: tail.slice(tail.indexOf('\n') + 1) };
    } catch (error) {
      logger.warn(`[${call.externalId}] call_notes_context_unavailable`, {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}

export const callNotesCanvasService = new CallNotesCanvasService();
