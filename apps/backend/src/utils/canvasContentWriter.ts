import * as Y from 'yjs';
import { isEncryptedBlob, stateHash, type CanvasBlob, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import type { ReadonlyJSONValue } from '@rocicorp/zero';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { acquireLock, releaseLock } from '@/utils/distributedLock';
import { AppError } from '@/middleware/errorHandler';
import { getEncryptionProvider, type CanvasBlobEnvelope } from '@/services/encryption';
import { isCanvasRevConflict, resolveYSweetDocWorkspaceId, writeCanvasRowContent } from '@/bypassAcl/ysweetServices';
import { db } from '@/database/client';
import { createYSweetDocKey } from '@/services/ysweetDocKeys';
import { canvasContentRev, isCanvasContentKeyed, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import {
  getServerEditor,
  readFromYSweet,
  readFromYSweetStrict,
  YSWEET_XML_FRAGMENT,
  ysweetGetAsUpdate,
  ysweetUpdateDoc,
} from '@/utils/ysweetUtils';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';

/**
 * A writer's view of the row: its workspace, the DB JSON (for `rev`) and whether it has its key.
 * A plain query under the caller's Canvas ACL: a reader or writer that reaches it can see the
 * canvas (its access check read the same row).
 */
export function readCanvasRowForWrite(canvasId: string) {
  return db.canvas.findUnique({
    where: { id: canvasId },
    select: { workspaceId: true, content: true, isCollaborative: true, _count: { select: { versions: true } } },
  });
}

/**
 * A new canvas key needs the org: Enc makes the workspace canvas DEK under it when it is missing.
 * A plain query under the caller's Workspace ACL (guests are denied workspaces; a caller with no
 * context reads unscoped until enforcement).
 */
export async function canvasKeyOrgId(workspaceId: string): Promise<string> {
  const orgId = (await db.workspace.findUnique({ where: { id: workspaceId }, select: { orgId: true } }))?.orgId ?? null;
  if (!orgId) throw new Error(`No org for workspace ${workspaceId}: cannot make its canvas key`);
  return orgId;
}

/** A new canvas's key, as an empty blob in the row: the row alone says it is keyed. Content comes later. */
export async function createCanvasContentKey(canvasId: string, workspaceId: string): Promise<boolean> {
  return (await writeCanvasContent(canvasId, [], { workspaceId })) !== null;
}

/**
 * Every server canvas insert calls this for a brand-new id: the store key in one call, and with
 * `emptyRow` (content comes later) the content key too; a creator that writes content right away
 * gets its content key from that write. Never for an existing id: a new store key would not match
 * the doc's object. Best-effort: on failure the later calls look the keys up as before.
 */
export async function keyNewCanvas(canvasId: string, opts: { workspaceId?: string; emptyRow?: boolean } = {}): Promise<void> {
  const workspaceId = opts.workspaceId ?? (await resolveYSweetDocWorkspaceId(canvasId)) ?? undefined;
  await createYSweetDocKey(canvasId, workspaceId);
  if (opts.emptyRow && config.ysweet.contentEncryption && workspaceId) await createCanvasContentKey(canvasId, workspaceId);
}

export type WrittenCanvas = {
  /** What the DB JSON now holds: the blob of a keyed canvas, plain blocks of a legacy one. */
  content: CanvasBlobEnvelope | BlockNoteBlock[];
  /** the rev `content` was built on; a `dbWrite: false` caller writes with it. */
  baseRev: number;
};

/**
 * replaces the doc with `blocks` the backend built from its own data, in Y-Sweet and in
 * the DB JSON. A keyed canvas gets only Enc ciphertext; a new empty doc gets its key here while
 * CANVAS_CONTENT_ENCRYPTION_ENABLED. `null` on failure, logged.
 */
/**
 * One server write of a canvas at a time: each replaces the whole doc from what it read, so two at once would
 * drop one. Read the row inside `fn`. Redis down: no lock (the helper fails open), the rev check still applies.
 */
export async function withCanvasWriteLock<T>(canvasId: string, fn: () => Promise<T>): Promise<T> {
  const lock = await acquireLock(`lock:canvas-write:${canvasId}`, { ttlSeconds: 30, waitTimeoutMs: 5000, retryDelayMs: 100 });
  if (!lock) throw new AppError('The canvas is busy; try again', 409, 'CANVAS_REV_CONFLICT');
  try {
    return await fn();
  } finally {
    await releaseLock(lock);
  }
}

export async function writeCanvasContent(
  canvasId: string,
  blocks: BlockNoteBlock[],
  /** `dbWrite: false`: the caller stores `content`: with a new row, or on `baseRev` in its transaction. */
  /** `locked`: the caller holds withCanvasWriteLock (it commits the DB write itself, inside it). */
  /** `newCanvas`: canvas.create, which checked that no row has this id: a doc left by its failed try is replaced. */
  opts: { dbWrite?: boolean; workspaceId?: string; locked?: boolean; newCanvas?: boolean } = {},
): Promise<WrittenCanvas | null> {
  try {
    if (!config.ysweet.url) {
      logger.warn('[CanvasContentWriter] Y-Sweet URL not configured, skipping canvas write');
      return null;
    }
    // a newer DB write between our read and write makes us rebuild on the fresh state.
    const keying = { create: false };
    for (let attempt = 1; ; attempt++) {
      try {
        const once = () => writeOnce(canvasId, blocks, opts, keying);
        return await (opts.locked ? once() : withCanvasWriteLock(canvasId, once));
      } catch (error) {
        if (!isCanvasRevConflict(error) || attempt === 3) throw error;
      }
    }
  } catch (error) {
    logger.error(`[CanvasContentWriter] Failed to write canvas ${canvasId}:`, error);
    return null;
  }
}

export function isEmptyDoc(state: Uint8Array): boolean {
  const doc = new Y.Doc();
  if (state.length > 0) Y.applyUpdate(doc, state);
  const sv = Y.encodeStateVector(doc);
  return sv.length === 1 && sv[0] === 0;
}

/** A sealed head blob into the canvas's Y-Sweet doc, only while that doc is empty; a doc with items is left as is. */
export async function writeSealedCanvasContent(canvasId: string, blob: CanvasBlob, opts: { workspaceId: string }): Promise<void> {
  await withCanvasWriteLock(canvasId, async () => {
    const state = await ysweetGetAsUpdate(canvasId);
    if (!isEmptyDoc(state)) return;
    const { update } = await getEncryptionProvider().composeCanvas({
      workspaceId: opts.workspaceId,
      canvasId,
      template: 'canvasSealedMarkdown',
      inputs: { content: blob, doc: Buffer.from(state).toString('base64') },
    });
    await ysweetUpdateDoc(canvasId, update);
  });
}

/** Plain blocks into an empty doc, as writeCanvasContent (which also keys it while the flag is on). */
export async function writeCanvasContentIfEmpty(canvasId: string, blocks: BlockNoteBlock[]): Promise<void> {
  await withCanvasWriteLock(canvasId, async () => {
    if (!isEmptyDoc(await ysweetGetAsUpdate(canvasId))) return;
    await writeCanvasContent(canvasId, blocks, { locked: true });
  });
}

export function docOf(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  if (state.length > 0) Y.applyUpdate(doc, state);
  return doc;
}

/** The Yjs v1 change that replaces the body of `state` with `blocks`; other shared types (the applied map) stay. */
export function replaceBodyDiff(state: Uint8Array, blocks: BlockNoteBlock[]): Uint8Array {
  const doc = docOf(state);
  const sv = Y.encodeStateVector(doc);
  const fragment = doc.getXmlFragment(YSWEET_XML_FRAGMENT);
  doc.transact(() => {
    fragment.delete(0, fragment.length);
    // [] would leave an empty <blockgroup>: a new canvas's doc stays empty, so the copy fill can write it.
    if (blocks.length > 0) getServerEditor().blocksToYXmlFragment(blocks as never, fragment);
  });
  // a diff, so Enc remaps only this write's client ids.
  return Y.encodeStateAsUpdate(doc, sv);
}

/** Items the state vector covers that are still alive: the pre-migration (plaintext) items. Same as the browser's. */
export function liveItemsBelow(doc: Y.Doc, sv: Uint8Array): Y.Item[] {
  const below = Y.decodeStateVector(sv);
  const live: Y.Item[] = [];
  doc.store.clients.forEach((structs, client) => {
    const end = below.get(client) ?? 0;
    for (const s of structs) {
      if (s.id.clock >= end) break;
      if (s instanceof Y.Item && !s.deleted) live.push(s);
    }
  });
  return live;
}

/**
 * M1: fresh items for the whole doc `state` (a copy of its body, or `blocks`) and every older item deleted, in one
 * transaction: Yjs items are immutable, so a copy is the only way to new ones.
 */
export function rebuildDocDiff(state: Uint8Array, blocks?: BlockNoteBlock[]): Uint8Array {
  const doc = docOf(state);
  const sv = Y.encodeStateVector(doc);
  doc.transact(tr => {
    const fragment = doc.getXmlFragment(YSWEET_XML_FRAGMENT);
    const fresh = blocks ? null : (fragment.toArray().map(node => node.clone()) as (Y.XmlElement | Y.XmlText)[]);
    fragment.delete(0, fragment.length);
    if (fresh) fragment.insert(0, fresh);
    else getServerEditor().blocksToYXmlFragment(blocks as never, fragment);
    for (const item of liveItemsBelow(doc, sv)) item.delete(tr);
  });
  return Y.encodeStateAsUpdate(doc, sv);
}

async function writeOnce(
  canvasId: string,
  blocks: BlockNoteBlock[],
  opts: { dbWrite?: boolean; workspaceId?: string; newCanvas?: boolean },
  keying: { create: boolean },
): Promise<WrittenCanvas> {
  const row = await readCanvasRowForWrite(canvasId);
  if (!row && opts.dbWrite !== false) throw new Error(`Canvas ${canvasId} has no row`);
  // as claw-auth: the browser that wrote the marker finishes the migration first.
  if (row && isCanvasMigrating(row.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
  const workspaceId = opts.workspaceId ?? row?.workspaceId;
  if (!workspaceId) throw new Error(`Canvas ${canvasId} has no workspace`);
  const keyed = row ? isCanvasContentKeyed(row) : false;

  const state = await ysweetGetAsUpdate(canvasId);
  const empty = isEmptyDoc(state);
  // no row: a new canvas. A doc with items is another canvas's (a deleted one, or an id reused).
  if (!row && !empty && !opts.newCanvas) throw new Error(`Canvas ${canvasId} has no row but its Y-Sweet doc has items`);
  // only a canvas with no versions gets its key here; versions are re-sealed only in the browser.
  // A retry after a create keeps it: the doc may already hold this key's items. The same key comes back.
  // TODO: non-collaborative canvases move to y-sweet with the DB-to-GCS migration.
  const create = keying.create || (config.ysweet.contentEncryption && !keyed && row?.isCollaborative !== false && (empty || !row) && !row?._count.versions);
  keying.create = create;
  const enc = getEncryptionProvider();
  if (create) await enc.provisionEntity({ entityId: workspaceId, orgId: await canvasKeyOrgId(workspaceId), entityType: 'WORKSPACE_CANVAS', canvasId });

  const baseRev = canvasContentRev(row?.content);
  let written: WrittenCanvas;
  // a canvas without a key never waits on Enc.
  if (keyed || create) {
    const { content, update } = await enc.composeCanvas({
      workspaceId,
      canvasId,
      template: 'canvasPlainBlockNote',
      returnType: 'both',
      inputs: { blocks, doc: Buffer.from(state).toString('base64') },
    });
    await ysweetUpdateDoc(canvasId, update);
    // hash what Y-Sweet now holds.
    const base = docOf(state);
    Y.applyUpdate(base, update);
    const sealed = { ...content, stateHash: await stateHash(base), rev: baseRev + 1 };
    written = { content: sealed, baseRev };
  } else {
    await ysweetUpdateDoc(canvasId, replaceBodyDiff(state, blocks));
    written = { content: blocks, baseRev };
  }
  if (opts.dbWrite !== false) await writeCanvasRowContent(canvasId, written.content, baseRev);
  logger.info(`[CanvasContentWriter] Wrote canvas ${canvasId}`, { encrypted: keyed || create, blocks: blocks.length });
  return written;
}

export type CanvasContent = { encrypted: true; blob: CanvasBlob } | { encrypted: false; blocks: BlockNoteBlock[] };

/**
 * reader, never keyed plaintext. A keyed canvas is its live doc sealed by Enc (a markdown reply the browser has not
 * applied yet is newer than the doc). `_migrating` → its legacy blocks. A legacy collaborative canvas (no key yet)
 * reads Y-Sweet, its DB JSON can be stale: there is no bulk refresh, it is migrated when an editor opens it.
 */
export async function readCanvasContent(
  canvas: { id: string; workspaceId?: string | null; content: CanvasStoredContent | ReadonlyJSONValue; isCollaborative?: boolean | null },
  opts: { strict?: boolean } = {},
): Promise<CanvasContent> {
  const c = canvas.content;
  if (isEncryptedBlob(c)) return c.apply === 'markdown' ? { encrypted: true, blob: c } : readLiveDoc(canvas, c, opts);
  const dbBlocks = (Array.isArray(c) ? c : isCanvasMigrating(c) ? c.legacy ?? [] : []) as unknown as BlockNoteBlock[];
  // the marker counts only with the flag on; with it off nobody migrates, the live doc is newer.
  if (isCanvasMigrating(c) && config.ysweet.contentEncryption) return { encrypted: false, blocks: dbBlocks };
  // a canvas without a key reads the live doc; a keyed doc holds cipher letters, never read as text.
  if (canvas.isCollaborative) {
    const live = opts.strict ? await readFromYSweetStrict(canvas.id) : await readFromYSweet(canvas.id);
    // an editor may have started migrating it meanwhile: then the doc can hold cipher letters.
    const now = config.ysweet.contentEncryption ? await readCanvasRowForWrite(canvas.id) : null;
    if (now && isCanvasContentKeyed(now)) {
      return readCanvasContent({ ...canvas, content: now.content }, opts);
    }
    return { encrypted: false, blocks: live.length > 0 ? live : dbBlocks };
  }
  return { encrypted: false, blocks: dbBlocks };
}

/** Not strict: the row's last blob when Y-Sweet or Enc fails, as a legacy read falls back to the DB JSON. */
async function readLiveDoc(canvas: { id: string; workspaceId?: string | null }, stored: CanvasBlob, opts: { strict?: boolean }): Promise<CanvasContent> {
  try {
    const workspaceId = canvas.workspaceId ?? (await resolveYSweetDocWorkspaceId(canvas.id));
    if (!workspaceId) throw new Error(`Canvas ${canvas.id} has no workspace`);
    const doc = Buffer.from(await ysweetGetAsUpdate(canvas.id)).toString('base64');
    const { content } = await getEncryptionProvider().composeCanvas({ workspaceId, canvasId: canvas.id, template: 'canvasSealedYsweetDoc', inputs: { doc } });
    // the row's rev: a writer sends it back as baseRev.
    return { encrypted: true, blob: { ...(content as CanvasBlob), rev: stored.rev } };
  } catch (error) {
    if (opts.strict) throw error;
    logger.warn(`[CanvasContentWriter] Live read of canvas ${canvas.id} failed, using its stored blob`, { error: error instanceof Error ? error.message : String(error) });
    return { encrypted: true, blob: stored };
  }
}
