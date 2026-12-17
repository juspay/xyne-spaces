import { api, UnreadableString } from '@xyne/spec';
import type { z } from 'zod';
import { isEncryptedBlob, type CanvasBlob, type CanvasStoredContent } from '@xyne/shared/crypto/canvasBlob';
import { canvasContentRev, checkCanvasContentWrite, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { readCanvasAs, updateCanvasAs } from '@/controllers/canvasController';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { clawService } from './clawService';
import { clawTransitLane } from '@/claw/agentApps';
import { AppError } from '@/middleware/errorHandler';
import { DatabaseClient } from '@/database/client';
import { canvasAuthService } from '@/services/canvasAuthService';
import { convertBlockNoteToMarkdown, getCanvasUrl } from '@/services/canvasService';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { logger } from '@/utils/logger';
import { readCanvasContent, withCanvasWriteLock } from '@/utils/canvasContentWriter';
import { readCanvasVersionContent } from '@/services/canvasVersions';
import { ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { SdlcHubService } from '@/sdlc/SdlcHubService';
import { sdlcWikiPageStore, type PageAction } from '@/sdlc/wiki/SdlcWikiPageStore';
import { writeArtifactContentTx } from '@/bypassAcl/transactions/SdlcHubService';
import { editTx } from '@/bypassAcl/transactions/SdlcWikiPageStore';
import { isCanvasRevConflict, writeCanvasEdit } from '@/bypassAcl/ysweetServices';
import { asService, inWorkspace, type TableName } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';

// ─── Internal canvas read/update (/internal/canvas/view/:canvasId): claw-auth's service ────────
// ─── assertion, for Claw's MCP tools. They act for the user named by `x-user-id`. ──────────────

/**
 * The acting user from `x-user-id` (the Express route's attachInternalUser). Without it the
 * app's errorHandler answered a 500 with this message, as it still does.
 */
async function internalUser(input: CheckInput<unknown>): Promise<{ id: string }> {
  const userId = input.headers['x-user-id'] as string | undefined;
  if (!userId) throw new AppError('x-user-id header is required', 500);
  return { id: userId };
}

const options = { checks: { clawService, internalUser } };
const clawOptions = { checks: { clawService } };

/** GET /internal/canvas/view/:canvasId: the canvas as Markdown, when the acting user can view it. */
/**
 * Runs `fn` in the canvas's own workspace: as the acting user when one is named, else as the
 * service. A canvas that is gone runs unscoped, so its lookups fail and the route answers as before.
 */
async function inCanvasWorkspace<T>(canvasId: string, userId: unknown, fn: () => Promise<T>): Promise<T> {
  const workspaceId = await resolveWorkspaceIdFromModel(DatabaseClient.getInstance(), 'canvas', { id: canvasId }).catch(() => null);
  if (!workspaceId) return fn();
  const reason = "internal canvas: claw's read or write of one canvas, in the canvas's workspace";
  const tables: TableName[] = ['Canvas', 'User', 'Channel', 'ChannelParticipant'];
  return typeof userId === 'string' && userId
    ? inWorkspace(tables, reason, { userId, workspaceId }, fn)
    : asService(tables, reason, 'internal-canvas', workspaceId, fn);
}

export const internalCanvasRead = controller(api.internal.canvas.read, options, async ({ params, access }) => {
  const answer = await inCanvasWorkspace(params.canvasId, access.internalUser.id, async () => await readCanvasAs(access.internalUser, params.canvasId));
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

/** PATCH /internal/canvas/view/:canvasId: replaces the canvas's Markdown, when the acting user can edit it. */
export const internalCanvasUpdate = controller(api.internal.canvas.update, options, async ({ params, body, access }) => {
  const answer = await inCanvasWorkspace(params.canvasId, access.internalUser.id, async () => await updateCanvasAs(access.internalUser, params.canvasId, body));
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

// ─── Keyed canvases (/internal/canvas/:canvasId/...): claw-auth reads and writes them, ────────
// ─── the backend never decrypts. Actor = `x-user-id`, or the canvas creator for `?as=creator`. ──

const sdlcHub = new SdlcHubService();

type SdlcScope =
  | { artifact: true }
  | { wiki: { channelId: string; workspaceId?: string; repoId?: string; generationCommit?: string } };

type ContentQuery = z.infer<typeof api.internal.canvas.content.query>;
type WriteBody = z.infer<typeof api.internal.canvas.write.body>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function sdlcFromQuery(q: ContentQuery): SdlcScope | undefined {
  if (q.sdlc === 'artifact') return { artifact: true };
  if (q.sdlc !== 'wiki') return undefined;
  if (!q.channelId) throw new AppError('sdlc=wiki needs channelId', 400);
  return { wiki: { channelId: q.channelId, ...(q.repoId ? { repoId: q.repoId } : {}) } };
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
  let wikiPage: Awaited<ReturnType<typeof sdlcWikiPageStore.requireWritablePage>> | undefined;
  if (sdlc && 'artifact' in sdlc) {
    channelId = (await sdlcHub.requireClawArtifact(actor, canvas.id)).channelId;
  } else if (sdlc) {
    wikiPage = await sdlcWikiPageStore.requireWritablePage({ ...sdlc.wiki, workspaceId: canvas.workspaceId, actorUserId: actorId }, canvas.id);
  } else {
    const auth = await canvasAuthService.checkCanvasAccess(canvas.id, actorId);
    if (!(forEdit ? auth.canEdit : auth.hasAccess)) throw new AppError('Access denied', 403);
  }
  return { canvas, actor, channelId, wikiPage };
}

function contentError(error: unknown, op: string): ContractError {
  if (error instanceof ContractError) return error;
  if (error instanceof AppError) {
    return new ContractError(error.statusCode, { error: error.message, ...(error.code ? { code: error.code } : {}) });
  }
  logger.error(`[InternalCanvas] ${op} failed:`, error);
  return new ContractError(500, { error: `Failed to ${op} canvas` });
}

/**
 * GET /internal/canvas/:canvasId/content: the DB JSON as ciphertext (keyed) or markdown (legacy); a version from GCS
 * is its object, sealed to claw-auth's lane by the answer step. `forEdit` adds the Y-Sweet state.
 */
export const internalCanvasContent = controller(api.internal.canvas.content, clawOptions, async ({ params, query, headers }) => 
  inCanvasWorkspace(params.canvasId, headers['x-user-id'], async () => {
  try {
    const forEdit = query.forEdit === '1';
    const { canvas } = await authorize({ canvasId: params.canvasId, as: query.as, userId: headers['x-user-id'] }, forEdit, sdlcFromQuery(query));
    if (forEdit && isCanvasMigrating(canvas.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
    const versionId = query.versionId;
    const reply: {
      id: string;
      workspaceId: string;
      title: UnreadableString;
      url: string;
      content: CanvasBlob | string | null;
      markdown?: string;
      state?: string;
    } = {
      id: canvas.id,
      workspaceId: canvas.workspaceId,
      title: canvas.title,
      url: getCanvasUrl(canvas.id, canvas.workspaceId),
      content: null,
    };

    if (versionId) {
      // claw-auth names its lane: the version leaves sealed to its pinned key.
      const lane = clawTransitLane({ headers });
      const content = await readCanvasVersionContent(canvas.workspaceId, canvas.id, versionId, lane ? { proxyClient: lane } : {});
      if (content === null) throw new AppError('Canvas version not found', 404);
      if (typeof content === 'string' || isEncryptedBlob(content)) reply.content = content;
      else reply.markdown = await convertBlockNoteToMarkdown(Array.isArray(content) ? content : []);
    } else {
      const content = await readCanvasContent(canvas, { strict: forEdit });
      if (content.encrypted) reply.content = content.blob;
      else reply.markdown = await convertBlockNoteToMarkdown(content.blocks);
    }
    if (forEdit) reply.state = Buffer.from(await ysweetGetAsUpdate(canvas.id)).toString('base64');
    return reply;
  } catch (error) {
    throw contentError(error, 'read');
  }
}));

/**
 * POST /internal/canvas/:canvasId/write: claw-auth's edit, already encrypted when the canvas is
 * keyed. Y-Sweet first, then the DB JSON with the SDLC side effects. Never plaintext over a blob.
 */
export const internalCanvasWrite = controller(api.internal.canvas.write, clawOptions, async ({ params, query, headers, body }) => 
  inCanvasWorkspace(params.canvasId, headers['x-user-id'], async () => {
  try {
    // claw-auth's edits replace the whole doc: one at a time per canvas, the row read inside.
    return await withCanvasWriteLock(params.canvasId, async () => {
    const { update, content, title, markdown, sdlc, baseRev }: WriteBody = body;
    const { canvas, actor, channelId, wikiPage } = await authorize({ canvasId: params.canvasId, as: query.as, userId: headers['x-user-id'] }, true, sdlc);
    if (isCanvasMigrating(canvas.content)) throw new AppError('The canvas is being encrypted; try again shortly', 409, 'CANVAS_MIGRATING');
    // checked before the Y-Sweet write; the DB writes below are conditional on the same rev.
    let stored: CanvasStoredContent;
    try {
      stored = checkCanvasContentWrite(canvas, content, baseRev);
    } catch (error) {
      const code = (error as Error).message.split(':')[0];
      throw new AppError((error as Error).message, code === 'CANVAS_REV_CONFLICT' ? 409 : 400, code);
    }
    const rev = canvasContentRev(canvas.content);

    await ysweetUpdateDoc(canvas.id, new Uint8Array(Buffer.from(update, 'base64')));

    let artifact: Awaited<ReturnType<typeof writeArtifactContentTx>>['artifact'] | undefined;
    try {
      if (sdlc && 'artifact' in sdlc) {
        ({ artifact } = await writeArtifactContentTx(sdlcHub, actor, channelId!, canvas.id, stored, rev, title ? { title } : {}));
      } else if (sdlc) {
        const { scope, page: existing } = wikiPage!;
        const page = { action: 'update', canvasId: canvas.id, markdown: '', ...(title ? { title } : {}) } as PageAction<'update'>;
        // the version is a copy of `stored`; a legacy one hashes the markdown, as before.
        await editTx(sdlcWikiPageStore, existing, page, stored, rev, scope, markdown ?? '', sdlc.wiki.generationCommit);
      } else {
        const now = new Date();
        await writeCanvasEdit(canvas.id, stored, rev, { ...(title ? { title } : {}), lastEditedBy: actor.userId, lastEditedAt: now, updatedAt: now });
      }
    } catch (error) {
      // the live doc already has the edit, so a retry would apply it twice; the DB copy catches up on the next save.
      if (!isCanvasRevConflict(error)) throw error;
      logger.warn('[InternalCanvas] DB copy left behind the live doc by a concurrent write', { canvasId: canvas.id });
      return { id: canvas.id, title: canvas.title, url: getCanvasUrl(canvas.id, canvas.workspaceId), persisted: false };
    }
    await vespaQueue
      .addJob({ schema: fileSchema, jobType: 'feed', docId: canvas.id, userId: actor.userId, workspaceId: canvas.workspaceId, app: SubApp.CANVAS })
      .catch((error) => logger.warn('[InternalCanvas] feed enqueue failed', { canvasId: canvas.id, error }));

    return { id: canvas.id, title: title ? UnreadableString.make(title) : canvas.title, url: getCanvasUrl(canvas.id, canvas.workspaceId), ...(artifact ? { artifact } : {}) };
    });
  } catch (error) {
    throw contentError(error, 'write');
  }
}));
