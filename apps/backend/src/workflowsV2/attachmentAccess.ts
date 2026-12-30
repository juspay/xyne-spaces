/**
 * Who may open or use a workflow file (security review WFA-18, after xyne-search's
 * app/workflows/attachmentAccess.ts).
 *
 * A file follows the workflows and runs that use it (attachmentRecords.ts): you may open it, or put
 * it into a request, when you can read one of those workflows or runs — an owner, editor or viewer
 * of the workflow, any member when it is public, someone named on one of its steps, an attached
 * app. The one shortcut is your own upload that nothing uses yet. A webhook acts for its workflow
 * alone: it may name only that workflow's files.
 *
 * A file with no row was stored before the table existed; it keeps the workspace check it had,
 * since a run's saved data is encrypted and cannot be searched for the handle.
 *
 * Every package route Spaces serves goes through {@link guardAttachments} (router.ts
 * packageRoute): uploads are recorded with their uploader, `/attachments` is refused for a file the
 * caller may not open, a request naming a file the caller may not use is refused before the
 * package runs, and once it succeeds the files are linked to its workflow and run.
 */
import type { Attachment, ResourceRef, RouteDefinition, RouteRequest, RouteResponse } from '@xyne/workflow-sdk';
import { logger } from '@/utils/logger';
import { getAttachmentRecord, linkAttachments, recordAttachments, copyRunLinks } from './attachmentRecords';
import { workspaceOfHandle } from './adapters/storage';
import { XyneWorkflowAuthorizer } from './authorizer';
import { persistence } from './runtime';
import { attrsOf } from './utils';
import type { XyneCtx } from './types';

const authorizer = new XyneWorkflowAuthorizer();

/** Who is asking: a signed-in user or bot, or a webhook acting for its workflow. */
type Caller = { kind: 'user'; ctx: XyneCtx } | { kind: 'workflow'; workflowId: string; workspaceId: string };

/** How many of a file's workflows and runs are asked about; a file shared wider than this is rare. */
const MAX_LINKS_CHECKED = 50;

/** No request comes near this many values; a body that does is refused rather than walked. */
const MAX_SCANNED_VALUES = 200_000;

const notFound = (): RouteResponse => ({ status: 404, body: { error: 'Attachment not found' } });

/** Whether the caller can read one of the workflows or runs the file is recorded against. */
const canReachThrough = async (ctx: XyneCtx, workflowIds: readonly string[], executionIds: readonly string[]): Promise<boolean> => {
  const [workflows, executions] = await Promise.all([
    Promise.all(workflowIds.slice(0, MAX_LINKS_CHECKED).map((id) => persistence.getWorkflow(id))),
    Promise.all(executionIds.slice(0, MAX_LINKS_CHECKED).map((id) => persistence.getExecution(id))),
  ]);
  const refs: ResourceRef[] = [
    ...workflows.flatMap((record) => (record ? [{ type: 'workflow', id: record.id, record } as ResourceRef] : [])),
    ...executions.flatMap((record) => (record ? [{ type: 'execution', id: record.id, record } as ResourceRef] : [])),
  ];
  if (refs.length === 0) return false;
  const granted = await authorizer.permissionsBatch(ctx, refs);
  return refs.some((ref, i) => (granted[i] ?? []).includes(ref.type === 'workflow' ? 'workflow:read' : 'execution:read'));
};

/** Whether files may be linked to this workflow for the caller: one it can read, or a webhook's own. */
const mayLinkTo = async (caller: Caller, workflowId: string): Promise<boolean> => {
  if (caller.kind === 'workflow') return caller.workflowId === workflowId;
  const record = await persistence.getWorkflow(workflowId);
  if (!record) return false;
  const granted = await authorizer.permissions(caller.ctx, { type: 'workflow', id: record.id, record } as ResourceRef);
  return granted.includes('workflow:read');
};

