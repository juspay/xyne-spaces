import type { z } from 'zod';
import { api, appsWorkflowErrorSchema } from '@xyne/spec';
import type {
  Action,
  ActivationOutcome,
  FolderRecord,
  LastRun,
  PendingWorkflowSummary,
  RouteDefinition,
  RouteResponse,
  TriggerDraftRecord,
  UseTemplateResult,
  ValidationIssueCode,
  ValidationResult,
  WorkflowRecord,
  WorkflowRuntime,
  WorkflowVersionRecord,
  WorkflowVersionSummary,
  TemplateView,
} from '@xyne/workflow-sdk';
import { ContractError, controller, type InvalidRequest, type Reply } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { buildRouteRequest, ctxOf, packageRoute, routeFailure } from '@/workflowsV2/router';
import { runForm } from '@/workflowsV2/encryption/workflowForm';
import type { XyneCtx } from '@/workflowsV2/types';

// ─── Workflow definitions and folders (/workflows-v2/...), session ────────────────────────────────
// The dashboard's side of @xyne/workflow-sdk's router for workflows and folders (was the session
// Express mount at /api/workflows-v2, now removed). Each controller runs the package's own route
// handler on the checked request, with the helpers in workflowsV2/router.ts, and answers what that
// mount answered: the success as the contract's JSON, a
// refusal as its status and body.
//
// No checks of their own: the session is the route's login, and what the user may see and do is
// the package's own authorization (the host authorizer, given the session's ctx), which answers
// 403 / 404. As on the Express mount: no rate limit, the JSON body up to 10mb.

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

const contracts = api.workflowsV2.workflows;
type Out<K extends keyof typeof contracts> = z.output<(typeof contracts)[K]['response']>;

/** The validator's issue code is an enum in the package; on the wire it is its string value. */
type WireValidationResult = Omit<ValidationResult, 'issues'> & {
  issues: (Omit<ValidationResult['issues'][number], 'code'> & { code: `${ValidationIssueCode}` })[];
};
/** The package runtime as this host instantiates it (its ctx is the session's user and workspace). */
type Runtime = WorkflowRuntime<Record<string, unknown>, XyneCtx>;
type MoveBatchInput = Parameters<Runtime['moveBatch']>[1];
type MoveBatchBody = z.output<(typeof contracts)['moveBatch']['body']>;

const contractIsThePackage: {
  action: Same<Out<'capabilities'>['permittedActions'][number], Action>;
  list: Same<Out<'list'>, { workflows: WorkflowRecord[]; nextCursor?: string }>;
  pending: Same<Out<'pending'>, { items: PendingWorkflowSummary[]; nextCursor?: string }>;
  lastRuns: Same<Out<'lastRuns'>, { lastRuns: Record<string, LastRun> }>;
  counts: Same<Out<'counts'>, Awaited<ReturnType<Runtime['workflowCounts']>>>;
  validate: Same<Out<'validate'>, WireValidationResult>;
  get: Same<Out<'get'>, Awaited<ReturnType<Runtime['getWorkflow']>>>;
  create: Same<Out<'create'>, WorkflowRecord>;
  update: Same<Out<'update'>, WorkflowRecord>;
  activate: Same<Out<'activate'>, ActivationOutcome>;
  listFolders: Same<Out<'listFolders'>, { folders: FolderRecord[]; nextCursor?: string }>;
  getFolder: Same<Out<'getFolder'>, Awaited<ReturnType<Runtime['getFolder']>>>;
  createFolder: Same<Out<'createFolder'>, FolderRecord>;
  moveFolder: Same<NonNullable<MoveBatchBody['folders']>[number], MoveBatchInput['folders'][number]>;
  moveWorkflow: Same<NonNullable<MoveBatchBody['workflows']>[number], MoveBatchInput['workflows'][number]>;
  listMyTriggerDrafts: Same<Out<'listMyTriggerDrafts'>, { drafts: Awaited<ReturnType<Runtime['listMyTriggerDrafts']>> }>;
  listTriggerDrafts: Same<Out<'listTriggerDrafts'>, { drafts: TriggerDraftRecord[] }>;
  listVersions: Same<Out<'listVersions'>, { versions: WorkflowVersionSummary[]; nextCursor?: string }>;
  getVersion: Same<Out<'getVersion'>, WorkflowVersionRecord>;
  publish: Same<Out<'publish'>, WorkflowRecord>;
  submit: Same<Out<'submit'>, WorkflowRecord>;
  template: Same<Out<'listTemplates'>['templates'][number], TemplateView>;
  useTemplate: Same<Out<'useTemplate'>, UseTemplateResult>;
} = {
  action: true,
  list: true,
  pending: true,
  lastRuns: true,
  counts: true,
  validate: true,
  get: true,
  create: true,
  update: true,
  activate: true,
  listFolders: true,
  getFolder: true,
  createFolder: true,
  moveFolder: true,
  moveWorkflow: true,
  listMyTriggerDrafts: true,
  listTriggerDrafts: true,
  listVersions: true,
  getVersion: true,
  publish: true,
  submit: true,
  template: true,
  useTemplate: true,
};
void contractIsThePackage;

