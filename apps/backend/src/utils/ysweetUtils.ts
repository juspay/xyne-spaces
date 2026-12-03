/**
 * Y-Sweet Utilities
 *
 * Common utilities for Y-Sweet document operations.
 */

import type { ClientToken } from '@y-sweet/sdk';
import * as Y from 'yjs';
import { ServerBlockNoteEditor } from '@blocknote/server-util';
import {
  BlockNoteSchema,
  createStyleSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from '@blocknote/core';
import { mentionServerSpec, whiteboardServerSpec } from 'blocknote-layout-server-utils';
import { config } from '@/config/env.js';
import { logger } from '@/utils/logger.js';
import { prepareYSweetDocKey } from '@/services/ysweetDocKeys.js';
import { citationServerSpec } from '@/utils/canvasCitationSpec.js';
import {
  diagramServerSpec,
  embedServerSpec,
  mathBlockServerSpec,
  mathInlineServerSpec,
} from '@/utils/canvasCustomBlockServerSpecs.js';
import type { BlockNoteBlock } from '@/types/blockNoteTypes.js';

const canvasCommentThreadStyleSpec = createStyleSpec(
  {
    type: 'canvasCommentThread',
    propSchema: 'string',
  },
  {
    render: () => {
      const doc = (globalThis as unknown as {
        document?: { createElement: (tagName: string) => unknown };
      }).document;
      const span = doc?.createElement('span') ?? {};
      return {
        dom: span,
        contentDOM: span,
      } as never;
    },
    parse: element =>
      (element as unknown as { getAttribute?: (name: string) => string | null }).getAttribute?.(
        'data-canvas-comment-thread-id',
      ) ?? undefined,
  },
);

const canvasTicketStyleSpec = createStyleSpec(
  {
    type: 'canvasTicket',
    propSchema: 'string',
  },
  {
    render: () => {
      const doc = (globalThis as unknown as {
        document?: { createElement: (tagName: string) => unknown };
      }).document;
      const span = doc?.createElement('span') ?? {};
      return {
        dom: span,
        contentDOM: span,
      } as never;
    },
    parse: element =>
      (element as unknown as { getAttribute?: (name: string) => string | null }).getAttribute?.(
        'data-canvas-ticket-id',
      ) ?? undefined,
    runsBefore: [
      'bold',
      'italic',
      'underline',
      'strike',
      'code',
      'textColor',
      'backgroundColor',
      'canvasCommentThread',
    ],
  },
);

function createServerSchema() {
  return BlockNoteSchema.create({
    // The canvas schema's own blocks, for the same reason as the inline specs
    // below: a type missing here is dropped coming out of Y-Sweet and throws
    // going in, so one diagram would cost the whole document.
    blockSpecs: {
      ...defaultBlockSpecs,
      whiteboard: whiteboardServerSpec,
      diagram: diagramServerSpec,
      mathBlock: mathBlockServerSpec,
      embed: embedServerSpec,
    },
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      mention: mentionServerSpec,
      // Register "citation" so blocksToYDoc/blocksToYXmlFragment preserve the
      // call-summary citation chips into Y-Sweet instead of silently dropping them.
      citation: citationServerSpec,
      math: mathInlineServerSpec,
    },
    styleSpecs: {
      ...defaultStyleSpecs,
      canvasCommentThread: canvasCommentThreadStyleSpec,
      canvasTicket: canvasTicketStyleSpec,
    },
  });
}

function createServerEditor() {
  return ServerBlockNoteEditor.create({ schema: createServerSchema() });
}
type ServerEditor = ReturnType<typeof createServerEditor>;

let sharedServerEditor: ServerEditor | null = null;
export function getServerEditor(): ServerEditor {
  if (!sharedServerEditor) {
    sharedServerEditor = createServerEditor();
  }
  return sharedServerEditor;
}

/**
 * Y-Sweet XML fragment name used by the frontend collaborative editor
 */
export const YSWEET_XML_FRAGMENT = 'document-store';

export class YSweetHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly path: string,
  ) {
    super(`y-sweet ${path} responded ${status}`);
    this.name = 'YSweetHttpError';
  }
}

export interface YSweetAuthRequest {
  authorization: 'full' | 'read-only';
  userId: string;
  /** The browser's auth session, so `/internal/close-sessions` can close its socket. */
  sid?: string;
}

function withDocId(base: string, path: string, docId: string): string {
  return `${base.replace(/\/$/, '')}/${path}?docId=${encodeURIComponent(docId)}&z=${Date.now().toString(36)}`;
}

async function ysweetRequest(url: string, path: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new YSweetHttpError(res.status, path);
  }
  return res;
}

function serverTokenHeaders(): Record<string, string> {
  return config.ysweet.serverToken ? { Authorization: `Bearer ${config.ysweet.serverToken}` } : {};
}

