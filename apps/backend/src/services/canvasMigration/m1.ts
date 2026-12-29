import * as Y from 'yjs';
import pLimit from 'p-limit';
import { Prisma } from '@prisma/client';
import { isEncryptedBlob, stateHash, type CanvasBlob, type CanvasMigratingMarker } from '@xyne/crypto/canvasBlob';
import { canvasContentRev, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import {
  composeMigrationCanvas,
  countCanvasMigrationLeft,
  deleteCanvasMigrationVersion,
  readCanvasMigrationPage,
  readCanvasMigrationRow,
  migrationCursor,
  readCanvasMigrationVersions,
  resealCanvasMigrationVersion,
} from '@/bypassAcl/canvasMigrationServices';
import { writeCanvasEdit, writeCanvasRowContent } from '@/bypassAcl/ysweetServices';
import { syncCanvasVersionObject } from '@/services/canvasVersions';
// getEncryptionProvider: no user token for the target workspace
import { /* getEncryptionProvider, */ type CanvasBlobEnvelope } from '@/services/encryption';
import { redisService } from '@/services/redisService';
import { /* canvasKeyOrgId, */ isEmptyDoc, withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { docOf, liveItemsBelow } from '@xyne/transform/utils/canvas';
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
export type VersionRow = { id: string; name: string; content: unknown; contentHash: string; createdBy: string | null; canvasConnectId: string | null; createdAt: Date };

export const readCanvasRow = (workspaceId: string, canvasId: string) => readCanvasMigrationRow(workspaceId, canvasId) as Promise<CanvasRow | null>;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const envelope = (b: CanvasBlob): CanvasBlobEnvelope => ({ _enc: 'v1', data: b.data });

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

type Source = { clone: boolean; blocks: unknown[] };

const liveBlocks = (doc: Y.Doc) => getServerEditor().yDocToBlocks(doc, YSWEET_XML_FRAGMENT) as unknown[];
const hasFragment = (doc: Y.Doc) => doc.getXmlFragment(YSWEET_XML_FRAGMENT).length > 0;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const lacksIds = (blocks: unknown): boolean => Array.isArray(blocks) && blocks.some(b => isObject(b) && (!b.id || lacksIds(b.children)));

/** A rebuild gave the id-less blocks random ids that verify can never match: only a plain canvas, which no socket edits, is rebuilt again. */
const rebuildsKeyed = (row: CanvasRow) => !row.isCollaborative && isCanvasMigrating(row.content) && lacksIds(row.content.legacy);

/** The removed genius bot's block (an RCA report as markdown in its props). */
async function geniusBlocks(props: Record<string, unknown>): Promise<unknown[]> {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const markdown = [
    str(props.title) && `## ${str(props.title)}`,
    str(props.query) && str(props.query).split('\n').map(l => `> ${l}`).join('\n'),
    str(props.content),
  ].filter(Boolean).join('\n\n');
  return markdown ? ((await getServerEditor().tryParseMarkdownToBlocks(markdown)) as unknown[]) : [];
}

/** Stored blocks the editor cannot take as they are: no id (each round trip makes a new one), a genius block, rich text in a code block. */
async function prepare(blocks: unknown[]): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const b of blocks) {
    if (!isObject(b)) out.push(b);
    else if (b.type === 'genius') out.push(...(await geniusBlocks(isObject(b.props) ? b.props : {})));
    else {
      const richCode = b.type === 'codeBlock' && Array.isArray(b.content) && b.content.some(i => !isObject(i) || i.type !== 'text');
      out.push({
        ...b,
        id: b.id || crypto.randomUUID(),
        ...(richCode ? { content: [{ type: 'text', text: plainText(b.content).join(''), styles: {} }] } : {}),
        ...(Array.isArray(b.children) ? { children: await prepare(b.children) } : {}),
      });
    }
  }
  return out;
}

