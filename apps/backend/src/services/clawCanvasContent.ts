import { runComposeTemplate } from '@xyne/transform';
import { isEncryptedBlob, stateHash, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, checkCanvasContentWrite, isCanvasContentKeyed, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { docOf } from '@xyne/transform/utils/canvas';
import { type api, type RouteQuery, type RouteResponse } from '@xyne/spec';
import type { z } from 'zod';
import * as Y from 'yjs';
import { isCanvasRevConflict, writeCanvasEdit } from '@/bypassAcl/ysweetServices';
import { writeArtifactContentTx } from '@/bypassAcl/transactions/SdlcHubService';
import { editTx } from '@/bypassAcl/transactions/SdlcWikiPageStore';
import { DatabaseClient } from '@/database/client';
import { AppError } from '@/middleware/errorHandler';
import { vespaQueue } from '@/queues/vespaQueue';
import { SdlcHubService } from '@/sdlc/SdlcHubService';
import { sdlcWikiPageStore, type PageAction } from '@/sdlc/wiki/SdlcWikiPageStore';
import { canvasAuthService } from '@/services/canvasAuthService';
import { convertBlockNoteToMarkdown, getCanvasUrl } from '@/services/canvasService';
import { getEncryptionProvider, type TransitCaller } from '@/services/encryption';
import { composeCanvasMarkdownEdit } from '@/services/encryption/unreadableBuilder';
import { readCanvasContent, withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { logger } from '@/utils/logger';
import { fileSchema, SubApp } from '@/vespa/src/types';
import type { BlockNoteBlock } from '@/types/blockNoteTypes';

// A canvas's text for Claw (/canvas/claw/:canvasId/content and /write), as the request's user or agent.
// A keyed canvas's text is only ever ciphertext here: the encryption service seals a read to the caller's
// Claw key, and merges an edit into the live doc.

type WriteBody = z.infer<typeof api.canvas.claw.write.body>;
type Sdlc = WriteBody['sdlc'];
type Caller = { id?: string; workspaceId?: string } | undefined;

const sdlcHub = new SdlcHubService();

/** The canvas, when the caller may read it (or edit it). `sdlc` checks the SDLC rules instead of the canvas's own. */
async function canvasFor(user: Caller, canvasId: string, forEdit: boolean, sdlc?: Sdlc) {
  if (!user?.id || !user.workspaceId) throw new AppError('Unauthorized', 401);
  const actor = { userId: user.id, workspaceId: user.workspaceId };
  const canvas = await DatabaseClient.getInstance().canvas.findFirst({
    where: { workspaceId: actor.workspaceId, OR: [{ id: canvasId }, { viewAccessId: canvasId }, { editAccessId: canvasId }] },
    select: { id: true, workspaceId: true, title: true, content: true, metadata: true, isCollaborative: true },
  });
  if (!canvas) throw new AppError('Canvas not found', 404);
  if (sdlc && 'artifact' in sdlc) {
    return { canvas, actor, channelId: (await sdlcHub.requireClawArtifact(actor, canvas.id)).channelId };
  }
  if (sdlc) {
    return { canvas, actor, wikiPage: await sdlcWikiPageStore.requireWritablePage({ ...sdlc.wiki, workspaceId: actor.workspaceId, actorUserId: actor.userId }, canvas.id) };
  }
  const auth = await canvasAuthService.checkCanvasAccess(canvas.id, actor.userId);
  if (!(forEdit ? auth.canEdit : auth.canView)) throw new AppError('Access denied', 403);
  return { canvas, actor };
}

/** The canvas (or its `versionId`) as markdown: sealed to the caller's Claw key when the canvas is keyed. */
export async function readClawCanvas(
  user: Caller,
  canvasId: string,
  { versionId }: RouteQuery<typeof api.canvas.claw.content>,
  { proxyClient }: TransitCaller,
): Promise<RouteResponse<typeof api.canvas.claw.content>> {
  const { canvas } = await canvasFor(user, canvasId, false);
  let content: unknown;
  if (versionId) {
    const version = await DatabaseClient.getInstance().canvasVersion.findFirst({ where: { id: versionId, canvasId: canvas.id }, select: { content: true } });
    if (!version) throw new AppError('Canvas version not found', 404);
    content = version.content;
  } else {
    const live = await readCanvasContent(canvas);
    content = live.encrypted ? live.blob : live.blocks;
  }
  let markdown: string;
  if (isEncryptedBlob(content)) {
    if (proxyClient?.role !== 'claw') throw new AppError('This canvas is answered only to a Claw key', 403);
    markdown = await getEncryptionProvider().canvasMarkdownForClaw({ workspaceId: canvas.workspaceId, canvasId: canvas.id, content, proxyClient: { role: 'claw', version: proxyClient.version } });
  } else {
    markdown = await convertBlockNoteToMarkdown(Array.isArray(content) ? (content as BlockNoteBlock[]) : []);
  }
  return { id: canvas.id, title: canvas.title, url: getCanvasUrl(canvas.id, canvas.workspaceId), markdown, rev: canvasContentRev(canvas.content) };
}

/** Replaces the canvas's text: the live doc first, then the row, with the SDLC side effects `sdlc` asks for. */
export async function writeClawCanvas(user: Caller, canvasId: string, body: WriteBody): Promise<RouteResponse<typeof api.canvas.claw.write>> {
  const { canvas: found } = await canvasFor(user, canvasId, true, body.sdlc);
  // Each edit replaces the whole text: one at a time per canvas, the row read inside.
  return withCanvasWriteLock(found.id, async () => {
    const { title, sdlc, plainMarkdown } = body;
    const { canvas, actor, channelId, wikiPage } = await canvasFor(user, found.id, true, sdlc);
    if (isCanvasMigrating(canvas.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
    const rev = canvasContentRev(canvas.content);
    if (body.baseRev !== undefined && body.baseRev !== rev) throw new AppError('The canvas content changed; read it again and retry', 409, 'CANVAS_REV_CONFLICT');

    const doc = await ysweetGetAsUpdate(canvas.id);
    const input = { workspaceId: canvas.workspaceId, canvasId: canvas.id, doc: Buffer.from(doc).toString('base64') };
    let content: CanvasStoredContent;
    let update: Uint8Array;
    if (isCanvasContentKeyed(canvas)) {
      if (!body.markdown) throw new AppError('This canvas takes only encrypted text', 400, 'CANVAS_CONTENT_MUST_BE_ENCRYPTED');
      const edit = await composeCanvasMarkdownEdit({ ...input, markdown: body.markdown });
      update = edit.update;
      const after = docOf(doc);
      Y.applyUpdate(after, update);
      content = { ...edit.content, stateHash: await stateHash(after), rev } as CanvasStoredContent;
    } else {
      // Stored as plain blocks, so its text can't be taken sealed.
      if (plainMarkdown === undefined) throw new AppError('This canvas has no key: send plainMarkdown', 409, 'CANVAS_NOT_KEYED');
      const edit = JSON.parse(await runComposeTemplate('canvasMarkdownEdit', { markdown: plainMarkdown, doc: input.doc })) as { blocks: CanvasStoredContent; update: string };
      update = Buffer.from(edit.update, 'base64');
      content = edit.blocks;
    }
    const stored = checkCanvasContentWrite(canvas, content, rev);
    await ysweetUpdateDoc(canvas.id, update);

    const answer = { id: canvas.id, title: title ?? canvas.title, url: getCanvasUrl(canvas.id, canvas.workspaceId) };
    // The unreadable layer unwraps a sealed title on write.
    const newTitle = title ? { title: title as unknown as string } : {};
    let artifact: Awaited<ReturnType<typeof writeArtifactContentTx>>['artifact'] | undefined;
    try {
      if (channelId) {
        ({ artifact } = await writeArtifactContentTx(sdlcHub, actor, channelId, canvas.id, stored, rev, newTitle));
      } else if (wikiPage) {
        const page = { action: 'update', canvasId: canvas.id, markdown: '', ...newTitle } as PageAction<'update'>;
        const commit = sdlc && 'wiki' in sdlc ? sdlc.wiki.generationCommit : undefined;
        await editTx(sdlcWikiPageStore, wikiPage.page, page, stored, rev, wikiPage.scope, plainMarkdown ?? '', commit);
      } else {
        const now = new Date();
        await writeCanvasEdit(canvas.id, stored, rev, { ...newTitle, lastEditedBy: actor.userId, lastEditedAt: now, updatedAt: now });
      }
    } catch (error) {
      // The live doc has the edit, so a retry would apply it twice; the row catches up on the next save.
      if (!isCanvasRevConflict(error)) throw error;
      logger.warn('[ClawCanvas] the row is behind the live doc after a concurrent write', { canvasId: canvas.id });
      return { ...answer, title: canvas.title, persisted: false };
    }
    await vespaQueue
      .addJob({ schema: fileSchema, jobType: 'feed', docId: canvas.id, userId: actor.userId, workspaceId: canvas.workspaceId, app: SubApp.CANVAS })
      .catch((error) => logger.warn('[ClawCanvas] feed enqueue failed', { canvasId: canvas.id, error }));
    return { ...answer, ...(artifact ? { artifact } : {}) };
  });
}
