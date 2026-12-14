import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { ReadonlyJSONValue } from '@rocicorp/zero';
import { EVENT_LOCAL_CHANGES, type YSweetProvider } from '@y-sweet/client';
import type { Awareness } from 'y-protocols/awareness';
import { fromBase64, toBase64 } from '@xyne/shared';
import { canvasCipherFor } from '@xyne/shared/crypto/canvasContentCipher';
import type { CanvasContentKeys } from '@xyne/shared/crypto/canvasKeys';
import {
  isEncryptedBlob,
  stateHash,
  type CanvasBlob,
  type CanvasMigratingMarker,
  type CanvasStoredContent,
  canvasAnchorAad,
  canvasContentHash,
  openBlob,
  openCanvasContent,
  sealCanvasContent,
  sealCanvasVersion,
} from '@xyne/shared/crypto/canvasBlob';
import { useZero } from './useZero';
import { isCanvasMigrating, canvasContentRev as revOf } from '@xyne/shared/zero/mutators';
import { mutators } from '../zero/mutators';
import { queries } from '../zero/queries';
import { canvasService } from '../services/Canvas/canvasService';
import {
  liveLegacyItems,
  parseSealedText,
  rebuildWithoutLegacy,
  registerCanvasWriter,
  trackCanvasWrite,
} from '../utils/canvasDbSnapshot';
import { normalizeCanvasContent, stableStringifyCanvasContent } from '../utils/canvasVersioning';
import { logger, Event } from '../utils/logger';

const WRITE_DEBOUNCE_MS = 5000;
const WRITE_TRIES = 3;
const WRITE_BACKOFF_MAX_MS = 120_000;
const AUTHORITATIVE_POLL_MS = 250;
const AUTHORITATIVE_WAIT_MS = 15_000;
const YSWEET_ACK_MS = 30_000;
const MIGRATION_TAKEOVER_MS = 60_000;
// the server fills a new copy's doc right after its commit; a tab that opens it sooner waits this long for that.
const COPY_FILL_WAIT_MS = 30_000;
// the `data` prefix (its random IV) of the reply this doc already holds, so one tab applies it.
const APPLIED = 'canvasDb';

interface SnapshotEditor {
  document: unknown[];
  blocksToMarkdownLossy: (blocks?: never[]) => string;
  tryParseMarkdownToBlocks: (markdown: string) => unknown[];
}

interface UseCanvasDbSnapshotOptions {
  docId: string;
  doc: Y.Doc;
  provider: YSweetProvider | null;
  editor: SnapshotEditor | null;
  /** The `canvases.content` row value; undefined while it loads. */
  content: CanvasStoredContent | ReadonlyJSONValue | undefined;
  /** From the `/canvas/open` reply: no migration marker or migration while it is false. */
  migrationEnabled: boolean;
  awareness: Awareness | null;
  /** Edit access (not the `editable` prop): viewers never write. */
  canWrite: boolean;
  /** Editor mounted and the socket synced. */
  ready: boolean;
  replaceBlocks: (blocks: unknown[]) => void;
}

/** True when the doc got an update from `origin` (the socket) before `ms` passed. */
const docUpdatedWithin = (doc: Y.Doc, origin: unknown, ms: number): Promise<boolean> =>
  new Promise(resolve => {
    const done = (updated: boolean): void => {
      clearTimeout(timer);
      doc.off('update', onUpdate);
      resolve(updated);
    };
    const onUpdate = (_update: Uint8Array, from: unknown): void => {
      if (from === origin) done(true);
    };
    const timer = setTimeout(() => done(false), ms);
    doc.on('update', onUpdate);
  });

export const isDocumentEmpty = (blocks: unknown[]): boolean => {
  const first = blocks[0] as { type?: string; content?: unknown } | undefined;
  return (
    blocks.length === 0 ||
    (blocks.length === 1 &&
      first?.type === 'paragraph' &&
      (!first.content || (Array.isArray(first.content) && first.content.length === 0)))
  );
};

const replyOf = (row: CanvasStoredContent | ReadonlyJSONValue | undefined): CanvasBlob | null =>
  isEncryptedBlob(row) && row.apply === 'markdown' ? row : null;