/** What the keyed doc holds after the rebuild. A clone keeps every node exactly, as the browser's rebuildWithoutLegacy. */
async function sourceFor(state: M1State, row: CanvasRow, doc: Y.Doc, sv: Uint8Array): Promise<Source> {
  // a marker pinned over sealed items makes every later clone read cipher letters as text
  if (hasSealedItems(doc) && !rebuildsKeyed(row)) throw new Error('manual: the doc already holds items sealed with the canvas key');
  const db = (Array.isArray(row.content) ? row.content : []) as unknown[];
  if (state === 'L3') return { clone: false, blocks: await prepare(db) };
  if (state === 'L2') {
    const marker = row.content as CanvasMigratingMarker;
    // items past the marker's state vector came from a keyed socket: cipher letters, never cloned as text
    if (marker.legacySv === b64(sv) && hasFragment(doc)) return { clone: true, blocks: liveBlocks(doc) };
    return { clone: false, blocks: await prepare(marker.legacy as unknown[]) };
  }
  return hasFragment(doc) ? { clone: true, blocks: liveBlocks(doc) } : { clone: false, blocks: await prepare(db) };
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
// whitespace out: the editor merges same-style runs, so a join separator can come and go
const textOf = (blocks: unknown[]) => plainText(blocks).join('').replace(/\s+/g, '');
// every key=value but the text, which textOf covers (the editor merges text runs). jsonb stores an
// undefined array item (a table's unset column width) as null, the editor gives it back as undefined.
const valuesOf = (v: unknown, key = ''): string[] =>
  Array.isArray(v) ? v.flatMap(x => valuesOf(x, key))
  : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => valuesOf(x, k))
  : key === 'text' || key === 'content' ? [] : [`${key}=${JSON.stringify(v ?? null)}`];

