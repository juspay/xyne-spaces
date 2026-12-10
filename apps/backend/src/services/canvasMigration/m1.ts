import * as Y from 'yjs';
import pLimit from 'p-limit';
import { Prisma } from '@prisma/client';
import { isPreconditionFailed } from '@xyne/storage';
import { isCanvasVersionV2, isEncryptedBlob, stateHash, type CanvasBlob, type CanvasMigratingMarker } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { asSystem, inWorkspace } from '@/bypassAcl/base';
import { countCanvasMigrationLeft } from '@/bypassAcl/canvasMigrationServices';
import { writeCanvasEdit, writeCanvasRowContent } from '@/bypassAcl/ysweetServices';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { SYSTEM_USER_ID } from '@/database/tenant/context';
import { convertBlockNoteToMarkdown } from '@/services/canvasService';
import { getEncryptionProvider, type CanvasBlobEnvelope } from '@/services/encryption';
import { redisService } from '@/services/redisService';
import { getStorageService } from '@/services/storage';
import { canvasKeyOrgId, withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { logger } from '@/utils/logger';
import { getServerEditor, YSWEET_XML_FRAGMENT, YSweetHttpError, ysweetCloseSessions, ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { CANVAS_MIGRATION_STOP_KEY } from './m2';

// R3: a canvas edited this recently is left for a later run. updatedAt also covers a browser's fresh marker.
const QUIET_MS = 15 * 60_000;

export type M1State = 'L1' | 'L2' | 'L3' | 'L5' | 'L6';
export type M1Failure = { canvasId: string; step: string; error: string };

export type CanvasRow = {
  id: string;
  workspaceId: string;
  content: unknown;
  isCollaborative: boolean;
  lastEditedAt: Date | null;
  updatedAt: Date;
};
export type VersionRow = { id: string; content: unknown; contentHash: string; createdAt: Date };

/** `done.json`: the rev and y-sweet stateHash M1 left, so restore can refuse a canvas edited since. */
export type M1Done = { rev: number; stateHash: string };
export const backupPath = (canvasId: string, file: 'canvas-row.json' | 'state.bin' | 'done.json' | `versions/${string}.json`) => `m1/${canvasId}/${file}`;

export function backupStore() {
  if (!config.gcs.canvasBackupBucketName) throw new Error('GCS_CANVAS_BACKUP_BUCKET_NAME is not set');
  // the backup of a legacy canvas is plaintext: it must get the workspace storage layer
  if (!config.enc.enableStorageEncryption) throw new Error('The canvas migration backup needs ENABLE_STORAGE_ENCRYPTION');
  return getStorageService(config.gcs.canvasBackupBucketName);
}

export const inCanvasWorkspace = <T>(workspaceId: string, fn: () => Promise<T>) =>
  inWorkspace(['Canvas', 'CanvasVersion'], 'canvas migration M1: one canvas', { userId: SYSTEM_USER_ID, workspaceId, auditUserId: null }, fn);

export const readCanvasRow = (canvasId: string) =>
  asSystem(['Canvas'], 'canvas migration M1 spans every workspace', async () =>
    await db.canvas.findUnique({
      where: { id: canvasId },
      select: { id: true, workspaceId: true, content: true, isCollaborative: true, lastEditedAt: true, updatedAt: true },
    }),
  ) as Promise<CanvasRow | null>;

const readVersions = (canvasId: string): Promise<VersionRow[]> =>
  db.canvasVersion.findMany({ where: { canvasId }, select: { id: true, content: true, contentHash: true, createdAt: true }, orderBy: { createdAt: 'asc' } });

export function docOf(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  if (state.length > 0) Y.applyUpdate(doc, state);
  return doc;
}

const isEmpty = (doc: Y.Doc) => doc.store.clients.size === 0;
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const envelope = (b: CanvasBlob): CanvasBlobEnvelope => ({ _enc: 'v1', keyVersion: b.keyVersion, data: b.data });

/** Items the state vector covers that are still alive: the pre-migration (plaintext) items. Same as the browser's. */
function liveItemsBelow(doc: Y.Doc, sv: Uint8Array): Y.Item[] {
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

const isSealedValue = (v: unknown): boolean =>
  typeof v === 'string' ? v.startsWith('ENC:')
  : Array.isArray(v) ? v.some(isSealedValue)
  : !!v && typeof v === 'object' && Object.values(v).some(isSealedValue);
/** An item sealed with the canvas key: its values are `ENC:`, as Enc's render and the browser cipher tell them apart. */
const isSealed = (item: Y.Item) =>
  (item.content instanceof Y.ContentAny && item.content.arr.some(isSealedValue))
  || (item.content instanceof Y.ContentFormat && isSealedValue(item.content.value));
const hasSealedItems = (doc: Y.Doc) => liveItemsBelow(doc, Y.encodeStateVector(doc)).some(isSealed);

function headState(row: CanvasRow, ysweetEmpty: boolean): M1State | null {
  const c = row.content;
  if (isCanvasMigrating(c)) return 'L2';
  if (Array.isArray(c)) return row.isCollaborative ? 'L1' : 'L3';
  if (isEncryptedBlob(c)) {
    if (c.apply === 'markdown') return 'L5';
    if (ysweetEmpty) return 'L6';
    return null;
  }
  return null;
}

/** G1: the first backup of a canvas is never overwritten, so a rerun keeps the original. */
const putOnce = (path: string, body: Buffer, contentType: string) =>
  backupStore().uploadFileV2(body, { path, contentType, ifNotExists: true }).then(() => undefined, (error: unknown) => {
    if (!isPreconditionFailed(error)) throw error;
  });
const putJson = (path: string, value: unknown) => putOnce(path, Buffer.from(JSON.stringify(value)), 'application/json');

async function backup(row: CanvasRow, state: Uint8Array, versions: VersionRow[]): Promise<void> {
  await putJson(backupPath(row.id, 'canvas-row.json'), { ...row, versions });
  await putOnce(backupPath(row.id, 'state.bin'), Buffer.from(state), 'application/octet-stream');
}

type Source = { clone: true; blocks: unknown[] } | { clone: false; blocks: unknown[] };

const liveBlocks = (doc: Y.Doc) => getServerEditor().yDocToBlocks(doc, YSWEET_XML_FRAGMENT) as unknown[];
const hasFragment = (doc: Y.Doc) => doc.getXmlFragment(YSWEET_XML_FRAGMENT).length > 0;

/** What the keyed doc holds after the rebuild. A clone keeps every node exactly, as the browser's rebuildWithoutLegacy. */
function sourceFor(state: M1State, row: CanvasRow, doc: Y.Doc, sv: Uint8Array): Source {
  // a marker pinned over sealed items makes every later clone read cipher letters as text
  if (hasSealedItems(doc)) throw new Error('manual: the doc already holds items sealed with the canvas key');
  const db = (Array.isArray(row.content) ? row.content : []) as unknown[];
  if (state === 'L3') return { clone: false, blocks: db };
  if (state === 'L2') {
    const marker = row.content as CanvasMigratingMarker;
    // items past the marker's state vector came from a keyed socket: cipher letters, never cloned as text
    if (marker.legacySv === b64(sv) && hasFragment(doc)) return { clone: true, blocks: liveBlocks(doc) };
    return { clone: false, blocks: marker.legacy as unknown[] };
  }
  return hasFragment(doc) ? { clone: true, blocks: liveBlocks(doc) } : { clone: false, blocks: db };
}

/** Fresh items for the whole doc and every older item deleted, in one transaction: the Yjs diff for Enc to seal. */
function rebuild(doc: Y.Doc, sv: Uint8Array, source: Source): Uint8Array {
  doc.transact(tr => {
    const fragment = doc.getXmlFragment(YSWEET_XML_FRAGMENT);
    const fresh = source.clone ? (fragment.toArray().map(node => node.clone()) as (Y.XmlElement | Y.XmlText)[]) : null;
    fragment.delete(0, fragment.length);
    if (fresh) fragment.insert(0, fresh);
    else getServerEditor().blocksToYXmlFragment(source.blocks as never, fragment);
    for (const item of liveItemsBelow(doc, sv)) item.delete(tr);
  });
  return Y.encodeStateAsUpdate(doc, sv);
}

const covers = (live: Y.Doc, ours: Y.Doc) => {
  const have = Y.decodeStateVector(Y.encodeStateVector(live));
  return [...Y.decodeStateVector(Y.encodeStateVector(ours))].every(([client, clock]) => (have.get(client) ?? 0) >= clock);
};

/** The blocks as the server editor writes and reads them back: DB jsonb key order and sparse props differ. */
function editorShape(blocks: unknown[]): unknown[] {
  const doc = new Y.Doc();
  getServerEditor().blocksToYXmlFragment(blocks as never, doc.getXmlFragment(YSWEET_XML_FRAGMENT));
  return liveBlocks(doc);
}

const plainText = (v: unknown): string[] =>
  Array.isArray(v) ? v.flatMap(plainText)
  : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => (k === 'text' && typeof x === 'string' ? [x] : plainText(x)))
  : [];
const textOf = (blocks: unknown[]) => plainText(blocks).join(' ').replace(/\s+/g, ' ').trim();

/** The editor round trip drops what it does not know (an unknown block type), and verify would pass on both sides. */
function checkText(blocks: unknown[], step: Step): void {
  let why = 'the editor round trip changes the text of the blocks';
  try {
    if (textOf(blocks) === textOf(editorShape(blocks))) return;
  } catch (error) {
    why = `the editor cannot convert the blocks: ${error instanceof Error ? error.message : String(error)}`;
  }
  step.name = 'text-check';
  throw new Error(`manual: ${why}`);
}

/**
 * G2: no pre-migration item alive, and the render seals to the same hash as the intended content. `ours` is the
 * doc as our write alone left it: when others edited after it, our write is checked on `ours` and the head is the
 * live render. Enc's render opens every attribute value, so a plain attribute item fails it.
 */
async function verify(row: CanvasRow, legacySv: Uint8Array | null, intended: { blocks: unknown[] } | { content: CanvasBlobEnvelope }, ours?: Y.Doc) {
  const state = await ysweetGetAsUpdate(row.id);
  const doc = docOf(state);
  if (legacySv && liveItemsBelow(doc, legacySv).length > 0) throw new Error('plaintext items are still alive in the doc');
  const enc = getEncryptionProvider();
  const ids = { workspaceId: row.workspaceId, canvasId: row.id };
  const rendered = async (s: Uint8Array) => {
    const { content } = await enc.renderCanvas({ ...ids, state: b64(s) });
    return { render: envelope(content), hash: (await enc.sealCanvasVersion({ ...ids, content: envelope(content) })).content.contentHash };
  };
  const want = 'blocks' in intended ? { blocks: editorShape(intended.blocks) } : intended;
  const [live, wanted] = await Promise.all([rendered(state), enc.sealCanvasVersion({ ...ids, ...want })]);
  const liveHash = await stateHash(doc);
  const head = { ...live.render, stateHash: liveHash };
  if (live.hash && live.hash === wanted.content.contentHash) return { head, concurrent: false };
  if (ours && liveHash !== (await stateHash(ours)) && covers(doc, ours)) {
    const mine = await rendered(Y.encodeStateAsUpdate(ours));
    if (mine.hash && mine.hash === wanted.content.contentHash) return { head, concurrent: true };
  }
  throw new Error('the render does not match the intended content');
}

type Step = { name: string };

/** L1, L2, L3: marker, close sockets, pin the state vector, rebuild under a new key, verify. Returns the head and its baseRev. */
async function migrateLegacy(kind: M1State, row: CanvasRow, step: Step) {
  if (kind === 'L2') {
    const doc = docOf(await ysweetGetAsUpdate(row.id));
    if (hasSealedItems(doc)) return finishKeyed(row, doc, step);
  }
  let rev = canvasContentRev(row.content as never);
  const marker = (legacySv: Uint8Array, legacy: unknown[]) => ({ _migrating: 'v1' as const, legacySv: b64(legacySv), legacy: legacy as never, rev: rev + 1 });
  if (kind !== 'L2') {
    step.name = 'marker';
    // under the lock: a server write already past its row read lands first; later ones see the marker and stop
    await withCanvasWriteLock(row.id, async () => {
      const doc = docOf(await ysweetGetAsUpdate(row.id));
      const sv = Y.encodeStateVector(doc);
      const { blocks } = sourceFor(kind, row, doc, sv);
      checkText(blocks, step);
      await writeCanvasRowContent(row.id, marker(sv, blocks), rev);
    });
    rev++;
  }
  step.name = 'close-sockets';
  // as openCanvas({migrate: true}): every plain socket closes, a reconnect needs the key
  await ysweetCloseSessions([], [row.id]);
  step.name = 'pin';
  const state = await ysweetGetAsUpdate(row.id);
  const doc = docOf(state);
  const sv = Y.encodeStateVector(doc);
  const source = sourceFor(kind, row, doc, sv);
  checkText(source.blocks, step);
  await writeCanvasRowContent(row.id, marker(sv, source.blocks), rev);
  rev++;
  // every tab reconnects with this legacySv, so a takeover clones the live doc instead of replacing it
  await ysweetCloseSessions([], [row.id]);

  step.name = 'rebuild';
  const diff = rebuild(doc, sv, source);
  const enc = await getEncryptionProvider().encryptCanvasUpdate({
    workspaceId: row.workspaceId,
    canvasId: row.id,
    create: true,
    orgId: await canvasKeyOrgId(row.workspaceId),
    update: diff,
    document: { blocks: source.blocks, markdown: await convertBlockNoteToMarkdown(source.blocks) },
  });
  if (!enc.encrypted) throw new Error('Enc made no key: is CANVAS_CONTENT_ENCRYPTION_ENABLED on?');
  await ysweetUpdateDoc(row.id, enc.update).catch((error: unknown) => {
    if (error instanceof YSweetHttpError && error.status === 413) throw new Error(`y-sweet refused the ${enc.update.byteLength}-byte update (413): raise its max body size`);
    throw error;
  });
  const ours = docOf(state);
  Y.applyUpdate(ours, enc.update);

  step.name = 'verify';
  // The retry only checks again: the doc now holds sealed items, and no later pin may cover them.
  const check = () => verify(row, sv, { blocks: source.blocks }, ours);
  return { ...(await check().catch(check)), baseRev: rev };
}

/** L2 whose doc already holds sealed items (a rebuild ran, by M1 or a browser): check the keyed doc, never rebuild it. */
async function finishKeyed(row: CanvasRow, doc: Y.Doc, step: Step) {
  const marker = row.content as CanvasMigratingMarker;
  const legacySv = Buffer.from(marker.legacySv, 'base64');
  step.name = 'manual';
  if (liveItemsBelow(doc, legacySv).some(isSealed)) throw new Error('manual: the marker\'s legacySv covers items sealed with the canvas key');
  checkText(marker.legacy as unknown[], step);
  step.name = 'verify';
  // a mismatch (edits made with the key after the marker) fails cleanly: a browser takeover finishes the canvas
  return { ...(await verify(row, legacySv, { blocks: marker.legacy as unknown[] })), baseRev: canvasContentRev(row.content as never) };
}

/**
 * L5: a markdown reply that never reached the doc. L6: a keyed canvas whose doc is empty (a copy nobody opened).
 * The blob goes in only while the doc is empty, so nothing else can be lost.
 */
async function fillEmptyDoc(kind: 'L5' | 'L6', row: CanvasRow, step: Step) {
  const enc = getEncryptionProvider();
  const ids = { workspaceId: row.workspaceId, canvasId: row.id };
  step.name = kind;
  // The browser's applied tag is sealed in the doc and the backend cannot open it, so a non-empty doc stays manual.
  const update = await withCanvasWriteLock(row.id, async () => {
    // no stored state of the doc at reply time exists, so only an empty doc is known to be unchanged
    if (!isEmpty(docOf(await ysweetGetAsUpdate(row.id)))) {
      step.name = 'manual';
      throw new Error('the doc has content the blob would replace: check by hand');
    }
    const { update } = await enc.applyCanvasMarkdown({ ...ids, content: envelope(row.content as CanvasBlob) });
    await ysweetUpdateDoc(row.id, Buffer.from(update, 'base64'));
    return update;
  });
  step.name = 'verify';
  // The blob's blocks are sealed, so the editor round trip only happens in Enc: check the doc against a render of
  // our own update (markdown also parses to new random block ids each time).
  const { content } = await enc.renderCanvas({ ...ids, state: update });
  return { ...(await verify(row, null, { content: envelope(content) }, docOf(Buffer.from(update, 'base64')))), baseRev: canvasContentRev(row.content as never) };
}

/** L4: each version that is not v2, oldest first. A hash clash keeps the row already there and deletes this one after its backup. */
async function resealVersions(row: CanvasRow, versions: VersionRow[], failures: M1Failure[]): Promise<void> {
  const enc = getEncryptionProvider();
  for (const v of versions) {
    if (isCanvasVersionV2(v.content)) continue;
    const input = Array.isArray(v.content) ? { blocks: v.content as unknown[] } : isEncryptedBlob(v.content) ? { content: envelope(v.content) } : null;
    if (!input) {
      failures.push({ canvasId: row.id, step: 'L4', error: `version ${v.id}: content is neither blocks nor a blob` });
      continue;
    }
    const { content } = await enc.sealCanvasVersion({ workspaceId: row.workspaceId, canvasId: row.id, ...input });
    if (!content.contentHash) throw new Error(`version ${v.id}: Enc returned no contentHash`);
    try {
      await db.canvasVersion.update({ where: { id: v.id }, data: { content: content as Prisma.InputJsonValue, contentHash: content.contentHash } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      // the canvas backup may predate this version (a rerun), so it gets its own
      await putJson(backupPath(row.id, `versions/${v.id}.json`), v);
      await db.canvasVersion.delete({ where: { id: v.id } });
      logger.info('[canvas-migration] m1 deleted a duplicate version', { canvasId: row.id, versionId: v.id });
    }
  }
}

type Outcome = { kind: 'skipped' | 'clean' | 'done'; states: string[]; concurrent?: boolean };

async function migrateCanvas(canvasId: string, dryRun: boolean, failures: M1Failure[]): Promise<Outcome> {
  const row = await readCanvasRow(canvasId);
  if (!row) return { kind: 'clean', states: [] };
  const lastWrite = Math.max(row.lastEditedAt?.getTime() ?? 0, row.updatedAt.getTime());
  if (Date.now() - lastWrite < QUIET_MS) return { kind: 'skipped', states: [] };

  const step: Step = { name: 'read' };
  try {
    return await inCanvasWorkspace(row.workspaceId, async () => {
      const [state, versions] = await Promise.all([ysweetGetAsUpdate(row.id), readVersions(row.id)]);
      const head = headState(row, isEmpty(docOf(state)));
      const oldVersions = versions.filter(v => !isCanvasVersionV2(v.content)).length;
      const states = [...(head ? [head] : []), ...(oldVersions ? ['L4'] : [])];
      if (states.length === 0) return { kind: 'clean', states };
      if (dryRun) return { kind: 'done', states };

      step.name = 'backup';
      await backup(row, state, versions);

      let fixed: Awaited<ReturnType<typeof migrateLegacy>> | undefined;
      let done: M1Done = { rev: canvasContentRev(row.content as never), stateHash: await stateHash(docOf(state)) };
      if (head) {
        fixed = head === 'L5' || head === 'L6' ? await fillEmptyDoc(head, row, step) : await migrateLegacy(head, row, step);
        step.name = 'head';
        const content = { ...fixed.head, rev: fixed.baseRev + 1 };
        // replacing the marker is what clears it; an L3 (also one retried from its marker) joins y-sweet in the same transaction
        if ((head === 'L3' || head === 'L2') && !row.isCollaborative) await writeCanvasEdit(row.id, content, fixed.baseRev, { isCollaborative: true });
        else await writeCanvasRowContent(row.id, content, fixed.baseRev);
        done = { rev: content.rev, stateHash: fixed.head.stateHash };
      }
      step.name = 'done-record';
      await putJson(backupPath(row.id, 'done.json'), done);
      step.name = 'L4';
      await resealVersions(row, versions, failures);
      return { kind: 'done', states, concurrent: fixed?.concurrent };
    });
  } catch (error) {
    const failure = { canvasId, step: step.name, error: error instanceof Error ? error.message : String(error) };
    // the reply needs Enc too: with Enc down this log is the only record
    logger.warn('[canvas-migration] m1 canvas failed', failure);
    failures.push(failure);
    return { kind: 'done', states: [] };
  }
}

/** One page of canvases by id, every workspace, no filter. A stop ends the page; its cursor resumes at the first unfinished canvas. */
export async function runM1(opts: { dryRun: boolean; batchSize: number; cursor: string | null; concurrency: number }) {
  const page = await asSystem(['Canvas'], 'canvas migration M1 walks every canvas', async () =>
    await db.canvas.findMany({ where: opts.cursor ? { id: { gt: opts.cursor } } : {}, select: { id: true }, orderBy: { id: 'asc' }, take: opts.batchSize }),
  );
  const limit = pLimit(opts.concurrency);
  const failures: M1Failure[] = [];
  const byState: Record<string, number> = {};
  let processed = 0;
  let skipped = 0;
  let clean = 0;
  let stopped = false;
  const verifiedWithConcurrentEdits: string[] = [];
  const finished = new Set<string>();

  await Promise.all(page.map(({ id }) => limit(async () => {
    if (stopped || (stopped = await redisService.exists(CANVAS_MIGRATION_STOP_KEY))) return;
    const out = await migrateCanvas(id, opts.dryRun, failures);
    finished.add(id);
    if (out.concurrent) verifiedWithConcurrentEdits.push(id);
    if (out.kind === 'skipped') skipped++;
    else if (out.kind === 'clean') clean++;
    else processed++;
    for (const s of out.states) byState[s] = (byState[s] ?? 0) + 1;
  })));

  const firstOpen = page.findIndex(c => !finished.has(c.id));
  const nextCursor = firstOpen === -1 ? (page.at(-1)?.id ?? opts.cursor) : firstOpen === 0 ? opts.cursor : page[firstOpen - 1]!.id;
  return { dryRun: opts.dryRun, processed, skipped, clean, byState, failures, verifiedWithConcurrentEdits, stopped, nextCursor, done: !stopped && page.length < opts.batchSize };
}

/** What is left, by Prisma counts. L6 needs a y-sweet read per canvas, so only a run (dryRun) counts it. */
export async function statusM1() {
  const { canvases, ...left } = await countCanvasMigrationLeft();
  return {
    canvases,
    left,
    markers: left.L2,
    stopped: await redisService.exists(CANVAS_MIGRATION_STOP_KEY),
  };
}

export async function setM1Stopped(stop: boolean): Promise<void> {
  if (stop) await redisService.set(CANVAS_MIGRATION_STOP_KEY, '1');
  else await redisService.del(CANVAS_MIGRATION_STOP_KEY);
}
