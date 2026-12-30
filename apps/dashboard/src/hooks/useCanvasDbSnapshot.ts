import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { ReadonlyJSONValue } from '@rocicorp/zero';
import type { YSweetProvider } from '@y-sweet/client';
import { canvasCipherFor } from '@xyne/crypto/canvasContentCipher';
import type { CanvasContentKeys } from '@xyne/crypto/canvasKeys';
import {
  isEncryptedBlob,
  stateHash,
  type CanvasBlob,
  type CanvasStoredContent,
  canvasAnchorAad,
  openBlob,
  openCanvasContent,
  sealCanvasContent,
} from '@xyne/crypto/canvasBlob';
import { useZero } from './useZero';
import { canvasContentRev as revOf } from '@xyne/shared/zero/mutators';
import { mutators } from '../zero/mutators';
import { queries } from '../zero/queries';
import { parseSealedText } from '../utils/canvasDbSnapshot';
import { logger, Event } from '../utils/logger';

const WRITE_TRIES = 3;
const AUTHORITATIVE_POLL_MS = 250;
const AUTHORITATIVE_WAIT_MS = 15_000;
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

/**
 * The apply of a markdown reply on a keyed canvas. Content reads come from the live doc, so the
 * row is written only when a reply is applied or a plain copy gets sealed.
 */
export function useCanvasDbSnapshot({
  docId,
  doc,
  provider,
  editor,
  content,
  canWrite,
  ready,
  replaceBlocks,
}: UseCanvasDbSnapshotOptions): void {
  const z = useZero();
  const contentRef = useRef(content);
  contentRef.current = content;
  const busyRef = useRef(false);
  const doneRef = useRef<{ keyed?: boolean; reply?: string }>({});
  const [rerun, setRerun] = useState(0);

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
    async (keys: CanvasContentKeys): Promise<void> => {
      let row = await readRow();
      for (let tries = 0; tries < WRITE_TRIES; tries++) {
        const reply = replyOf(row);
        if (reply) await applyReply(keys, reply);
        const sent = await writeOnce(keys, revOf(row));
        if (sent === null) return;
        row = await authoritativeRow(sent);
      }
      throw new Error('CANVAS_REV_CONFLICT');
    },
    [applyReply, authoritativeRow, readRow, writeOnce],
  );

  const keyedOpen = useCallback(
    async (keys: CanvasContentKeys): Promise<void> => {
      if (!editor) return;
      const row = contentRef.current;
      if (replyOf(row)) return write(keys);
      const blob = isEncryptedBlob(row) ? row : null;
      const opened = blob ? await openCanvasContent(keys, docId, blob) : null;
      // A copy or duplicate arrives as DB content only.
      const source = opened?.blocks ?? (Array.isArray(row) ? row : null);
      if (source?.length && isDocumentEmpty(editor.document)) {
        // a new copy's doc is filled by the server after commit: filling it here too doubles every block.
        const wait =
          revOf(row) <= 2 ? COPY_FILL_WAIT_MS - (Date.now() - (await readUpdatedAt())) : 0;
        // the server fill failed: the copy goes in, before what the user typed during the wait.
        if (!(wait > 0 && (await docUpdatedWithin(doc, provider, wait))))
          replaceBlocks(
            isDocumentEmpty(editor.document) ? source : [...source, ...editor.document],
          );
      }
      if (!blob) return write(keys);
    },
    [doc, docId, editor, provider, readUpdatedAt, replaceBlocks, write],
  );

  useEffect(() => {
    if (!ready || !canWrite || !editor || content === undefined || busyRef.current) return;
    const keys = canvasCipherFor(docId)?.keys;
    if (!keys) return;
    const done = doneRef.current;
    // a markdown reply that lands while the canvas is open is applied too, once.
    const reply = replyOf(content)?.data;
    if (done.keyed && (!reply || done.reply === reply)) return;
    done.keyed = true;
    if (reply) done.reply = reply;
    busyRef.current = true;
    void keyedOpen(keys)
      .catch((error: unknown) => {
        logger.error(Event.CANVAS_SAVE_FAILED, {
          canvasId: docId,
          phase: 'keyed',
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        busyRef.current = false;
        // The socket may have reconnected with the key while this ran.
        setRerun(n => n + 1);
      });
  }, [canWrite, content, docId, editor, keyedOpen, ready, rerun]);
}

/** the plaintext of a comment's `anchorText`; plaintext passes, a sealed one opens. */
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