/** The editor round trip drops what it does not know (an unknown block type or prop), and verify would pass on both sides. */
function checkText(blocks: unknown[], step: Step): void {
  let why = 'the editor round trip changes the text of the blocks';
  try {
    const shape = editorShape(blocks);
    const kept = new Set(valuesOf(shape));
    const lost = [...new Set(valuesOf(blocks).filter(v => !kept.has(v)).map(v => v.slice(0, v.indexOf('='))))];
    if (lost.length) why = `the editor round trip drops values of ${lost.join(', ')}`;
    else if (textOf(blocks) === textOf(shape)) return;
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
async function verify(row: CanvasRow, legacySv: Uint8Array | null, intended: { blocks: unknown[] } | { contentHash: string }, ours?: Y.Doc) {
  const state = await ysweetGetAsUpdate(row.id);
  const doc = docOf(state);
  if (legacySv && liveItemsBelow(doc, legacySv).length > 0) throw new Error('plaintext items are still alive in the doc');
  const ids = { workspaceId: row.workspaceId, canvasId: row.id };
  const rendered = async (s: Uint8Array) => {
    const { content } = await composeMigrationCanvas({ ...ids, template: 'canvasSealedYsweetDoc', inputs: { doc: b64(s) } });
    return { render: envelope(content), hash: content.contentHash };
  };
  const hashOf = async (blocks: unknown[]) =>
    (await composeMigrationCanvas({ ...ids, template: 'canvasPlainBlockNote', returnType: 'blob', inputs: { blocks } })).content.contentHash;
  // a doc written from blocks renders as editorShape; a cloned one as the blocks read from it, which the editor
  // can shape differently (a line break moves to the styled run before it)
  const isWanted = async (hash: string | undefined) => {
    if (!hash) return false;
    if ('contentHash' in intended) return hash === intended.contentHash;
    return hash === (await hashOf(editorShape(intended.blocks))) || hash === (await hashOf(intended.blocks));
  };
  const live = await rendered(state);
  const liveHash = await stateHash(doc);
  const head = { ...live.render, stateHash: liveHash };
  if (await isWanted(live.hash)) return { head, concurrent: false };
  if (ours && liveHash !== (await stateHash(ours)) && covers(doc, ours)) {
    const mine = await rendered(Y.encodeStateAsUpdate(ours));
    if (await isWanted(mine.hash)) return { head, concurrent: true };
  }
  throw new Error('the render does not match the intended content');
}

type Step = { name: string };

/** L1, L2, L3: marker, close sockets, pin the state vector, rebuild under a new key, verify. Returns the head and its baseRev. */
async function migrateLegacy(kind: M1State, row: CanvasRow, step: Step) {
  if (kind === 'L2') {
    const doc = docOf(await ysweetGetAsUpdate(row.id));
    if (hasSealedItems(doc) && !rebuildsKeyed(row)) return finishKeyed(row, doc, step);
  }
  let rev = canvasContentRev(row.content as never);
  const marker = (legacySv: Uint8Array, legacy: unknown[]) => ({ _migrating: 'v1' as const, legacySv: b64(legacySv), legacy: legacy as never, rev: rev + 1 });
  if (kind !== 'L2') {
    step.name = 'marker';
    // under the lock: a server write already past its row read lands first; later ones see the marker and stop
    await withCanvasWriteLock(row.id, async () => {
      const doc = docOf(await ysweetGetAsUpdate(row.id));
      const sv = Y.encodeStateVector(doc);
      const { blocks } = await sourceFor(kind, row, doc, sv);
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
  const source = await sourceFor(kind, row, doc, sv);
  checkText(source.blocks, step);
  await writeCanvasRowContent(row.id, marker(sv, source.blocks), rev);
  rev++;
  // every tab reconnects with this legacySv, so a takeover clones the live doc instead of replacing it
  await ysweetCloseSessions([], [row.id]);

  step.name = 'rebuild';
  // no user token for the target workspace
  // const enc = getEncryptionProvider();
  const ids = { workspaceId: row.workspaceId, canvasId: row.id };
  // await enc.provisionEntity({ entityId: row.workspaceId, orgId: await canvasKeyOrgId(row.workspaceId), entityType: 'WORKSPACE_CANVAS', canvasId: row.id });
  // the pinned plain snapshot goes to Enc as is; a clone copies its body, else `blocks` take its place.
  const { update } = await composeMigrationCanvas({
    ...ids,
    template: 'canvasPlainYsweetDoc',
    inputs: { doc: b64(state), ...(source.clone ? {} : { blocks: source.blocks }) },
  });
  await ysweetUpdateDoc(row.id, update).catch((error: unknown) => {
    if (error instanceof YSweetHttpError && error.status === 413) throw new Error(`y-sweet refused the ${update.byteLength}-byte update (413): raise its max body size`);
    throw error;
  });
  const ours = docOf(state);
  Y.applyUpdate(ours, update);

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
  const ids = { workspaceId: row.workspaceId, canvasId: row.id };
  step.name = kind;
  // The browser's applied tag is sealed in the doc and the backend cannot open it, so a non-empty doc stays manual.
  const update = await withCanvasWriteLock(row.id, async () => {
    // no stored state of the doc at reply time exists, so only an empty doc is known to be unchanged
    const state = await ysweetGetAsUpdate(row.id);
    if (!isEmptyDoc(state)) {
      step.name = 'manual';
      throw new Error('the doc has content the blob would replace: check by hand');
    }
    const { update } = await composeMigrationCanvas({ ...ids, template: 'canvasSealedMarkdown', inputs: { content: envelope(row.content as CanvasBlob), doc: b64(state) } });
    await ysweetUpdateDoc(row.id, update);
    return update;
  });
  step.name = 'verify';
  // The blob's blocks are sealed, so the editor round trip only happens in Enc: check the doc against a render of
  // our own update (markdown also parses to new random block ids each time).
  const { content } = await composeMigrationCanvas({ ...ids, template: 'canvasSealedYsweetDoc', inputs: { doc: b64(update) } });
  if (!content.contentHash) throw new Error('Enc returned no contentHash');
  return { ...(await verify(row, null, { contentHash: content.contentHash }, docOf(update))), baseRev: canvasContentRev(row.content as never) };
}

/** L4: each plaintext version, oldest first. A hash clash keeps the row already there and deletes this one. */
async function resealVersions(row: CanvasRow, versions: VersionRow[], failures: M1Failure[]): Promise<void> {
  for (const v of versions) {
    if (isEncryptedBlob(v.content)) continue;
    if (!Array.isArray(v.content)) {
      failures.push({ canvasId: row.id, step: 'L4', error: `version ${v.id}: content is neither blocks nor a blob` });
      continue;
    }
    const { content } = await composeMigrationCanvas({ workspaceId: row.workspaceId, canvasId: row.id, template: 'canvasPlainBlockNote', returnType: 'blob', inputs: { blocks: v.content as unknown[] } });
    if (!content.contentHash) throw new Error(`version ${v.id}: Enc returned no contentHash`);
    try {
      await syncCanvasVersionObject(row.workspaceId, row.id, v.id, content);
      await resealCanvasMigrationVersion(row.workspaceId, v.id, content as Prisma.InputJsonValue, content.contentHash);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
      await deleteCanvasMigrationVersion(row.workspaceId, v.id);
      // its plain content: the object written above goes with the row
      await syncCanvasVersionObject(row.workspaceId, row.id, v.id, v.content);
      logger.info('[canvas-migration] m1 deleted a duplicate version', { canvasId: row.id, versionId: v.id });
    }
  }
}

type Outcome = { kind: 'skipped' | 'clean' | 'done'; states: string[]; concurrent?: boolean };

async function migrateCanvas(workspaceId: string, canvasId: string, dryRun: boolean, failures: M1Failure[]): Promise<Outcome> {
  const row = await readCanvasRow(workspaceId, canvasId);
  if (!row) return { kind: 'clean', states: [] };
  const lastWrite = Math.max(row.lastEditedAt?.getTime() ?? 0, row.updatedAt.getTime());
  if (Date.now() - lastWrite < QUIET_MS) return { kind: 'skipped', states: [] };

  const step: Step = { name: 'read' };
  try {
    const [state, versions] = await Promise.all([ysweetGetAsUpdate(row.id), readCanvasMigrationVersions(row.workspaceId, row.id)]);
    const head = headState(row, isEmptyDoc(state));
    const oldVersions = versions.filter(v => !isEncryptedBlob(v.content)).length;
    const states = [...(head ? [head] : []), ...(oldVersions ? ['L4'] : [])];
    if (states.length === 0) return { kind: 'clean', states };
    if (dryRun) return { kind: 'done', states };

    let fixed: Awaited<ReturnType<typeof migrateLegacy>> | undefined;
    if (head) {
      fixed = head === 'L5' || head === 'L6' ? await fillEmptyDoc(head, row, step) : await migrateLegacy(head, row, step);
      step.name = 'head';
      const content = { ...fixed.head, rev: fixed.baseRev + 1 };
      // replacing the marker is what clears it; an L3 (also one retried from its marker) joins y-sweet in the same transaction
      if ((head === 'L3' || head === 'L2') && !row.isCollaborative) await writeCanvasEdit(row.id, content, fixed.baseRev, { isCollaborative: true });
      else await writeCanvasRowContent(row.id, content, fixed.baseRev);
    }
    step.name = 'L4';
    await resealVersions(row, versions, failures);
    return { kind: 'done', states, concurrent: fixed?.concurrent };
  } catch (error) {
    const failure = { canvasId, step: step.name, error: error instanceof Error ? error.message : String(error) };
    // the reply needs Enc too: with Enc down this log is the only record
    logger.warn('[canvas-migration] m1 canvas failed', failure);
    failures.push(failure);
    return { kind: 'done', states: [] };
  }
}

/** One page of canvases by id, one workspace at a time, or only those `userIds` created. A stop ends the page; its cursor resumes at the first unfinished canvas. */
export async function runM1(opts: { dryRun: boolean; batchSize: number; cursor: string | null; concurrency: number; userIds?: string[] }) {
  const { workspaceId, rows: page, nextCursor: pageEnd } = await readCanvasMigrationPage(opts.cursor, opts.batchSize, opts.userIds);
  const limit = pLimit(opts.concurrency);
  const failures: M1Failure[] = [];
  const byState: Record<string, number> = {};
  let processed = 0;
  // passed by the cursor: rerun these ids (or a pass from cursor null) once they are quiet
  const skippedIds: string[] = [];
  let clean = 0;
  let stopped = false;
  const verifiedWithConcurrentEdits: string[] = [];
  const finished = new Set<string>();

  await Promise.all(page.map(({ id }) => limit(async () => {
    if (stopped || (stopped = await redisService.exists(CANVAS_MIGRATION_STOP_KEY))) return;
    const out = await migrateCanvas(workspaceId!, id, opts.dryRun, failures);
    finished.add(id);
    if (out.concurrent) verifiedWithConcurrentEdits.push(id);
    if (out.kind === 'skipped') skippedIds.push(id);
    else if (out.kind === 'clean') clean++;
    else processed++;
    for (const s of out.states) byState[s] = (byState[s] ?? 0) + 1;
  })));

  const firstOpen = page.findIndex(c => !finished.has(c.id));
  const nextCursor = firstOpen === -1 ? pageEnd : firstOpen === 0 ? opts.cursor : migrationCursor(workspaceId!, page[firstOpen - 1]!.id);
  return { dryRun: opts.dryRun, processed, skipped: skippedIds.length, skippedIds, clean, byState, failures, verifiedWithConcurrentEdits, stopped, nextCursor, done: !stopped && nextCursor === null };
}

/** What is left, by Prisma counts. L6 needs a y-sweet read per canvas, so only a run (dryRun) counts it. */
export async function statusM1(userIds?: string[]) {
  const { canvases, ...left } = await countCanvasMigrationLeft(userIds);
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
