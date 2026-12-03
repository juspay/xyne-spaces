import { api } from '@xyne/shared';
import { isEncryptedBlob, type CanvasBlob, type CanvasBlocks, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, checkCanvasContentWrite } from '@xyne/shared/zero/mutators';
import { readCanvasAs, updateCanvasAs } from '@/controllers/canvasController';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import { DatabaseClient } from '@/database/client';
import { canvasAuthService } from '@/services/canvasAuthService';
import { convertBlockNoteToMarkdown, getCanvasUrl } from '@/services/canvasService';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { logger } from '@/utils/logger';
import { isMigrating, readCanvasContent } from '@/utils/canvasContentWriter';
import { ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { SdlcHubService } from '@/sdlc/SdlcHubService';
import { sdlcWikiPageStore, type PageAction } from '@/sdlc/wiki/SdlcWikiPageStore';
import { writeArtifactContentTx } from '@/bypassAcl/transactions/SdlcHubService';
import { editTx } from '@/bypassAcl/transactions/SdlcWikiPageStore';
import { writeCanvasEdit } from '@/bypassAcl/ysweetServices';

// ─── Internal canvas read/update (/internal/canvas/view/:canvasId): S2S key, for Claw's MCP ─────
// ─── tools. They act for the user named by `x-user-id`, with the SDK route's answers. ──────────

/**
 * The acting user from `x-user-id` (the Express route's attachInternalUser). Without it the
 * app's errorHandler answered a 500 with this message, as it still does.
 */
async function internalUser(input: CheckInput<unknown>): Promise<{ id: string }> {
  const userId = input.headers['x-user-id'] as string | undefined;
  if (!userId) throw new AppError('x-user-id header is required', 500);
  return { id: userId };
}

const options = { checks: { internalUser } };

/** GET /internal/canvas/view/:canvasId: the canvas as Markdown, when the acting user can view it. */
export const internalCanvasRead = controller(api.internal.canvas.read, options, async ({ params, access }) => {
  const answer = await readCanvasAs(access.internalUser, params.canvasId);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

/** PATCH /internal/canvas/view/:canvasId: replaces the canvas's Markdown, when the acting user can edit it. */
export const internalCanvasUpdate = controller(api.internal.canvas.update, options, async ({ params, body, access }) => {
  const answer = await updateCanvasAs(access.internalUser, params.canvasId, body);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

// ─── Keyed canvases (/internal/canvas/:canvasId/...): claw-auth reads and writes them, ────────
// ─── the backend never decrypts. Actor = `x-user-id`, or the canvas creator for `?as=creator`. ──

const sdlcHub = new SdlcHubService();

type SdlcScope =
  | { artifact: true }
  | { wiki: { channelId: string; workspaceId?: string; repoId?: string; generationCommit?: string } };

type ContentQuery = { forEdit?: unknown; versionId?: unknown; sdlc?: unknown; channelId?: unknown; repoId?: unknown; as?: unknown };

/** checked by the handler; `content` is ciphertext (keyed) or blocks (legacy). */
type WriteBody = {
  update?: unknown;
  content?: CanvasBlob | CanvasBlocks;
  title?: unknown;
  markdown?: unknown;
  sdlc?: { artifact?: unknown; wiki?: Record<string, unknown> };
  baseRev?: unknown;
};

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function sdlcFromQuery(q: ContentQuery): SdlcScope | undefined {
  if (q.sdlc === 'artifact') return { artifact: true };
  if (q.sdlc !== 'wiki') return undefined;
  const channelId = str(q.channelId);
  if (!channelId) throw new AppError('sdlc=wiki needs channelId', 400);
  const repoId = str(q.repoId);
  return { wiki: { channelId, ...(repoId ? { repoId } : {}) } };
}

function sdlcFromBody(s: WriteBody['sdlc']): SdlcScope | undefined {
  if (s === undefined) return undefined;
  if (s?.artifact === true) return { artifact: true };
  const channelId = str(s?.wiki?.channelId);
  if (!channelId) throw new AppError('sdlc must be { artifact: true } or { wiki: { channelId } }', 400);
  const { workspaceId, repoId, generationCommit } = s.wiki ?? {};
  return {
    wiki: {
      channelId,
      ...(str(workspaceId) ? { workspaceId: workspaceId as string } : {}),
      ...(str(repoId) ? { repoId: repoId as string } : {}),
      ...(str(generationCommit) ? { generationCommit: generationCommit as string } : {}),
    },
  };
}

/** `sdlc` swaps canvas ACL for the rules of the old SDLC section routes. */
async function authorize(
  input: { canvasId: string; as: unknown; userId: unknown },
  forEdit: boolean,
  sdlc: SdlcScope | undefined,
) {
  const prisma = DatabaseClient.getInstance();
  const requested = input.canvasId;
  const canvas = await prisma.canvas.findFirst({
    where: { OR: [{ id: requested }, { viewAccessId: requested }, { editAccessId: requested }] },
    select: { id: true, workspaceId: true, title: true, content: true, metadata: true, isCollaborative: true, createdBy: true },
  });
  if (!canvas) throw new AppError('Canvas not found', 404);
  const actorId = input.as === 'creator' ? canvas.createdBy : str(input.userId);
  if (!actorId) throw new AppError('x-user-id header is required', 400);
  const actor = { userId: actorId, workspaceId: canvas.workspaceId };

  let channelId: string | undefined;
  if (sdlc && 'artifact' in sdlc) {
    channelId = (await sdlcHub.requireClawArtifact(actor, canvas.id)).channelId;
  } else if (sdlc) {
    if (sdlc.wiki.workspaceId && sdlc.wiki.workspaceId !== canvas.workspaceId) throw new AppError('Access denied', 403);
    await sdlcWikiPageStore.requireWritablePage({ ...sdlc.wiki, workspaceId: canvas.workspaceId, actorUserId: actorId }, canvas.id);
  } else {
    const auth = await canvasAuthService.checkCanvasAccess(canvas.id, actorId);
    if (!(forEdit ? auth.canEdit : auth.hasAccess)) throw new AppError('Access denied', 403);
  }
  return { canvas, actor, channelId };
}

function contentError(error: unknown, op: string): ContractError {
  if (error instanceof ContractError) return error;
  if (error instanceof AppError) {
    return new ContractError(error.statusCode, { error: error.message, ...(error.code ? { code: error.code } : {}) });
  }
  logger.error(`[InternalCanvas] ${op} failed:`, error);
  return new ContractError(500, { error: `Failed to ${op} canvas` });
}

/** GET /internal/canvas/:canvasId/content: the DB JSON as ciphertext (keyed) or markdown (legacy); `forEdit` adds the Y-Sweet state. */
export const internalCanvasContent = controller(api.internal.canvas.content, async ({ params, query, headers }) => {
  try {
    const forEdit = query.forEdit === '1';
    const { canvas } = await authorize({ canvasId: params.canvasId, as: query.as, userId: headers['x-user-id'] }, forEdit, sdlcFromQuery(query));
    const versionId = str(query.versionId);
    const reply: {
      id: string;
      workspaceId: string;
      title: string;
      url: string;
      content: CanvasBlob | null;
      markdown?: string;
      migrating?: true;
      state?: string;
    } = {
      id: canvas.id,
      workspaceId: canvas.workspaceId,
      title: canvas.title,
      url: getCanvasUrl(canvas.id, canvas.workspaceId),
      content: null,
    };

    if (versionId) {
      const version = await DatabaseClient.getInstance().canvasVersion.findFirst({ where: { id: versionId, canvasId: canvas.id }, select: { content: true } });
      if (!version) throw new AppError('Canvas version not found', 404);
      if (isEncryptedBlob(version.content)) reply.content = version.content;
      else reply.markdown = await convertBlockNoteToMarkdown(Array.isArray(version.content) ? version.content : []);
    } else {
      const content = await readCanvasContent(canvas, { strict: forEdit });
      if (content.encrypted) reply.content = content.blob;
      else reply.markdown = await convertBlockNoteToMarkdown(content.blocks);
      if (isMigrating(canvas.content)) reply.migrating = true;
    }
    if (forEdit) reply.state = Buffer.from(await ysweetGetAsUpdate(canvas.id)).toString('base64');
    return reply;
  } catch (error) {
    throw contentError(error, 'read');
  }
});

/**
 * POST /internal/canvas/:canvasId/write: claw-auth's edit, already encrypted when the canvas is
 * keyed. Y-Sweet first, then the DB JSON with the SDLC side effects. Never plaintext over a blob.
 */
export const internalCanvasWrite = controller(api.internal.canvas.write, async ({ params, query, headers, body }) => {
  try {
    const { update, content, title, markdown, sdlc: rawSdlc, baseRev } = (body ?? {}) as WriteBody;
    const keyed = isEncryptedBlob(content);
    if (typeof update !== 'string' || (!keyed && !Array.isArray(content))) {
      throw new AppError('update (base64) and content (blob or blocks) are required', 400);
    }
    if (title !== undefined && typeof title !== 'string') throw new AppError('title must be a string', 400);
    if (baseRev !== undefined && !(Number.isInteger(baseRev) && (baseRev as number) >= 0)) throw new AppError('baseRev must be an integer >= 0', 400);
    const sdlc = sdlcFromBody(rawSdlc);
    const { canvas, actor, channelId } = await authorize({ canvasId: params.canvasId, as: query.as, userId: headers['x-user-id'] }, true, sdlc);
    if (isMigrating(canvas.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
    // checked before the Y-Sweet write; the DB writes below are conditional on the same rev.
    let stored: CanvasStoredContent;
    try {
      stored = checkCanvasContentWrite(canvas, content!, baseRev as number | undefined);
    } catch (error) {
      const code = (error as Error).message.split(':')[0];
      throw new AppError((error as Error).message, code === 'CANVAS_REV_CONFLICT' ? 409 : 400, code);
    }
    const rev = canvasContentRev(canvas.content);

    await ysweetUpdateDoc(canvas.id, new Uint8Array(Buffer.from(update, 'base64')));

    let artifact: Awaited<ReturnType<typeof writeArtifactContentTx>>['artifact'] | undefined;
    if (sdlc && 'artifact' in sdlc) {
      ({ artifact } = await writeArtifactContentTx(sdlcHub, actor, channelId!, canvas.id, stored, rev, title ? { title } : {}));
    } else if (sdlc) {
      const wiki = { ...sdlc.wiki, workspaceId: canvas.workspaceId, actorUserId: actor.userId };
      const { scope, page: existing } = await sdlcWikiPageStore.requireWritablePage(wiki, canvas.id);
      const page = { action: 'update', canvasId: canvas.id, markdown: '', ...(title ? { title } : {}) } as PageAction<'update'>;
      // the version is a copy of `stored`; a legacy one hashes the markdown, as before.
      await editTx(sdlcWikiPageStore, existing, page, stored, rev, scope, typeof markdown === 'string' ? markdown : '', sdlc.wiki.generationCommit);
    } else {
      const now = new Date();
      await writeCanvasEdit(canvas.id, stored, rev, { ...(title ? { title } : {}), lastEditedBy: actor.userId, lastEditedAt: now, updatedAt: now });
    }
    await vespaQueue
      .addJob({ schema: fileSchema, jobType: 'feed', docId: canvas.id, userId: actor.userId, workspaceId: canvas.workspaceId, app: SubApp.CANVAS })
      .catch((error) => logger.warn('[InternalCanvas] feed enqueue failed', { canvasId: canvas.id, error }));

    return { id: canvas.id, title: title || canvas.title, url: getCanvasUrl(canvas.id, canvas.workspaceId), ...(artifact ? { artifact } : {}) };
  } catch (error) {
    throw contentError(error, 'write');
  }
});
