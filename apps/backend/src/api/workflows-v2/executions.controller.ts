import type { Readable } from 'node:stream';
import type { RequestHandler } from 'express';
import type { z } from 'zod';
import { api, appsWorkflowConversationConflictSchema, appsWorkflowErrorSchema } from '@xyne/spec';
import type {
  Attachment,
  ExecutionRecord,
  ExecutionStreamEvent,
  Paged,
  PendingApprovalFacets,
  PendingApprovalRow,
  ResumePayload,
  RouteDefinition,
  RouteResponse,
  RunChangeEvent,
  WorkflowChangeEvent,
  WorkflowRuntime,
} from '@xyne/workflow-sdk';
import type { Turn } from '@xyne/workflow-sdk/conversational-flow';
import { ContractError, controller, file, type FileAnswer, type InvalidRequest, type Reply, stream, type StreamAnswer } from '@/framework/api';
import { workflowAttachmentUpload } from '@/middleware/upload';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { buildRouteRequest, ctxOf, packageRoute, resolveWorkflowUploadScope, routeFailure, writeRouteStream } from '@/workflowsV2/router';
import { conversationTurn, resumeDecision, workflowForm } from '@/workflowsV2/encryption/workflowForm';
import type { XyneCtx } from '@/workflowsV2/types';

// ─── Workflow runs, files, live events and conversations (/workflows-v2/...), session ───────────
// The dashboard's side of @xyne/workflow-sdk's router for runs, uploads, the event feeds and the
// conversations (was the session mount of workflowsV2/router.ts, `workflowsRouter` at
// /api/workflows-v2). Each controller runs the package's own route handler on the checked request,
// with the helpers that mount uses (workflowsV2/router.ts), and answers what it answered: the
// success as the contract's JSON, a refusal as its status and body, a download's bytes and the
// server-sent events as the package produced them.
//
// No checks of their own: the session is the route's login, and what the user may see and do is
// the package's own authorization (the host authorizer, given the session's ctx), which answers
// 403 / 404. As on the Express mount: no rate limit, the JSON body up to 10mb; the upload runs the
// workflow upload scope and the attachment parser (up to 10 files of 300 MB, screened by the
// upload filter), as the mount's multipart step did.

// The contract's schemas are the package's types, checked here because @xyne/spec cannot import
// the package: an SDK bump that changes one fails the build, not the answer (shapeAnswer would
// otherwise strip a new field, or refuse the answer as a contract violation).
// Exact (an optional field one side lacks is a difference too), once `readonly` and intersections
// are flattened away: they change nothing on the wire. A package enum is its string values on the wire.
type Plain<T> = T extends Date
  ? T
  : T extends string
    ? `${T}`
    : T extends readonly (infer U)[]
      ? Plain<U>[]
      : T extends object
        ? { -readonly [K in keyof T]: Plain<T[K]> }
        : T;
type Same<A, B> = (<T>() => T extends Plain<A> ? 1 : 2) extends <T>() => T extends Plain<B> ? 1 : 2 ? true : false;

const contracts = api.workflowsV2.executions;
type Out<K extends keyof typeof contracts> = z.output<(typeof contracts)[K]['response']>;

/** The package runtime as this host instantiates it (its ctx is the session's user and workspace). */
type Runtime = WorkflowRuntime<Record<string, unknown>, XyneCtx>;
type ExecutionDetail = NonNullable<Awaited<ReturnType<Runtime['getExecutionDetail']>>>;
/** A run as the package answers it: a test run's own copy of its definition stays on the server. */
type RunRecord = Omit<ExecutionRecord, 'testConfig'>;
/** What GET /executions/:execId answers: the run, its detail beside it (the package's spread). */
type ExecutionAnswer = RunRecord & Omit<ExecutionDetail, 'execution'>;
type Frame<F, E extends string> = Extract<F, { event: E }>;
type ExecutionFrame = Out<'executionStream'>;
/** A resume's decision as the contract hands it over: its form and feedback still sealed (resumeDecision). */
type ResumeBody = NonNullable<z.output<(typeof contracts)['resumeExecution']['body']>['data']>;
/** The same decision as resumeDecision hands it to the package: the feedback as stored text, the form split. */
type ResumeTaken = Omit<ResumeBody, 'feedback' | 'data'> & { feedback?: string; data?: Record<string, unknown> };
type EventsFrame = Out<'workflowEvents'>;

