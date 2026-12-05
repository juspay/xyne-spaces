import * as Y from 'yjs';
import { isEncryptedBlob, stateHash, type CanvasBlob, type CanvasMigratingMarker, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import type { ReadonlyJSONValue } from '@rocicorp/zero';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { AppError } from '@/middleware/errorHandler';
import { getEncryptionProvider, type CanvasBlobEnvelope } from '@/services/encryption';
import { convertBlockNoteToMarkdown } from '@/services/canvasService';
import { isCanvasRevConflict, readCanvasRowForWrite, resolveWorkspaceOrgId, resolveYSweetDocWorkspaceId, writeCanvasRowContent } from '@/bypassAcl/ysweetServices';
import { createYSweetDocKey } from '@/services/ysweetDocKeys';
import { canvasContentRev, isCanvasContentKeyed } from '@xyne/shared/zero/mutators';
import {
  getServerEditor,
  readFromYSweet,
  readFromYSweetStrict,
  YSWEET_XML_FRAGMENT,
  ysweetGetAsUpdate,
  ysweetUpdateDoc,
} from '@/utils/ysweetUtils';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';

/** A new canvas key needs the org: Enc makes the workspace canvas DEK under it when it is missing. */
export async function canvasKeyOrgId(workspaceId: string): Promise<string> {
  const orgId = await resolveWorkspaceOrgId(workspaceId);
  if (!orgId) throw new Error(`No org for workspace ${workspaceId}: cannot make its canvas key`);
  return orgId;
}

/** A new canvas's key, as an empty blob in the row: the row alone says it is keyed. Content comes later. */
export async function createCanvasContentKey(canvasId: string, workspaceId: string): Promise<boolean> {
  return (await writeCanvasContent(canvasId, [], { markdown: '', workspaceId })) !== null;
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
export async function writeCanvasContent(
  canvasId: string,
  blocks: BlockNoteBlock[],
  /** `dbWrite: false`: the caller stores `content`: with a new row, or on `baseRev` in its transaction. */
  opts: { markdown?: string; dbWrite?: boolean; workspaceId?: string } = {},
): Promise<WrittenCanvas | null> {
  try {
    if (!config.ysweet.url) {
      logger.warn('[CanvasContentWriter] Y-Sweet URL not configured, skipping canvas write');
      return null;
    }
    // a newer DB write between our read and write makes us rebuild on the fresh state.
    for (let attempt = 1; ; attempt++) {
      try {
        return await writeOnce(canvasId, blocks, opts);
      } catch (error) {
        if (!isCanvasRevConflict(error) || attempt === 3) throw error;
      }
    }
  } catch (error) {
    logger.error(`[CanvasContentWriter] Failed to write canvas ${canvasId}:`, error);
    return null;
  }
}

async function writeOnce(
  canvasId: string,
  blocks: BlockNoteBlock[],
  opts: { markdown?: string; dbWrite?: boolean; workspaceId?: string },
): Promise<WrittenCanvas> {
  const row = await readCanvasRowForWrite(canvasId);
  if (!row && opts.dbWrite !== false) throw new Error(`Canvas ${canvasId} has no row`);
  // as claw-auth: the browser that wrote the marker finishes the migration first.
  if (row && isMigrating(row.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
  const workspaceId = opts.workspaceId ?? row?.workspaceId;
  if (!workspaceId) throw new Error(`Canvas ${canvasId} has no workspace`);
  const keyed = row ? isCanvasContentKeyed(row) : false;

  const state = await ysweetGetAsUpdate(canvasId);
  const doc = new Y.Doc();
  if (state.length > 0) Y.applyUpdate(doc, state);
  const sv = Y.encodeStateVector(doc);
  // only a canvas with no versions gets its key here; versions are re-sealed only in the browser.
  const create = config.ysweet.contentEncryption && !keyed && sv.length === 1 && sv[0] === 0 && !row?._count.versions;
  const fragment = doc.getXmlFragment(YSWEET_XML_FRAGMENT);
  doc.transact(() => {
    fragment.delete(0, fragment.length);
    getServerEditor().blocksToYXmlFragment(blocks as never, fragment);
  });
  // a diff, so Enc remaps only this write's client ids.
  const diff = Y.encodeStateAsUpdate(doc, sv);
  const markdown = opts.markdown ?? (await convertBlockNoteToMarkdown(blocks));

  // a canvas without a key never waits on Enc.
  const enc = keyed || create
    ? await getEncryptionProvider().encryptCanvasUpdate({
      workspaceId,
      canvasId,
      create,
      ...(create ? { orgId: await canvasKeyOrgId(workspaceId) } : {}),
      update: diff,
      document: { blocks, markdown },
    })
    : ({ encrypted: false } as const);
  if (keyed && !enc.encrypted) throw new Error(`Canvas ${canvasId} is keyed but Enc has no key for it`);

  const baseRev = canvasContentRev(row?.content);
  let written: WrittenCanvas;
  if (enc.encrypted) {
    await ysweetUpdateDoc(canvasId, enc.update);
    // hash what Y-Sweet now holds, never `doc` (it still has this write's plaintext items).
    const base = new Y.Doc();
    if (state.length > 0) Y.applyUpdate(base, state);
    Y.applyUpdate(base, enc.update);
    const content = { ...enc.content, stateHash: await stateHash(base), rev: baseRev + 1 };
    written = { content, baseRev };
  } else {
    await ysweetUpdateDoc(canvasId, diff);
    written = { content: blocks, baseRev };
  }
  if (opts.dbWrite !== false) await writeCanvasRowContent(canvasId, written.content, baseRev);
  logger.info(`[CanvasContentWriter] Wrote canvas ${canvasId}`, { encrypted: enc.encrypted, blocks: blocks.length });
  return written;
}

export const isMigrating = (v: unknown): v is CanvasMigratingMarker =>
  typeof v === 'object' && v !== null && typeof (v as { _migrating?: unknown })._migrating === 'string';

export type CanvasContent = { encrypted: true; blob: CanvasBlob } | { encrypted: false; blocks: BlockNoteBlock[] };

/**
 * reader: the DB JSON, never keyed plaintext. `_migrating` → its legacy blocks. A legacy
 * collaborative canvas (no key yet) reads Y-Sweet, its DB JSON can be stale: there is no bulk
 * refresh, it is migrated when an editor opens it.
 */
export async function readCanvasContent(
  canvas: { id: string; content: CanvasStoredContent | ReadonlyJSONValue; isCollaborative?: boolean | null },
  opts: { strict?: boolean } = {},
): Promise<CanvasContent> {
  const c = canvas.content;
  if (isEncryptedBlob(c)) return { encrypted: true, blob: c };
  const dbBlocks = (Array.isArray(c) ? c : isMigrating(c) ? c.legacy ?? [] : []) as unknown as BlockNoteBlock[];
  // the marker counts only with the flag on; with it off nobody migrates, the live doc is newer.
  if (isMigrating(c) && config.ysweet.contentEncryption) return { encrypted: false, blocks: dbBlocks };
  // a keyed doc in Y-Sweet holds cipher letters, never read as text.
  // Legacy only: the backend reads the live doc in plaintext here, which content encryption exists to avoid.
  // TODO: remove this branch once every collaborative canvas is keyed (each migrates on its first editor open).
  if (canvas.isCollaborative && !isCanvasContentKeyed(canvas)) {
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
