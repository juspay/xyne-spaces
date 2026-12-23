/**
 * Y-Sweet Utilities
 *
 * Common utilities for Y-Sweet document operations.
 */

import type { ClientToken } from '@y-sweet/sdk';
import * as Y from 'yjs';
import { getServerEditor, YSWEET_XML_FRAGMENT } from '@xyne/transform/utils/canvas';
import { config } from '@/config/env.js';
import { SERVICE_ASSERTION_HEADER, signServiceAssertion } from '@/claw/serviceAuth.js';
import { logger } from '@/utils/logger.js';
import { prepareYSweetDocKey } from '@/services/ysweetDocKeys.js';
import type { BlockNoteBlock } from '@/types/blockNoteTypes.js';

export { getServerEditor, YSWEET_XML_FRAGMENT };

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

/** Proves to y-sweet that the backend is calling: signed for this one request, and the old token while it is set. */
function authHeaders(method: string, url: string): Record<string, string> {
  const { pathname, search } = new URL(url);
  const assertion = signServiceAssertion('xyne-ysweet', method, `${pathname}${search}`);
  return {
    ...(assertion ? { [SERVICE_ASSERTION_HEADER]: assertion } : {}),
    // TODO: remove with Y_SWEET_SERVER_TOKEN once every y-sweet checks assertions.
    ...(config.ysweet.serverToken ? { Authorization: `Bearer ${config.ysweet.serverToken}` } : {}),
  };
}

type YSweetRequest = { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: RequestInit['body'] };

async function ysweetRequest(url: string, path: string, init: YSweetRequest): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { ...init.headers, ...authHeaders(init.method, url) } });
  if (!res.ok) {
    throw new YSweetHttpError(res.status, path);
  }
  return res;
}

async function ysweetJson<T>(base: string, path: string, docId: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await ysweetRequest(withDocId(base, path, docId), path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return (await res.json()) as T;
}

/** Closes y-sweet sockets of revoked auth sessions (`sids`) or of whole docs (`docIds`), and refuses their tickets. */
export async function ysweetCloseSessions(sids: string[], docIds: string[] = []): Promise<void> {
  await ysweetRequest(`${config.ysweet.url.replace(/\/$/, '')}/internal/close-sessions`, 'internal/close-sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sids, docIds }),
  });
}

/**
 * The doc's store key, sealed to y-sweet, on every call that can load the doc: y-sweet never asks
 * the backend for keys. Fails the call without it: y-sweet would refuse every save of a doc it
 * loads keyless, losing the edits. Never log the header.
 */
async function docKeyHeaders(docId: string): Promise<Record<string, string>> {
  const docKey = await prepareYSweetDocKey(docId);
  return docKey ? { 'x-ysweet-doc-key': Buffer.from(JSON.stringify(docKey)).toString('base64') } : {};
}

/** A single-use ticket for the browser's socket; y-sweet makes the doc on first open. */
export async function ysweetGetClientToken(docId: string, auth: YSweetAuthRequest): Promise<ClientToken> {
  return ysweetJson<ClientToken>(config.ysweet.url, `doc/${encodeURIComponent(docId)}/auth`, docId, auth, await docKeyHeaders(docId));
}

function docUrl(docId: string, path: string): string {
  return withDocId(`${config.ysweet.url.replace(/\/$/, '')}/d/${encodeURIComponent(docId)}`, path, docId);
}

/** The whole doc as one Yjs v1 update (empty for a new doc). Keyed canvases: letters stay cipher. */
export async function ysweetGetAsUpdate(docId: string): Promise<Uint8Array> {
  const res = await ysweetRequest(docUrl(docId, 'as-update'), 'as-update', {
    method: 'GET',
    headers: await docKeyHeaders(docId),
  });
  return new Uint8Array(await res.arrayBuffer());
}

export async function ysweetUpdateDoc(docId: string, update: Uint8Array): Promise<void> {
  await ysweetRequest(docUrl(docId, 'update'), 'update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', ...(await docKeyHeaders(docId)) },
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
export async function readFromYSweetStrict(canvasId: string): Promise<BlockNoteBlock[]> {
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
export async function readFromYSweet(canvasId: string): Promise<BlockNoteBlock[]> {
  try {
    return await readFromYSweetStrict(canvasId);
  } catch (error) {
    logger.error('[YSweetUtils] Failed to read from Y-Sweet:', error);
    return [];
  }
}