/** The package routes served here, by their keys as the package declares them (resolved at startup). */
const KEYS = {
  list: 'GET /workflows',
  pending: 'GET /workflows/pending',
  lastRuns: 'GET /workflows/last-runs',
  counts: 'GET /workflows/counts',
  validate: 'POST /workflows/validate',
  get: 'GET /workflows/:id',
  create: 'POST /workflows',
  update: 'PUT /workflows/:id',
  activate: 'POST /workflows/:id/activate',
  deactivate: 'POST /workflows/:id/deactivate',
  approve: 'POST /workflows/:id/approve',
  reject: 'POST /workflows/:id/reject',
  trigger: 'POST /workflows/:id/trigger',
  delete: 'DELETE /workflows/:id',
  listVersions: 'GET /workflows/:id/versions',
  getVersion: 'GET /workflows/:id/versions/:version',
  publish: 'POST /workflows/:id/publish',
  submit: 'POST /workflows/:id/submit',
  listFolders: 'GET /folders',
  getFolder: 'GET /folders/:id',
  capabilities: 'GET /capabilities',
  createFolder: 'POST /folders',
  updateFolder: 'PUT /folders/:id',
  deleteFolder: 'DELETE /folders/:id',
  moveBatch: 'POST /move-batch',
  listMyTriggerDrafts: 'GET /trigger-drafts',
  listTriggerDrafts: 'GET /workflows/:id/trigger-drafts',
  createTriggerDraft: 'POST /workflows/:id/trigger-drafts',
  updateTriggerDraft: 'PUT /workflows/:id/trigger-drafts/:draftId',
  deleteTriggerDraft: 'DELETE /workflows/:id/trigger-drafts/:draftId',
  runTriggerDraft: 'POST /workflows/:id/trigger-drafts/:draftId/run',
  listTemplates: 'GET /templates',
  saveTemplate: 'POST /templates',
  deleteTemplate: 'DELETE /templates/:id',
  useTemplate: 'POST /templates/:id/use',
} as const;
type Name = keyof typeof KEYS;
const routes = Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, packageRoute(key)])) as Record<
  Name,
  RouteDefinition<XyneCtx>
>;

/**
 * The routes that create a resource carry the tenant it belongs to, from the session and
 * overwriting anything the client sent (workflowsV2/router.ts ATTRIBUTE_INJECTED_ROUTES).
 */
const ATTRIBUTE_INJECTED: ReadonlySet<Name> = new Set<Name>(['create', 'createFolder', 'saveTemplate', 'useTemplate']);