// `config` is the stored definition, parsed and not re-validated on read: the contract keeps it a
// record (the package types it WorkflowConfig by assertion only), so it is left out of the checks.
const contractIsThePackage: {
  attachment: Same<Out<'uploadFiles'>['attachments'][number], Attachment>;
  count: Same<Out<'pendingApprovalsCount'>['count'], Awaited<ReturnType<Runtime['countPendingApprovals']>>>;
  facets: Same<Out<'pendingApprovalsFacets'>, PendingApprovalFacets>;
  pending: Same<Out<'pendingApprovals'>, Paged<PendingApprovalRow>>;
  list: Same<Out<'listExecutions'>, Paged<RunRecord>>;
  detail: Same<Omit<Out<'getExecution'>, 'config'>, Omit<ExecutionAnswer, 'config'>>;
  resume: Same<ResumeTaken, ResumePayload>;
  stepEvents: Same<Out<'executionStepEvents'>['events'], Awaited<ReturnType<Runtime['getStepEvents']>>>;
  snapshot: Same<Omit<Frame<ExecutionFrame, 'snapshot'>['data'], 'config'>, Omit<RunRecord & Omit<ExecutionDetail, 'execution' | 'permittedActions'>, 'config'>>;
  executionEvents: Same<Exclude<ExecutionFrame, { event: 'snapshot' }>, ExecutionStreamEvent>;
  changeEvents: Same<Exclude<EventsFrame, { event: 'ready' }>, WorkflowChangeEvent | RunChangeEvent>;
} = {
  attachment: true,
  count: true,
  facets: true,
  pending: true,
  list: true,
  detail: true,
  resume: true,
  stepEvents: true,
  snapshot: true,
  executionEvents: true,
  changeEvents: true,
};
void contractIsThePackage;

/** The package routes served here, by their keys as the package declares them (resolved at startup). */
const KEYS = {
  uploadFiles: 'POST /uploads',
  downloadAttachment: 'GET /attachments',
  pendingApprovalsCount: 'GET /executions/pending-approvals/count',
  pendingApprovalsFacets: 'GET /executions/pending-approvals/facets',
  pendingApprovals: 'GET /executions/pending-approvals',
  listExecutions: 'GET /executions',
  getExecution: 'GET /executions/:execId',
  auditTrail: 'GET /executions/:execId/audit-trail',
  resumeExecution: 'POST /executions/:execId/resume',
  rerunExecution: 'POST /executions/:execId/rerun',
  cancelExecution: 'POST /executions/:execId/cancel',
  executionStepEvents: 'GET /executions/:execId/steps/:stepName/events',
  executionStream: 'GET /executions/:execId/stream',
  workflowEvents: 'GET /events',
  converse: 'POST /conversations',
  getConversation: 'GET /conversations/:id',
  endConversation: 'POST /conversations/:id/end',
} as const;
type Name = keyof typeof KEYS;
const routes = Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, packageRoute(key)])) as Record<Name, RouteDefinition<XyneCtx>>;