/** Whether a signed-in caller may download the file. */
export const mayOpenAttachment = async (handle: string, ctx: XyneCtx): Promise<boolean> => {
  if (workspaceOfHandle(handle) !== ctx.workspaceId) return false;
  const row = await getAttachmentRecord(handle);
  if (!row) return true;
  const unused = row.workflowIds.length === 0 && row.executionIds.length === 0;
  if (unused && row.uploadedByUserId === ctx.userId) return true;
  return canReachThrough(ctx, row.workflowIds, row.executionIds);
};

/** Whether the caller may put the file into a request: a run, an answer, a saved workflow or draft. */
export const mayUseAttachment = async (handle: string, caller: Caller): Promise<boolean> => {
  const workspaceId = caller.kind === 'user' ? caller.ctx.workspaceId : caller.workspaceId;
  if (workspaceOfHandle(handle) !== workspaceId) return false;
  const row = await getAttachmentRecord(handle);
  if (!row) return true;
  if (caller.kind === 'workflow') return row.workflowIds.includes(caller.workflowId);
  const unused = row.workflowIds.length === 0 && row.executionIds.length === 0;
  if (unused && row.uploadedByUserId === caller.ctx.userId) return true;
  return canReachThrough(caller.ctx, row.workflowIds, row.executionIds);
};

/**
 * Every workflow file handle under a `handle` key in a request body (after the encryption split,
 * which leaves a file's handle plain). Not only objects shaped like an Attachment: a step reads any
 * object's `handle`.
 */
export const attachmentHandlesIn = (body: unknown): string[] => {
  const found = new Set<string>();
  const pending: unknown[] = [body];
  let scanned = 0;
  while (pending.length > 0) {
    const value = pending.pop();
    if (++scanned > MAX_SCANNED_VALUES) {
      throw Object.assign(new Error('Request body is too large to check'), { statusCode: 413 });
    }
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
    } else if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (key === 'handle' && typeof item === 'string' && workspaceOfHandle(item) !== undefined) found.add(item);
        else if (item !== null && typeof item === 'object') pending.push(item);
      }
    }
  }
  return [...found];
};

/** Records files this request just stored, with their uploader; links come once it succeeds. */
const recordUploads = async (attachments: readonly Attachment[], uploadedByUserId: string | null): Promise<void> => {
  await recordAttachments(
    attachments.flatMap((attachment) => {
      const workspaceId = workspaceOfHandle(attachment.handle);
      if (!workspaceId) return [];
      return [
        {
          handle: attachment.handle,
          workspaceId,
          uploadedByUserId,
          fileName: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.size ?? 0,
        },
      ];
    }),
  );
};

const stringField = (value: unknown, key: string): string | undefined => {
  if (value === null || typeof value !== 'object') return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' && field !== '' ? field : undefined;
};

/** A webhook's JSON, read only to find file references in it. */
const jsonOfRawBody = (raw: Uint8Array | undefined): unknown => {
  if (!raw || raw.length === 0) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return undefined;
  }
};

/** The run a request acts on: the route's, the conversation's, or the one it just started. */
const executionOfRequest = (path: string, req: RouteRequest, response?: RouteResponse): string | undefined =>
  stringField(response?.body, 'executionId') ??
  req.params['execId'] ??
  (path.startsWith('/conversations/:id') ? req.params['id'] : undefined) ??
  stringField(req.body, 'conversationId') ??
  (path === '/conversations' ? stringField(response?.body, 'conversationId') : undefined);

/** The workflow a request acts on: the route's own, its run's, or the one it just created. */
const workflowOfRequest = async (path: string, req: RouteRequest, response?: RouteResponse): Promise<string | undefined> => {
  const direct =
    req.params['workflowId'] ??
    (path.startsWith('/workflows/:id') ? req.params['id'] : undefined) ??
    (path === '/conversations' ? stringField(req.body, 'workflowId') : undefined) ??
    (path === '/workflows' ? stringField(response?.body, 'id') : undefined);
  if (direct) return direct;
  const executionId = executionOfRequest(path, req, response);
  return executionId ? ((await persistence.getExecution(executionId))?.workflowId ?? undefined) : undefined;
};

