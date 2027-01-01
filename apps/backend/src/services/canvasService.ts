/**
 * Canvas Service - BlockNote conversion and canvas lookups
 */

import { DatabaseClient } from '@/database/client';
import { DocType } from '@xyne/shared';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { blocksToMarkdown, restoreCustomBlocks, withServerEditor } from '@xyne/transform/utils/canvas';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';
import { toJsonSafeValue } from './jsonSafe';
// Y-Sweet XML fragment name used by the frontend collaborative editor
export const YSWEET_XML_FRAGMENT = 'document-store';

/**
 * Convert markdown to BlockNote JSON format
 */
export async function convertMarkdownToBlockNote(
  markdown: string,
  existingBlocks: unknown[] = [],
): Promise<BlockNoteBlock[]> {
  try {
    const parsed = await withServerEditor(editor => editor.tryParseMarkdownToBlocks(markdown));
    const restored = restoreCustomBlocks(parsed as never, existingBlocks as never);
    return toJsonSafeValue(restored) as BlockNoteBlock[];
  } catch (error) {
    logger.error('[CanvasService] Error converting markdown to BlockNote:', error);
    return [];
  }
}

/**
 * Generate the shareable canvas URL from the canonical canvas id. When
 * workspaceId is provided, the URL is workspace-scoped
 * (`/{workspaceId}/chat/canvas/{canvasId}`); otherwise it falls back to the
 * unscoped form.
 */
export function getCanvasUrl(canvasId: string, workspaceId?: string): string {
  const frontendUrl = config.frontendUrl;
  const path = workspaceId ? `/${workspaceId}/chat/canvas/${canvasId}` : `/chat/canvas/${canvasId}`;
  return `${frontendUrl}${path}`;
}

/**
 * Workspace-scoped canvas deep link on the app's own origin (FRONTEND_URL), so
 * the dashboard's same-origin check can open it as an overlay. The workspace
 * prefix is required — the bare `/chat/canvas/:id` route 404s on a hard load.
 *
 * Ticket links (`/chat/:channelId?tab=tickets...`) still build inline on
 * `config.slackFrontendUrl` — deliberately left alone here; moving them onto
 * FRONTEND_URL is its own pass.
 */
export function buildWorkspaceCanvasUrl(workspaceId: string, canvasId: string): string {
  const frontendUrl = (config.frontendUrl).replace(/\/+$/, '');
  return `${frontendUrl}/${workspaceId}/chat/canvas/${canvasId}`;
}

/**
 * Convert BlockNote JSON content to Markdown
 * @param blocks - BlockNote JSON blocks (from canvas.content)
 * @returns Markdown string
 */
export async function convertBlockNoteToMarkdown(blocks: unknown[]): Promise<string> {
  try {
    return await blocksToMarkdown(blocks);
  } catch (error) {
    logger.error('[CanvasService] Failed to convert BlockNote to Markdown:', error);
    throw new Error('Failed to convert canvas content to Markdown');
  }
}

/**
 * Get canvas by canonical id.
 *
 * Backward-compat: pre-XYNE-17290 callers stored the viewAccessId or
 * editAccessId in URLs and JSON metadata blobs, and some in-flight clients
 * may still pass those. If the canonical id lookup misses, fall back to
 * matching the legacy capability-id columns and return the canonical row.
 * This does NOT reintroduce the capability-URL edit gate — resolving via
 * editAccessId here only affects lookup, not authorization.
 */
export async function getCanvasById(canvasId: string) {
  const prisma = DatabaseClient.getInstance();
  const select = {
    id: true,
    workspaceId: true,
    title: true,
    content: true,
    isCollaborative: true,
    metadata: true,
    createdBy: true,
    createdAt: true,
  } as const;
  // a sheet has no BlockNote content: its readers and writers see no canvas.
  const notSheet = { docType: { not: DocType.Sheet } };
  const canvas = await prisma.canvas.findUnique({
    where: { id: canvasId, ...notSheet },
    select,
  });
  if (canvas) return canvas;
  return prisma.canvas.findFirst({
    where: {
      OR: [{ viewAccessId: canvasId }, { editAccessId: canvasId }],
      ...notSheet,
    },
    select,
  });
}

/**
 * Find an existing detailed summary canvas for a call.
 */
export async function findExistingDetailedSummaryCanvas(
  callId: string
): Promise<{ canvasId: string; version: number } | null> {
  try {
    const prisma = DatabaseClient.getInstance();

    const existingCanvas = await prisma.canvas.findFirst({
      where: {
        AND: [
          {
            metadata: {
              path: ['source'],
              equals: 'call_detailed_summary',
            },
          },
          {
            metadata: {
              path: ['callId'],
              equals: callId,
            },
          },
        ],
      },
      select: {
        id: true,
        metadata: true,
      },
    });

    if (existingCanvas) {
      const metadata = existingCanvas.metadata as Record<string, any> | null;
      const version = typeof metadata?.version === 'number' ? metadata.version : 1;
      return {
        canvasId: existingCanvas.id,
        version,
      };
    }

    return null;
  } catch (error) {
    logger.error('[CanvasService] Error finding existing detailed summary canvas:', error);
    return null;
  }
}