/** A request that breaks its contract: 400 in the package's own refusal shape, `{ error }` (workflowError). */
const invalidRequest: InvalidRequest = (issues) =>
  new ContractError(400, { error: issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`).join('; ') });

/** What every route here runs: the refusal shape (no rate limit, as the Express mount had none). */
const common = { invalidRequest };

type RunInput = {
  params: Record<string, string> | undefined;
  query: Record<string, string | string[] | undefined> | undefined;
  body: unknown;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  user: AuthenticatedUser | undefined;
};

/** The package route's answer to the checked request; what it throws is a ContractError (routeFailure). */
async function run(name: Name, input: RunInput): Promise<RouteResponse> {
  const key = KEYS[name];
  const route = routes[name];
  try {
    const ctx = ctxOf(input.user);
    const request = buildRouteRequest(
      { params: input.params ?? {}, query: input.query ?? {}, body: input.body, headers: { ...input.headers }, files: undefined },
      route.rawBody === true,
    );
    if (ATTRIBUTE_INJECTED.has(name)) {
      const body = (request.body ?? {}) as Record<string, unknown>;
      body['attributes'] = { workspaceId: ctx.workspaceId, createdByUserId: ctx.userId };
      (request as { body: unknown }).body = body;
    }
    return await route.handler(request, ctx);
  } catch (error) {
    const failure = routeFailure(error, key);
    throw new ContractError(failure.status, failure.body);
  }
}

/**
 * A package answer that is not a success, as its refusal: the status and the `{ error }` body as
 * the package sent them. A body that does not fit is a server error, as an answer that does not
 * fit its contract is (framework/api.ts shapeAnswer).
 */
function refusal(name: Name, response: RouteResponse): ContractError {
  const parsed = appsWorkflowErrorSchema.safeParse(response.body);
  if (!parsed.success) {
    logger.error('[workflows] refusal does not match its contract; not sent', { route: KEYS[name], status: response.status, issues: parsed.error.issues });
    return new ContractError(500, { error: 'Internal server error', code: 'RESPONSE_CONTRACT_VIOLATION' });
  }
  return new ContractError(response.status, parsed.data as ContractError['body'], undefined, response.headers);
}

/** The package's JSON success, its status and headers on the reply (the body is checked against the contract as it is sent), or its refusal. */
async function answer<T>(name: Name, input: RunInput, reply: Reply): Promise<T> {
  const response = await run(name, input);
  if (response.status < 200 || response.status >= 300) throw refusal(name, response);
  if (response.stream || response.bodyStream || response.body instanceof Uint8Array) {
    throw new Error(`[workflows] ${KEYS[name]} answered a stream or bytes where JSON was expected; re-check on the SDK bump`);
  }
  reply.status(response.status);
  for (const [header, value] of Object.entries(response.headers ?? {})) reply.header(header, value);
  return response.body as T;
}

// ── Workflows ──

/** GET /workflows-v2/workflows: the workflows the caller may see, a page at a time. */
export const listWorkflows = controller(contracts.list, { ...common }, async ({ query, body, headers, user }, reply) =>
  answer<Out<'list'>>('list', { params: undefined, query, body, headers, user }, reply),
);

/** GET /workflows-v2/workflows/pending: the workflows awaiting review, a page at a time. */
export const listPendingWorkflows = controller(contracts.pending, { ...common }, async ({ query, body, headers, user }, reply) =>
  answer<Out<'pending'>>('pending', { params: undefined, query, body, headers, user }, reply),
);

/** GET /workflows-v2/workflows/last-runs: each workflow's latest run. */
export const workflowLastRuns = controller(contracts.lastRuns, { ...common }, async ({ query, body, headers, user }, reply) =>
  answer<Out<'lastRuns'>>('lastRuns', { params: undefined, query, body, headers, user }, reply),
);

/** GET /workflows-v2/workflows/counts: how many workflows, in all and per folder. */
export const workflowCounts = controller(contracts.counts, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'counts'>>('counts', { params: undefined, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/validate: a definition's issues. */
export const validateWorkflow = controller(contracts.validate, { ...common }, async ({ query, body, headers, user }, reply) =>
  answer<Out<'validate'>>('validate', { params: undefined, query, body, headers, user }, reply),
);

/** GET /workflows-v2/workflows/:id: one workflow, with what the caller may do with it. */
export const getWorkflow = controller(contracts.get, { ...common }, async ({ params, query, body, headers, user }, reply) =>
  answer<Out<'get'>>('get', { params, query, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows: create a workflow (201). */
export const createWorkflow = controller(contracts.create, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'create'>>('create', { params: undefined, query: undefined, body, headers, user }, reply),
);

/** PUT /workflows-v2/workflows/:id: change a workflow. */
export const updateWorkflow = controller(contracts.update, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'update'>>('update', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/activate: turn a workflow on (or send it for review). */
export const activateWorkflow = controller(contracts.activate, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'activate'>>('activate', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/deactivate: turn a workflow off. */
export const deactivateWorkflow = controller(contracts.deactivate, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'deactivate'>>('deactivate', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/approve: approve a workflow awaiting review. */
export const approveWorkflow = controller(contracts.approve, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'approve'>>('approve', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/reject: decline a workflow awaiting review. */
export const rejectWorkflow = controller(contracts.reject, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'reject'>>('reject', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/trigger: run a workflow by hand (201 `{ executionId }`). */
export const triggerWorkflowManually = controller(contracts.trigger, common, async ({ params, query, body, headers, user }, reply) =>
  answer<Out<'trigger'>>('trigger', { params, query, body: await runForm(body.input, ctxOf(user).workspaceId), headers, user }, reply),
);

/** DELETE /workflows-v2/workflows/:id: delete a workflow (archived; its runs are kept). */
export const deleteWorkflow = controller(contracts.delete, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'delete'>>('delete', { params, query: undefined, body, headers, user }, reply),
);

// ── Versions ──

/** GET /workflows-v2/workflows/:id/versions: a workflow's versions, newest first. */
export const listWorkflowVersions = controller(contracts.listVersions, { ...common }, async ({ params, query, body, headers, user }, reply) =>
  answer<Out<'listVersions'>>('listVersions', { params, query, body, headers, user }, reply),
);

/** GET /workflows-v2/workflows/:id/versions/:version: one version, with its definition. */
export const getWorkflowVersion = controller(contracts.getVersion, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'getVersion'>>('getVersion', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/submit: send the editable version to a reviewer. */
export const submitWorkflowDraft = controller(contracts.submit, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'submit'>>('submit', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/publish: make the editable version the live one. */
export const publishWorkflow = controller(contracts.publish, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'publish'>>('publish', { params, query: undefined, body, headers, user }, reply),
);

// ── Folders ──

/** GET /workflows-v2/folders: the folders the caller may see, a page at a time. */
export const listWorkflowFolders = controller(contracts.listFolders, { ...common }, async ({ query, body, headers, user }, reply) =>
  answer<Out<'listFolders'>>('listFolders', { params: undefined, query, body, headers, user }, reply),
);

/** GET /workflows-v2/folders/:id: one folder, with what the caller may do with it and in it. */
export const getWorkflowFolder = controller(contracts.getFolder, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'getFolder'>>('getFolder', { params, query: undefined, body, headers, user }, reply),
);

/** GET /workflows-v2/capabilities: what the caller may do at the top level. */
export const workflowCapabilities = controller(contracts.capabilities, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'capabilities'>>('capabilities', { params: undefined, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/folders: create a folder (201). */
export const createWorkflowFolder = controller(contracts.createFolder, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'createFolder'>>('createFolder', { params: undefined, query: undefined, body, headers, user }, reply),
);

/** PUT /workflows-v2/folders/:id: rename or move a folder. */
export const updateWorkflowFolder = controller(contracts.updateFolder, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'updateFolder'>>('updateFolder', { params, query: undefined, body, headers, user }, reply),
);

/** DELETE /workflows-v2/folders/:id: delete an empty folder. */
export const deleteWorkflowFolder = controller(contracts.deleteFolder, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'deleteFolder'>>('deleteFolder', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/move-batch: move folders and workflows in one go. */
export const moveWorkflowsBatch = controller(contracts.moveBatch, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'moveBatch'>>('moveBatch', { params: undefined, query: undefined, body, headers, user }, reply),
);

// ── Trigger drafts (the caller's own) ──

/** GET /workflows-v2/trigger-drafts: every draft the caller owns, across workflows. */
export const listMyTriggerDrafts = controller(contracts.listMyTriggerDrafts, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'listMyTriggerDrafts'>>('listMyTriggerDrafts', { params: undefined, query: undefined, body, headers, user }, reply),
);

/** GET /workflows-v2/workflows/:id/trigger-drafts: the caller's drafts for one workflow. */
export const listTriggerDrafts = controller(contracts.listTriggerDrafts, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'listTriggerDrafts'>>('listTriggerDrafts', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/trigger-drafts: save the run form as a new draft (201). */
export const createTriggerDraft = controller(contracts.createTriggerDraft, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'createTriggerDraft'>>('createTriggerDraft', { params, query: undefined, body: { ...body, data: await runForm(body.data, ctxOf(user).workspaceId) }, headers, user }, reply),
);

/** PUT /workflows-v2/workflows/:id/trigger-drafts/:draftId: overwrite one of the caller's drafts. */
export const updateTriggerDraft = controller(contracts.updateTriggerDraft, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'updateTriggerDraft'>>('updateTriggerDraft', { params, query: undefined, body: { ...body, data: await runForm(body.data, ctxOf(user).workspaceId) }, headers, user }, reply),
);

/** DELETE /workflows-v2/workflows/:id/trigger-drafts/:draftId: throw one of the caller's drafts away. */
export const deleteTriggerDraft = controller(contracts.deleteTriggerDraft, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'deleteTriggerDraft'>>('deleteTriggerDraft', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/workflows/:id/trigger-drafts/:draftId/run: run one of the caller's drafts (201 `{ executionId }`). */
export const runTriggerDraft = controller(contracts.runTriggerDraft, { ...common }, async ({ params, query, body, headers, user }, reply) =>
  answer<Out<'runTriggerDraft'>>('runTriggerDraft', { params, query, body, headers, user }, reply),
);

// ── Templates (the workspace's) ──

/** GET /workflows-v2/templates: the workspace's templates, newest first. */
export const listWorkflowTemplates = controller(contracts.listTemplates, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'listTemplates'>>('listTemplates', { params: undefined, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/templates: make a template of a workflow, or replace one (201). */
export const saveWorkflowTemplate = controller(contracts.saveTemplate, { ...common }, async ({ body, headers, user }, reply) =>
  answer<Out<'saveTemplate'>>('saveTemplate', { params: undefined, query: undefined, body, headers, user }, reply),
);

/** DELETE /workflows-v2/templates/:id: delete a template. */
export const deleteWorkflowTemplate = controller(contracts.deleteTemplate, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'deleteTemplate'>>('deleteTemplate', { params, query: undefined, body, headers, user }, reply),
);

/** POST /workflows-v2/templates/:id/use: make a workflow from a template (201). */
export const useWorkflowTemplate = controller(contracts.useTemplate, { ...common }, async ({ params, body, headers, user }, reply) =>
  answer<Out<'useTemplate'>>('useTemplate', { params, query: undefined, body, headers, user }, reply),
);