const DRAFT_RUN_PATH = '/workflows/:id/trigger-drafts/:draftId/run';
const RERUN_PATH = '/executions/:execId/rerun';

/** The files a saved trigger draft carries, which its run takes from the draft, not the request. */
const draftFiles = async (ctx: XyneCtx, draftId: string | undefined): Promise<string[]> => {
  if (!draftId) return [];
  const draft = await persistence.getTriggerDraft({ workspaceId: ctx.workspaceId, userId: ctx.userId, unrestricted: false }, draftId);
  return attachmentHandlesIn(draft?.data);
};

/** The caller a package route is called for: the session's or bot's ctx, or a webhook's workflow. */
const callerOf = async (req: RouteRequest, ctx: XyneCtx | null): Promise<Caller | null> => {
  if (ctx) return { kind: 'user', ctx };
  const workflowId = req.params['workflowId'];
  if (!workflowId) return null;
  const workspaceId = attrsOf((await persistence.getWorkflow(workflowId))?.attributes)?.workspaceId;
  return workspaceId ? { kind: 'workflow', workflowId, workspaceId } : null;
};

/**
 * A package route with the file rules around it. The package's own handler, authorization and
 * answer are unchanged; this refuses (404, as for a file that is not there) before it runs, and
 * records what the request's files now belong to after it succeeds.
 */
export const guardAttachments = (route: RouteDefinition<XyneCtx>): RouteDefinition<XyneCtx> => ({
  ...route,
  handler: async (req, ctx) => {
    const { path, method } = route;
    const uploaded = (req.files ?? []).map((part) => part.attachment);
    await recordUploads(uploaded, ctx?.userId ?? null);

    if (path === '/attachments') {
      const ref = typeof req.query['ref'] === 'string' ? req.query['ref'] : '';
      if (ctx && ref && !(await mayOpenAttachment(ref, ctx))) return notFound();
      return route.handler(req, ctx);
    }
    if (method === 'GET' || method === 'DELETE') return route.handler(req, ctx);

    const caller = await callerOf(req, ctx);
    const uploadedHandles = new Set(uploaded.map((attachment) => attachment.handle));
    const body = route.rawBody === true ? jsonOfRawBody(req.rawBody) : req.body;
    const fromDraft = path === DRAFT_RUN_PATH && ctx ? await draftFiles(ctx, req.params['draftId']) : [];
    const referenced = [...attachmentHandlesIn(body), ...fromDraft].filter((handle) => !uploadedHandles.has(handle));
    if (referenced.length > 0) {
      if (!caller) return notFound();
      for (const handle of referenced) {
        if (!(await mayUseAttachment(handle, caller))) return notFound();
      }
    }

    const handles = [...uploadedHandles, ...referenced];
    // Linked to the workflow before the package runs: a run can start inside the handler and read
    // its files at once, and a run reads only files linked to its workflow or itself.
    // Only to a workflow the caller may read: the package has not authorized the request yet, and
    // a refused request must not leave the caller's files attached to someone else's workflow.
    if (handles.length > 0) {
      const workflowId = await workflowOfRequest(path, req);
      if (workflowId && caller && (await mayLinkTo(caller, workflowId))) await linkAttachments(handles, { workflowId });
    }

    const response = await route.handler(req, ctx);

    if (response.status < 400) {
      try {
        const executionId = executionOfRequest(path, req, response);
        const sourceExecutionId = req.params['execId'];
        if (path === RERUN_PATH && executionId && sourceExecutionId && executionId !== sourceExecutionId) {
          await copyRunLinks(sourceExecutionId, executionId);
        }
        const workflowId = handles.length > 0 ? await workflowOfRequest(path, req, response) : undefined;
        if (workflowId) {
          await linkAttachments(handles, { workflowId, ...(executionId ? { executionId } : {}) });
        }
      } catch (err) {
        // The request itself succeeded. Unlinked files stay closed to everyone but their uploader.
        logger.error(`[workflows] could not link attachments for ${method} ${path}`, err);
      }
    }
    return response;
  },
});