async function ysweetJson<T>(base: string, path: string, docId: string, body: unknown): Promise<T> {
  const res = await ysweetRequest(withDocId(base, path, docId), path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...serverTokenHeaders() },
    body: JSON.stringify(body),
  });
  return (await res.json()) as T;
}

/** Closes y-sweet sockets of revoked auth sessions (`sids`) or of whole docs (`docIds`), and refuses their tickets. */
export async function ysweetCloseSessions(sids: string[], docIds: string[] = []): Promise<void> {
  await ysweetRequest(`${config.ysweet.url.replace(/\/$/, '')}/internal/close-sessions`, 'internal/close-sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...serverTokenHeaders() },
    body: JSON.stringify({ sids, docIds }),
  });
}

/** Before y-sweet loads a doc it has to have the doc's store key (until no `enc-v` object is left). */
async function prepareDocKey(docId: string): Promise<void> {
  try {
    await prepareYSweetDocKey(docId);
  } catch (error) {
    // An already loaded doc needs no key; one that is not loaded fails in y-sweet instead.
    // 503: canvas doc keys are not configured in the encryption service (y-sweet still on CSEK).
    const status = (error as { status?: number }).status;
    logger[status === 503 ? 'debug' : 'warn']('[YSweet] Could not prepare the doc key', {
      docId,
      status,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** A single-use ticket for the browser's socket; y-sweet makes the doc on first open. */
export async function ysweetGetClientToken(docId: string, auth: YSweetAuthRequest): Promise<ClientToken> {
  await prepareDocKey(docId);
  return ysweetJson<ClientToken>(config.ysweet.url, `doc/${encodeURIComponent(docId)}/auth`, docId, { ...auth, ticket: true });
}

function docUrl(docId: string, path: string): string {
  return withDocId(`${config.ysweet.url.replace(/\/$/, '')}/d/${encodeURIComponent(docId)}`, path, docId);
}

/** The whole doc as one Yjs v1 update (empty for a new doc). Keyed canvases: letters stay cipher. */
export async function ysweetGetAsUpdate(docId: string): Promise<Uint8Array> {
  await prepareDocKey(docId);
  const res = await ysweetRequest(docUrl(docId, 'as-update'), 'as-update', { method: 'GET', headers: serverTokenHeaders() });
  return new Uint8Array(await res.arrayBuffer());
}

export async function ysweetUpdateDoc(docId: string, update: Uint8Array): Promise<void> {
  await ysweetRequest(docUrl(docId, 'update'), 'update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...serverTokenHeaders() },
    body: update,
  });
}

/**
 * The canvas as it stands, with a failed read told apart from an empty canvas.
 *
 * readFromYSweet answers `[]` for both, which is harmless when the answer is
 * only being read and destructive when it is being written back: a write that
 * restores what markdown cannot carry — a whiteboard's drawing — would take an
 * unreachable Y-Sweet as "there was nothing here" and commit the document
 * without it.
 */
// TODO: drop `_userId` once every caller has moved off it.
export async function readFromYSweetStrict(canvasId: string, _userId?: string): Promise<BlockNoteBlock[]> {
  const ysweetUrl = config.ysweet.url;
  if (!ysweetUrl) {
    logger.warn('[YSweetUtils] Y-Sweet URL not configured, returning empty content');
    return [];
  }

  const existingUpdate = await ysweetGetAsUpdate(canvasId);

  if (!existingUpdate || existingUpdate.length === 0) {
    logger.debug(`[YSweetUtils] No existing Y-Sweet state for canvas ${canvasId}`);
    return [];
  }

  // Create a new Y.Doc and apply the existing state
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, existingUpdate);

  // Convert Y.Doc back to BlockNote blocks using ServerBlockNoteEditor
  const editor = getServerEditor();
  const blocks = editor.yDocToBlocks(ydoc, YSWEET_XML_FRAGMENT);

  logger.info(
    `[YSweetUtils] Successfully read ${blocks.length} blocks from Y-Sweet for canvas ${canvasId}`
  );
  return blocks as BlockNoteBlock[];
}

/** The same read, with a failure reported as an empty canvas. */
export async function readFromYSweet(canvasId: string, _userId?: string): Promise<BlockNoteBlock[]> {
  try {
    return await readFromYSweetStrict(canvasId);
  } catch (error) {
    logger.error('[YSweetUtils] Failed to read from Y-Sweet:', error);
    return [];
  }
}

/** @deprecated Use writeCanvasContent. Kept until every caller has moved; writes go through it already. */
export async function initializeYSweetDoc(canvasId: string, blocks: BlockNoteBlock[], _userId?: string): Promise<boolean> {
  // Dynamic: canvasContentWriter imports this module.
  const { writeCanvasContent } = await import('@/utils/canvasContentWriter.js');
  return Boolean(await writeCanvasContent(canvasId, blocks));
}

/** @deprecated Use writeCanvasContent. */
export const syncToYSweet = initializeYSweetDoc;