/** A request that breaks its contract: 400 in the package's own refusal shape, `{ error }` (workflowError). */
const invalidRequest: InvalidRequest = (issues) =>
  new ContractError(400, { error: issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`).join('; ') });

const common = { invalidRequest };

/** Runs Express middleware in order as one step; the first that answers or fails ends it. */
function inOrder(steps: readonly RequestHandler[]): RequestHandler {
  return (req, res, next) => {
    let at = 0;
    const step = (error?: unknown): void => {
      if (error) return next(error);
      const handler = steps[at++];
      if (!handler) return next();
      try {
        handler(req, res, step);
      } catch (thrown) {
        next(thrown);
      }
    };
    step();
  };
}

type RunInput = {
  params?: Record<string, string> | undefined;
  query?: Record<string, string | string[] | undefined> | undefined;
  body: unknown;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  files?: Express.Multer.File[] | undefined;
  user: AuthenticatedUser | undefined;
};

/** The package route's answer to the checked request; what it throws is a ContractError (routeFailure). */
async function run(name: Name, input: RunInput): Promise<RouteResponse> {
  const route = routes[name];
  try {
    const request = buildRouteRequest(
      { params: input.params ?? {}, query: input.query ?? {}, body: input.body, headers: { ...input.headers }, files: input.files },
      route.rawBody === true,
    );
    return await route.handler(request, ctxOf(input.user));
  } catch (error) {
    const failure = routeFailure(error, KEYS[name]);
    throw new ContractError(failure.status, failure.body);
  }
}

/**
 * A package answer that is not a success, as the refusal its contract names: the status and the
 * body as the package sent them. A body that does not fit is a server error, as an answer that
 * does not fit its contract is (framework/api.ts shapeAnswer).
 */
function refusal(name: Name, response: RouteResponse, schema: z.ZodType = appsWorkflowErrorSchema): ContractError {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    logger.error('[workflows] refusal does not match its contract; not sent', { route: KEYS[name], status: response.status, issues: parsed.error.issues });
    return new ContractError(500, { error: 'Internal server error', code: 'RESPONSE_CONTRACT_VIOLATION' });
  }
  return new ContractError(response.status, parsed.data as ContractError['body'], undefined, response.headers);
}

const isSuccess = (response: RouteResponse): boolean => response.status >= 200 && response.status < 300;

/** The package's JSON success: its status and headers on the reply; the body is checked against the contract as it is sent. */
function success<T>(name: Name, response: RouteResponse, reply: Reply): T {
  if (response.stream || response.bodyStream || response.body instanceof Uint8Array) {
    throw new Error(`[workflows] ${KEYS[name]} answered a stream or bytes where JSON was expected; re-check on the SDK bump`);
  }
  reply.status(response.status);
  for (const [header, value] of Object.entries(response.headers ?? {})) reply.header(header, value);
  return response.body as T;
}

/** The JSON answer, or the refusal (`{ error }`) with the package's status. */
function json<T>(name: Name, response: RouteResponse, reply: Reply): T {
  if (!isSuccess(response)) throw refusal(name, response);
  return success<T>(name, response, reply);
}

/** Server-sent events as the package framed them (writeRouteStream: its headers, then every frame), or the refusal. */
function events(name: Name, response: RouteResponse, reply: Reply): StreamAnswer {
  if (!response.stream) throw refusal(name, response);
  const frames = response.stream;
  reply.status(response.status);
  return stream((res) => writeRouteStream(res, { ...response, stream: frames }));
}

/** A conversation's answer: its server-sent events, the turn, or the refusal (400, 403, 404, 409). */
function conversationAnswer(name: Name, response: RouteResponse, reply: Reply): Turn | StreamAnswer {
  if (response.stream) return events(name, response, reply);
  if (!isSuccess(response)) {
    throw refusal(name, response, response.status === 409 ? appsWorkflowConversationConflictSchema : appsWorkflowErrorSchema);
  }
  return success<Turn>(name, response, reply);
}

/**
 * POST /workflows-v2/uploads: files into storage, 201 with their references. The upload step runs
 * as the Express mount's multipart step did: the workflow upload scope (the session's workspace),
 * then the attachment parser (any field name, up to 10 files of 300 MB, screened as they arrive).
 */
export const uploadFiles = controller(
  contracts.uploadFiles,
  { ...common, upload: inOrder([resolveWorkflowUploadScope, workflowAttachmentUpload.any()]) },
  async ({ body, headers, files, user }, reply) => json<Out<'uploadFiles'>>('uploadFiles', await run('uploadFiles', { body, headers, files, user }), reply),
);

/**
 * GET /workflows-v2/attachments: an uploaded file's bytes, piped from storage, with the package's
 * headers (type, `attachment` disposition, nosniff, sandboxing CSP); the disposition and nosniff
 * are set again here, as the Express mount did, so they hold whatever the package sends. The
 * package's Content-Length is the stored object's size, which is not the size sent for a file
 * stored encrypted (opened, or a container under the caller's transit key): no length is sent, as
 * apps' file download sends one only when storage knows it.
 */
export const downloadAttachment = controller(contracts.downloadAttachment, { ...common }, async ({ query, headers, user }, reply): Promise<FileAnswer> => {
  const response = await run('downloadAttachment', { query, body: undefined, headers, user });
  if (!isSuccess(response)) {
    // A signed-URL redirect needs a storage adapter with `signUrl`, which ours has not.
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`[workflows] ${KEYS.downloadAttachment} answered a redirect; the storage adapter now signs URLs, serve it`);
    }
    throw refusal('downloadAttachment', response);
  }
  const body = response.bodyStream ?? (response.body instanceof Uint8Array ? Buffer.from(response.body) : undefined);
  if (!body) throw new Error(`[workflows] ${KEYS.downloadAttachment} answered without bytes; re-check on the SDK bump`);
  reply.status(response.status);
  for (const [header, value] of Object.entries(response.headers ?? {})) {
    if (header.toLowerCase() !== 'content-length') reply.header(header, value);
  }
  reply.header('Content-Disposition', `attachment; filename="${encodeURIComponent(query.name ?? 'download')}"`);
  reply.header('X-Content-Type-Options', 'nosniff');
  return file(Buffer.isBuffer(body) ? body : (body as Readable));
});

/** GET /workflows-v2/executions/pending-approvals/count: `{ count }`. */
export const pendingApprovalsCount = controller(contracts.pendingApprovalsCount, { ...common }, async ({ query, headers, user }, reply) =>
  json<Out<'pendingApprovalsCount'>>('pendingApprovalsCount', await run('pendingApprovalsCount', { query, body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/executions/pending-approvals/facets: the inbox's filters. */
export const pendingApprovalsFacets = controller(contracts.pendingApprovalsFacets, { ...common }, async ({ headers, user }, reply) =>
  json<Out<'pendingApprovalsFacets'>>('pendingApprovalsFacets', await run('pendingApprovalsFacets', { body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/executions/pending-approvals: a page of the approvals inbox. */
export const pendingApprovals = controller(contracts.pendingApprovals, { ...common }, async ({ query, headers, user }, reply) =>
  json<Out<'pendingApprovals'>>('pendingApprovals', await run('pendingApprovals', { query, body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/executions: a page of runs. */
export const listExecutions = controller(contracts.listExecutions, { ...common }, async ({ query, headers, user }, reply) =>
  json<Out<'listExecutions'>>('listExecutions', await run('listExecutions', { query, body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/executions/:execId: a run with its steps. */
export const getExecution = controller(contracts.getExecution, { ...common }, async ({ params, headers, user }, reply) =>
  json<Out<'getExecution'>>('getExecution', await run('getExecution', { params, body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/executions/:execId/audit-trail: the run's audit trail, oldest first. */
export const auditTrail = controller(contracts.auditTrail, { ...common }, async ({ params, headers, user }, reply) =>
  json<Out<'auditTrail'>>('auditTrail', await run('auditTrail', { params, body: undefined, headers, user }), reply),
);

/** POST /workflows-v2/executions/:execId/resume: `{ resumed: true }`. */
export const resumeExecution = controller(contracts.resumeExecution, { ...common }, async ({ params, body, headers, user }, reply) =>
  json<Out<'resumeExecution'>>('resumeExecution', await run('resumeExecution', { params, body: { ...body, data: body.data && (await resumeDecision(body.data, ctxOf(user).workspaceId)) }, headers, user }), reply),
);

/** POST /workflows-v2/executions/:execId/rerun: `{ executionId }` of the new run. */
export const rerunExecution = controller(contracts.rerunExecution, { ...common }, async ({ params, body, headers, user }, reply) => {
  // The step's input split by the run data rule (workflowForm.ts): what the engine reads stays plain, the rest is sealed.
  const { configOverrides } = body;
  const overrides = configOverrides == null ? configOverrides : await workflowForm(configOverrides, ctxOf(user).workspaceId);
  return json<Out<'rerunExecution'>>('rerunExecution', await run('rerunExecution', { params, body: { ...body, configOverrides: overrides }, headers, user }), reply);
});

/** POST /workflows-v2/executions/:execId/cancel: `{ cancelled: true }`. */
export const cancelExecution = controller(contracts.cancelExecution, { ...common }, async ({ params, body, headers, user }, reply) =>
  json<Out<'cancelExecution'>>('cancelExecution', await run('cancelExecution', { params, body, headers, user }), reply),
);

/** GET /workflows-v2/executions/:execId/steps/:stepName/events: a step's activity. */
export const executionStepEvents = controller(contracts.executionStepEvents, { ...common }, async ({ params, query, headers, user }, reply) =>
  json<Out<'executionStepEvents'>>('executionStepEvents', await run('executionStepEvents', { params, query, body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/executions/:execId/stream: a run's live events (server-sent events). */
export const executionStream = controller(contracts.executionStream, { ...common }, async ({ params, headers, user }, reply) =>
  events('executionStream', await run('executionStream', { params, body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/events: the change feed (server-sent events). */
export const workflowEvents = controller(contracts.workflowEvents, { ...common }, async ({ query, headers, user }, reply) =>
  events('workflowEvents', await run('workflowEvents', { query, body: undefined, headers, user }), reply),
);

/**
 * POST /workflows-v2/conversations: start a conversation, answer its turn, or ask for it; the
 * turn (201 started, 200), or server-sent events with `stream: true`.
 */
export const converse = controller(contracts.converse, { ...common }, async ({ query, body, headers, user }, reply) =>
  conversationAnswer('converse', await run('converse', { query, body: await conversationTurn(body, ctxOf(user).workspaceId), headers, user }), reply),
);

/** GET /workflows-v2/conversations/:id: the current turn, or server-sent events to its end with `?stream`. */
export const getConversation = controller(contracts.getConversation, { ...common }, async ({ params, query, headers, user }, reply) =>
  conversationAnswer('getConversation', await run('getConversation', { params, query, body: undefined, headers, user }), reply),
);

/** POST /workflows-v2/conversations/:id/end: end a conversation; its final turn. */
export const endConversation = controller(contracts.endConversation, { ...common }, async ({ params, body, headers, user }, reply) =>
  json<Turn>('endConversation', await run('endConversation', { params, body, headers, user }), reply),
);