const ySweetConfirmed = (provider: YSweetProvider | null): Promise<void> =>
  new Promise((resolve, reject) => {
    if (!provider) return reject(new Error('No canvas connection'));
    if (!provider.hasLocalChanges) return resolve();
    const onChanges = (pending: boolean): void => {
      if (pending) return;
      clearTimeout(timer);
      provider.off(EVENT_LOCAL_CHANGES, onChanges);
      resolve();
    };
    const timer = setTimeout(() => {
      provider.off(EVENT_LOCAL_CHANGES, onChanges);
      reject(new Error('Y-Sweet did not confirm the rebuilt canvas'));
    }, YSWEET_ACK_MS);
    provider.on(EVENT_LOCAL_CHANGES, onChanges);
  });

/**
 * Keeps `canvases.content` in step with the live doc: lazy migration, repair on
 * open, apply of a markdown reply, and the write 5 s after the last local change.
 */
export function useCanvasDbSnapshot({
  docId,
  doc,
  provider,
  editor,
  content,
  migrationEnabled,
  awareness,
  canWrite,
  ready,
  replaceBlocks,
}: UseCanvasDbSnapshotOptions): boolean {
  const z = useZero();
  const contentRef = useRef(content);
  contentRef.current = content;
  const busyRef = useRef(false);
  const doneRef = useRef<{ legacy?: boolean; keyed?: boolean; reply?: string }>({});
  const migratedHereRef = useRef(false);
  const [rerun, setRerun] = useState(0);
  const [peers, setPeers] = useState(0);
  const [migrationFailed, setMigrationFailed] = useState(false);

  useEffect(() => {
    if (!awareness) return;
    const count = (): void => setPeers(awareness.getStates().size - 1);
    count();
    awareness.on('change', count);
    return (): void => awareness.off('change', count);
  }, [awareness]);

  const readRow = useCallback(async (): Promise<
    CanvasStoredContent | ReadonlyJSONValue | undefined
  > => {
    const row = await z.run(queries.getCanvas({ canvasId: docId }), { type: 'complete' });
    return (row as { content?: CanvasStoredContent | ReadonlyJSONValue } | undefined)?.content;
  }, [docId, z]);

  const readUpdatedAt = useCallback(async (): Promise<number> => {
    const row = await z.run(queries.getCanvas({ canvasId: docId }), { type: 'complete' });
    return Number((row as { updatedAt?: unknown } | undefined)?.updatedAt ?? 0);
  }, [docId, z]);

  const applyReply = useCallback(
    async (keys: CanvasContentKeys, reply: CanvasBlob): Promise<void> => {
      if (!editor) return;
      const applied = doc.getMap<string>(APPLIED);
      const tag = reply.data.slice(0, 16);
      if (applied.get('reply') === tag) return;
      const { markdown } = await openCanvasContent(keys, docId, reply);
      if (applied.get('reply') === tag) return;
      doc.transact(() => {
        applied.set('reply', tag);
        replaceBlocks(editor.tryParseMarkdownToBlocks(markdown));
      });
    },
    [doc, docId, editor, replaceBlocks],
  );

  // one CAS write on `rev`; on CANVAS_REV_CONFLICT returns the sent blob's `data`, else null.
  const writeOnce = useCallback(
    async (keys: CanvasContentKeys, baseRev: number): Promise<string | null> => {
      if (!editor) return null;
      const blocks = JSON.parse(JSON.stringify(editor.document)) as unknown[];
      // Taken with `blocks`, before any await, so both describe the same state.
      const hash = stateHash(doc);
      const markdown = editor.blocksToMarkdownLossy(blocks as never[]);
      const blob = await sealCanvasContent(keys, docId, blocks, markdown, await hash);
      const args = {
        id: docId,
        content: blob as unknown as ReadonlyJSONValue,
        baseRev,
        timestamp: Date.now(),
      };
      const result = await z.mutate(mutators.canvas.update(args)).server;
      if (result.type !== 'error') return null;
      if (result.error.message.includes('CANVAS_REV_CONFLICT')) return blob.data;
      throw new Error(result.error.message);
    },
    [doc, docId, editor, z],
  );

  // The local row holds the rejected optimistic write until the server's poke drops it.
  const authoritativeRow = useCallback(
    async (sent: string): Promise<CanvasStoredContent | ReadonlyJSONValue | undefined> => {
      const until = Date.now() + AUTHORITATIVE_WAIT_MS;
      let row = await readRow();
      while ((row as { data?: unknown } | undefined)?.data === sent && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, AUTHORITATIVE_POLL_MS));
        row = await readRow();
      }
      return row;
    },
    [readRow],
  );

  // A newer markdown reply goes into the doc before the doc is written over it. `baseRev` comes from the
  // local row, so the optimistic mutator never conflicts with this client's own pending write.
  const write = useCallback(
    (keys: CanvasContentKeys, finishing = false): Promise<void> =>
      trackCanvasWrite(
        docId,
        (async (): Promise<void> => {
          let row = await readRow();
          for (let tries = 0; tries < WRITE_TRIES; tries++) {
            // only the migration's own write replaces its marker; a stale tab's would drop legacySv.
            if (!finishing && isCanvasMigrating(row)) return;
            const reply = replyOf(row);
            if (reply) await applyReply(keys, reply);
            const sent = await writeOnce(keys, revOf(row));
            if (sent === null) return;
            row = await authoritativeRow(sent);
          }
          throw new Error('CANVAS_REV_CONFLICT');
        })(),
      ),
    [applyReply, authoritativeRow, docId, readRow, writeOnce],
  );
  // useZero returns a new proxy each render, so `write` does too; the write effect must not re-run on it.
  const writeRef = useRef(write);
  writeRef.current = write;

  // no plaintext version of a migrated canvas stays in the DB.
  const resealVersions = useCallback(
    async (keys: CanvasContentKeys): Promise<void> => {
      const versions = (await z.run(queries.canvasVersions({ canvasId: docId }), {
        type: 'complete',
      })) as unknown as { id: string; content: CanvasStoredContent | ReadonlyJSONValue }[];
      const sealedByHash = new Map<string, { id: string; content: CanvasBlob }>();
      for (const version of versions) {
        if (isEncryptedBlob(version.content) && version.content.contentHash) {
          sealedByHash.set(version.content.contentHash, {
            id: version.id,
            content: version.content,
          });
        }
      }
      for (const version of versions) {
        if (!editor || !Array.isArray(version.content)) continue;
        const blocks = normalizeCanvasContent(version.content);
        // a v2 version blob, as a new save makes: M2 copies it to GCS and its hash dedupes with saves.
        const sealed = await sealCanvasVersion(keys, docId, blocks);
        const contentHash = sealed.contentHash as string;
        const holder = sealedByHash.get(contentHash);
        let duplicateOf: string | undefined;
        if (holder) {
          const opened = await openCanvasContent(keys, docId, holder.content).catch(() => null);
          if (
            !opened?.blocks ||
            stableStringifyCanvasContent(normalizeCanvasContent(opened.blocks)) !==
              stableStringifyCanvasContent(blocks)
          ) {
            logger.error(Event.CANVAS_SAVE_FAILED, {
              canvasId: docId,
              phase: 'reseal',
              versionId: version.id,
              error: `contentHash clash with version ${holder.id}, content differs`,
            });
            continue;
          }
          duplicateOf = holder.id;
        }
        const result = await z.mutate(
          mutators.canvasVersion.reseal({
            id: version.id,
            content: sealed as unknown as ReadonlyJSONValue,
            contentHash,
            timestamp: Date.now(),
            ...(duplicateOf && { duplicateOf }),
          }),
        ).server;
        // one bad version must not hold the canvas: it stays plaintext and the next open retries it.
        if (result.type === 'error') {
          logger.error(Event.CANVAS_SAVE_FAILED, {
            canvasId: docId,
            phase: 'reseal',
            versionId: version.id,
            error: result.error.message,
          });
        } else if (!duplicateOf) {
          sealedByHash.set(contentHash, { id: version.id, content: sealed });
        }
      }
    },
    [docId, editor, z],
  );

  const legacyOpen = useCallback(async (): Promise<void> => {
    if (!editor) return;
    const row = contentRef.current;
    if (isEncryptedBlob(row)) return;
    const legacySv = toBase64(Y.encodeStateVector(doc));
    // Written before the key exists: a crash after it leaves a marker the next editor resumes.
    if (!(isCanvasMigrating(row) && row.legacySv === legacySv)) {
      const args = {
        id: docId,
        content: {
          _migrating: 'v1',
          legacySv,
          legacy: JSON.parse(JSON.stringify(editor.document)) as ReadonlyJSONValue,
        },
        baseRev: revOf(row),
        timestamp: Date.now(),
      };
      const result = await z.mutate(mutators.canvas.update(args)).server;
      if (result.type === 'error') throw new Error(result.error.message);
    }
    // The backend closes every socket of the doc; the reconnect brings the key (keyedOpen).
    const { canvasContentKey } = await canvasService.openCanvas({ docId, migrate: true });
    if (canvasContentKey) migratedHereRef.current = true;
    else setMigrationFailed(true);
  }, [doc, docId, editor, z]);

  // end: no legacy item may stay alive in Y-Sweet once the marker is gone.
  const finishMigration = useCallback(
    async (keys: CanvasContentKeys, marker: CanvasMigratingMarker): Promise<void> => {
      const cipher = canvasCipherFor(docId);
      // Only a socket that passed legacy items through shows their real text.
      const shown =
        migratedHereRef.current ||
        (cipher?.legacySv !== undefined && toBase64(cipher.legacySv) === marker.legacySv);
      const legacySv = fromBase64(marker.legacySv);
      // already rebuilt (by M1, or a tab that stopped before its write): the keyed edits made since stay.
      const rebuilt =
        doc.getXmlFragment('document-store').length > 0 &&
        liveLegacyItems(doc, legacySv).length === 0;
      if (!rebuilt) {
        rebuildWithoutLegacy(doc, legacySv);
        if (!shown) replaceBlocks(marker.legacy);
      }
      await ySweetConfirmed(provider);
      await resealVersions(keys);
      await write(keys, true);
    },
    [doc, docId, provider, replaceBlocks, resealVersions, write],
  );

  const keyedOpen = useCallback(
    async (keys: CanvasContentKeys): Promise<void> => {
      if (!editor) return;
      const row = contentRef.current;
      if (isCanvasMigrating(row)) {
        // the tab that wrote the marker finishes it; another editor only after it went quiet.
        const wait = migratedHereRef.current
          ? 0
          : MIGRATION_TAKEOVER_MS - (Date.now() - (await readUpdatedAt()));
        if (wait > 0) {
          setTimeout(() => {
            doneRef.current.keyed = false;
            setRerun(n => n + 1);
          }, wait);
          return;
        }
        return finishMigration(keys, row);
      }
      // resume: a migration that ended with plaintext versions left.
      await resealVersions(keys);
      if (replyOf(row)) return write(keys);
      const blob = isEncryptedBlob(row) ? row : null;
      const opened = blob ? await openCanvasContent(keys, docId, blob) : null;
      // A copy or duplicate arrives as DB content only.
      const source = opened?.blocks ?? (Array.isArray(row) ? row : null);
      if (source?.length && isDocumentEmpty(editor.document)) {
        // a new copy's doc is filled by the server after commit: filling it here too doubles every block.
        const wait =
          revOf(row) <= 2 ? COPY_FILL_WAIT_MS - (Date.now() - (await readUpdatedAt())) : 0;
        // what the user typed during the wait stays.
        if (
          !(wait > 0 && (await docUpdatedWithin(doc, provider, wait))) &&
          isDocumentEmpty(editor.document)
        )
          replaceBlocks(source);
      }
      if (!blob) return write(keys);
      // a tab closed before its debounced write. Yjs history alone (type, then delete) is no change.
      if (blob.contentHash && blob.stateHash === (await stateHash(doc))) return;
      const blocks = JSON.parse(JSON.stringify(editor.document)) as unknown[];
      const now = await canvasContentHash(
        keys,
        blocks,
        editor.blocksToMarkdownLossy(blocks as never[]),
      );
      if (blob.contentHash !== now) await write(keys);
    },
    [
      doc,
      docId,
      editor,
      finishMigration,
      provider,
      readUpdatedAt,
      replaceBlocks,
      resealVersions,
      write,
    ],
  );

  useEffect(() => {
    if (!ready || !canWrite || !editor || content === undefined || busyRef.current) return;
    const keys = canvasCipherFor(docId)?.keys ?? null;
    const done = doneRef.current;
    let job: Promise<void>;
    if (keys) {
      // a markdown reply that lands while the canvas is open is applied too, once.
      const reply = replyOf(content)?.data;
      if (done.keyed && (!reply || done.reply === reply)) return;
      done.keyed = true;
      if (reply) done.reply = reply;
      job = keyedOpen(keys);
    } else {
      // a collaborator's plaintext edit must not race the marker and the key.
      if (done.legacy || !migrationEnabled || peers > 0) return;
      done.legacy = true;
      job = legacyOpen();
    }
    busyRef.current = true;
    void job
      .catch((error: unknown) => {
        setMigrationFailed(true);
        logger.error(Event.CANVAS_SAVE_FAILED, {
          canvasId: docId,
          phase: keys ? 'keyed' : 'legacy',
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        busyRef.current = false;
        // The socket may have reconnected with the key while this ran.
        setRerun(n => n + 1);
      });
  }, [
    canWrite,
    content,
    docId,
    editor,
    keyedOpen,
    legacyOpen,
    migrationEnabled,
    peers,
    ready,
    rerun,
  ]);

  // Writes 5 s after the last local change, and when the page hides. Remote changes come from the
  // provider and are written by their own tab.
  useEffect(() => {
    if (!canWrite) return;
    let pending: { keys: CanvasContentKeys; timer: ReturnType<typeof setTimeout> } | null = null;
    let failures = 0;
    const flush = (): void => {
      if (!pending) return;
      clearTimeout(pending.timer);
      const { keys } = pending;
      pending = null;
      writeRef.current(keys).then(
        () => {
          failures = 0;
        },
        (error: unknown) => {
          failures++;
          logger.error(Event.CANVAS_SAVE_FAILED, {
            canvasId: docId,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
    };
    const onUpdate = (_update: Uint8Array, origin: unknown): void => {
      // Captured now: the key is dropped on close, before this hook's cleanup flushes.
      const keys = canvasCipherFor(docId)?.keys;
      // No write mid-migration: the blob ends it, only after every version is re-sealed.
      if (origin === provider || !keys || busyRef.current) return;
      if (isCanvasMigrating(contentRef.current)) return;
      if (pending) clearTimeout(pending.timer);
      const delay = Math.min(WRITE_DEBOUNCE_MS * 2 ** failures, WRITE_BACKOFF_MAX_MS);
      pending = { keys, timer: setTimeout(flush, delay) };
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') flush();
    };
    doc.on('update', onUpdate);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    const unregister = registerCanvasWriter(docId, flush);
    return (): void => {
      doc.off('update', onUpdate);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
      unregister();
    };
  }, [canWrite, doc, docId, provider]);

  // True while this editor will migrate (or is migrating) the canvas: its plaintext doc stays hidden
  // until the sealed blob replaces the row. With no key and a peer this tab never migrates: show the doc.
  const hasKeys = !!canvasCipherFor(docId)?.keys;
  return (
    canWrite &&
    migrationEnabled &&
    !migrationFailed &&
    content !== undefined &&
    !isEncryptedBlob(content) &&
    (hasKeys || peers === 0)
  );
}

/** the plaintext of a comment's `anchorText`; legacy plaintext passes, a sealed one opens. */
export function useOpenedAnchorText(
  canvasId: string,
  threadId: string | undefined,
  anchorText: string | null | undefined,
): string | null | undefined {
  const [opened, setOpened] = useState<{ from: string; text: string } | null>(null);
  useEffect(() => {
    const sealed = anchorText ? parseSealedText(anchorText) : null;
    const keys = canvasCipherFor(canvasId)?.keys;
    if (!anchorText || !sealed || !threadId || !keys) return;
    let live = true;
    void openBlob(keys, canvasAnchorAad(canvasId, threadId), sealed)
      .then(text => {
        if (live) setOpened({ from: anchorText, text });
      })
      .catch(() => undefined);
    return (): void => {
      live = false;
    };
  }, [anchorText, canvasId, threadId]);
  if (!anchorText || !parseSealedText(anchorText)) return anchorText;
  return opened?.from === anchorText ? opened.text : null;
}
