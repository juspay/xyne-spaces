import type { RequestHandler } from 'express';
import type { z } from 'zod';
import {
  api,
  appsWorkflowConversationConflictSchema,
  appsWorkflowConversationStreamEventSchema,
  appsWorkflowDeliveryAcceptedSchema,
  appsWorkflowDeliveryRefusedSchema,
  appsWorkflowErrorSchema,
  appsWorkflowTurnSchema,
} from '@xyne/spec';
import type { DeliveryOutcome, RouteDefinition, RouteResponse } from '@xyne/workflow-sdk';
import type { ConversationStreamEvent, Turn } from '@xyne/workflow-sdk/conversational-flow';
import { appPermission } from '@/apps/access';
import { type AccessCheck, type CheckInput, ContractError, controller, type InvalidRequest, type Reply, stream, type StreamAnswer } from '@/framework/api';
import { requirePermission } from '@/middleware/requirePermission';
import { workflowAttachmentUpload } from '@/middleware/upload';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import {
  assertTriggerableWorkflow,
  attachmentRefusal,
  buildRouteRequest,
  ctxOf,
  nonBlank,
  packageRoute,
  resolveWorkflowUploadScope,
  routeFailure,
  triggerableWorkflowGuard,
  workflowOfExecution,
  writeRouteStream,
} from '@/workflowsV2/router';
import { conversationTurn, workflowForm } from '@/workflowsV2/encryption/workflowForm';
import type { XyneCtx } from '@/workflowsV2/types';

// ─── Xyne Apps workflows (/apps/workflows/...), bot token ─────────────────────────────────────────
// The bot side of @xyne/workflow-sdk's router (was apps/routes/workflows.ts → workflowsV2/router.ts's
// app mount). Each controller runs the package's own route handler on the checked request, with
// the helpers the session mount uses (workflowsV2/router.ts), and answers what it answered: the
// success as the contract's JSON, a refusal as its status and body, server-sent events as the
// package framed them.
//
// Steps: the install's `workflows:start` scope, then the workflow the request acts on must be in
// the bot's workspace and attached to the install. On the multipart routes the upload step runs
// both before its parser too, as the Express chain did, so an app that may not call the route
// stores no file; the checks then run again as the route's own.

// The contract's schemas are the package's types, checked here because @xyne/spec cannot import
// the package: an SDK bump that changes one fails the build, not the answer (shapeAnswer would
// otherwise strip a new field, or refuse the answer as a contract violation).
// Exact (an optional field one side lacks is a difference too), once `readonly` and intersections
// are flattened away: they change nothing on the wire.
type Plain<T> = T extends readonly (infer U)[] ? Plain<U>[] : T extends object ? { -readonly [K in keyof T]: Plain<T[K]> } : T;
type Same<A, B> = (<T>() => T extends Plain<A> ? 1 : 2) extends <T>() => T extends Plain<B> ? 1 : 2 ? true : false;
const contractIsThePackage: {
  turn: Same<z.output<typeof appsWorkflowTurnSchema>, Turn>;
  streamEvent: Same<z.output<typeof appsWorkflowConversationStreamEventSchema>, ConversationStreamEvent>;
  delivery: Same<z.output<typeof appsWorkflowDeliveryAcceptedSchema> | z.output<typeof appsWorkflowDeliveryRefusedSchema>, DeliveryOutcome>;
  conflictTurn: Same<z.output<typeof appsWorkflowConversationConflictSchema>['turn'], Turn>;
} = { turn: true, streamEvent: true, delivery: true, conflictTurn: true };
void contractIsThePackage;

const contracts = api.apps.workflows;

/** The package routes served here, by their keys as the package declares them (resolved at startup). */
const KEYS = {
  trigger: 'POST /v2/workflows/:workflowId/trigger/v2',
  wait: 'POST /executions/:execId/waits/:stepId',
  converse: 'POST /conversations',
  get: 'GET /conversations/:id',
  end: 'POST /conversations/:id/end',
} as const;
type Key = (typeof KEYS)[keyof typeof KEYS];
const routes = Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, packageRoute(key)])) as Record<
  keyof typeof KEYS,
  RouteDefinition<XyneCtx>
>;

const permission = appPermission('workflows:start');

/** A request that breaks its contract: 400 in the package's own refusal shape, `{ error }` (workflowError). */
const invalidRequest: InvalidRequest = (issues) =>
  new ContractError(400, { error: issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`).join('; ') });

/** What every route here runs: the limiter as the Express mount had it, and its refusal shape. */
const common = { rateLimit: 'appWorkflow' as const, invalidRequest };

/**
 * The workflow `find` names must be in the bot's workspace and attached to its install; else 404
 * `{ error: 'Workflow not found' }` (the same for all three cases), or a logged 500.
 */
function attachedWorkflow<C>(key: Key, find: (input: CheckInput<C>) => Promise<string | undefined>): AccessCheck<void> {
  return async (input: CheckInput<C>) => {
    try {
      await assertTriggerableWorkflow(input.app?.installedAppId || null, ctxOf(input.user), () => find(input));
    } catch (error) {
      const refusal = attachmentRefusal(error, key);
      throw new ContractError(refusal.status, refusal.body);
    }
  };
}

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

/**
 * A multipart route's upload step, as the Express chain ran it: the `workflows:start` scope and
 * the attachment guard before the parser (which writes files to storage as it parses), then the workflow upload
 * scope and the parser (any field name, up to 10 files). JSON bodies pass through it.
 */
function workflowUpload(key: Key, find: (params: Record<string, string>) => Promise<string | undefined>): RequestHandler {
  return inOrder([
    requirePermission('workflows:start'),
    triggerableWorkflowGuard(key, (req) => find(req.params)),
    resolveWorkflowUploadScope,
    workflowAttachmentUpload.any(),
  ]);
}

type RunInput = {
  params: Record<string, string>;
  query: Record<string, string | undefined> | undefined;
  body: unknown;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  files: Express.Multer.File[] | undefined;
  user: AuthenticatedUser | undefined;
};

/** The package route's answer to the checked request; what it throws is a ContractError (routeFailure). */
async function run(key: Key, route: RouteDefinition<XyneCtx>, input: RunInput): Promise<RouteResponse> {
  try {
    const request = buildRouteRequest(
      { params: input.params, query: input.query ?? {}, body: input.body, headers: { ...input.headers }, files: input.files },
      route.rawBody === true,
    );
    return await route.handler(request, ctxOf(input.user));
  } catch (error) {
    const failure = routeFailure(error, key);
    throw new ContractError(failure.status, failure.body);
  }
}

/**
 * A package answer that is not a success, as the refusal its contract names: the status and the
 * body as the package sent them. A body that does not fit is a server error, as an answer that
 * does not fit its contract is (framework/api.ts shapeAnswer).
 */
function refusal(key: Key, response: RouteResponse, schema: z.ZodType): ContractError {
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    logger.error('[workflows] refusal does not match its contract; not sent', { route: key, status: response.status, issues: parsed.error.issues });
    return new ContractError(500, { error: 'Internal server error', code: 'RESPONSE_CONTRACT_VIOLATION' });
  }
  // Some refusals (a wait's outcome) carry no `error`: ContractError sends any body as it is.
  return new ContractError(response.status, parsed.data as ContractError['body'], undefined, response.headers);
}

/** The package's JSON success: its status and headers on the reply; the body is checked against the contract as it is sent. */
function success<T>(key: Key, response: RouteResponse, reply: Reply): T {
  if (response.stream || response.bodyStream || response.body instanceof Uint8Array) {
    throw new Error(`[workflows] ${key} answered a stream or bytes where JSON was expected; re-check on the SDK bump`);
  }
  reply.status(response.status);
  for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, value);
  return response.body as T;
}

const isSuccess = (response: RouteResponse): boolean => response.status >= 200 && response.status < 300;

/** What `trigger` and its sealed twin share: the upload, the bot's permission, the workflow attached to the bot. */
function triggerOptions<C extends typeof contracts.trigger | typeof contracts.triggerSealed>() {
  return {
    ...common,
    parent: { kind: 'workflow', from: 'params.workflowId' } as const,
    upload: workflowUpload(KEYS.trigger, (params) => Promise.resolve(params['workflowId'])),
    checks: { permission, workflow: attachedWorkflow<C>(KEYS.trigger, ({ params }) => Promise.resolve(params.workflowId)) },
  };
}

/** What `wait` and its sealed twin share: the upload, the bot's permission, the workflow of the run. */
function waitOptions<C extends typeof contracts.wait | typeof contracts.waitSealed>() {
  return {
    ...common,
    parent: { kind: 'workflowRun', from: 'params.execId' } as const,
    upload: workflowUpload(KEYS.wait, (params) => workflowOfExecution(params['execId'])),
    checks: { permission, workflow: attachedWorkflow<C>(KEYS.wait, ({ params }) => workflowOfExecution(params.execId)) },
  };
}

/** A trigger's answer, plain or sealed: 201 `{ executionId }`, or the package's refusal. */
function triggerAnswer(response: RouteResponse, reply: Reply): { executionId: string } {
  if (!isSuccess(response)) throw refusal(KEYS.trigger, response, appsWorkflowErrorSchema);
  return success<{ executionId: string }>(KEYS.trigger, response, reply);
}

/** A wait's answer, plain or sealed: the outcome with the status the package gives it, or the refusal. */
function waitAnswer(response: RouteResponse, reply: Reply): z.output<typeof appsWorkflowDeliveryAcceptedSchema> {
  if (!isSuccess(response)) {
    // A refused outcome, or the package's own 400 (a refused file, a missing id).
    const refused = (response.body as { kind?: unknown } | null)?.kind !== undefined;
    throw refusal(KEYS.wait, response, refused ? appsWorkflowDeliveryRefusedSchema : appsWorkflowErrorSchema);
  }
  return success<z.output<typeof appsWorkflowDeliveryAcceptedSchema>>(KEYS.wait, response, reply);
}

/** A conversation's answer: its server-sent events, the turn, or the refusal (400, 403, 404, 409). */
function conversationAnswer(key: Key, response: RouteResponse, reply: Reply): Turn | StreamAnswer {
  if (response.stream) {
    const events = response.stream;
    reply.status(response.status);
    // writeRouteStream re-encrypts each frame for the bot's transit proxy, as a JSON answer is.
    return stream((res) => writeRouteStream(res, { ...response, stream: events }));
  }
  if (!isSuccess(response)) {
    throw refusal(key, response, response.status === 409 ? appsWorkflowConversationConflictSchema : appsWorkflowErrorSchema);
  }
  return success<Turn>(key, response, reply);
}

/**
 * POST /apps/workflows/v2/workflows/:workflowId/trigger/v2: start a run through the workflow's API
 * trigger, its payload multipart (or JSON). 201 `{ executionId }`.
 */
export const triggerWorkflow = controller(
  contracts.trigger,
  triggerOptions<typeof contracts.trigger>(),
  async ({ params, body, headers, files, user }, reply) =>
    triggerAnswer(await run(KEYS.trigger, routes.trigger, { params, query: undefined, body, headers, files, user }), reply),
);

/**
 * POST /apps/workflows/executions/:execId/waits/:stepId: answer a run's wait, JSON or multipart.
 * The outcome, with the status the package gives it (202 applied, 200 ignored; 404, 409, 400, 422).
 */
export const answerWait = controller(
  contracts.wait,
  waitOptions<typeof contracts.wait>(),
  async ({ params, query, body, headers, files, user }, reply) =>
    waitAnswer(await run(KEYS.wait, routes.wait, { params, query, body, headers, files, user }), reply),
);

/**
 * POST /apps/workflows/v2/workflows/:workflowId/trigger/v2/sealed: `trigger` as the transit proxy
 * sends it, the payload one encrypted JSON text in `input`. The package route is the same; its
 * payload is the form split by the encryption service (workflowForm.ts). 201 `{ executionId }`.
 */
export const triggerWorkflowSealed = controller(
  contracts.triggerSealed,
  // Multipart from the transit proxy: the text fields in `input`, the files as containers (clientFileEncryption).
  triggerOptions<typeof contracts.triggerSealed>(),
  async ({ params, body, headers, files, user }, reply) => {
    const payload = await workflowForm(body.input, ctxOf(user).workspaceId);
    return triggerAnswer(await run(KEYS.trigger, routes.trigger, { params, query: undefined, body: payload, headers, files, user }), reply);
  },
);

/**
 * POST /apps/workflows/executions/:execId/waits/:stepId/sealed: `wait` as the transit proxy sends
 * it, the answer one encrypted JSON text in `input`, split before the package reads it. The outcome, as `wait`'s.
 */
export const answerWaitSealed = controller(
  contracts.waitSealed,
  waitOptions<typeof contracts.waitSealed>(),
  async ({ params, query, body, headers, files, user }, reply) => {
    const answer = await workflowForm(body.input, ctxOf(user).workspaceId);
    return waitAnswer(await run(KEYS.wait, routes.wait, { params, query, body: answer, headers, files, user }), reply);
  },
);

/**
 * POST /apps/workflows/conversations: start a conversation, answer its turn, or ask for it; the
 * turn (201 started, 200), or server-sent events with `stream: true`.
 */
export const converse = controller(
  contracts.converse,
  {
    ...common,
    // A conversation id is its run's id; workflowId only starts one (the check's precedence).
    parent: [
      { kind: 'workflowRun', from: 'body.conversationId' },
      { kind: 'workflow', from: 'body.workflowId' },
    ],
    checks: {
      permission,
      // Same precedence as the SDK: a conversationId wins, and workflowId is only read to
      // start. Reading workflowId first would let an attached id vouch for someone else's run.
      workflow: attachedWorkflow<typeof contracts.converse>(KEYS.converse, ({ body }) => {
        const conversationId = nonBlank(body.conversationId);
        return conversationId ? workflowOfExecution(conversationId) : Promise.resolve(nonBlank(body.workflowId));
      }),
    },
  },
  // The typed answer as stored text, the values and context split (workflowForm.ts), as the browser's turn.
  async ({ body, headers, files, user }, reply) =>
    conversationAnswer(
      KEYS.converse,
      await run(KEYS.converse, routes.converse, { params: {}, query: undefined, body: await conversationTurn(body, ctxOf(user).workspaceId), headers, files, user }),
      reply,
    ),
);

/** GET /apps/workflows/conversations/:id: the current turn, or server-sent events to its end with `?stream`. */
export const getConversation = controller(
  contracts.get,
  {
    ...common,
    parent: { kind: 'workflowRun', from: 'params.id' },
    checks: {
      permission,
      workflow: attachedWorkflow<typeof contracts.get>(KEYS.get, ({ params }) => workflowOfExecution(params.id)),
    },
  },
  async ({ params, query, body, headers, files, user }, reply) =>
    conversationAnswer(KEYS.get, await run(KEYS.get, routes.get, { params, query, body, headers, files, user }), reply),
);

/** POST /apps/workflows/conversations/:id/end: end a conversation; its final turn. */
export const endConversation = controller(
  contracts.end,
  {
    ...common,
    parent: { kind: 'workflowRun', from: 'params.id' },
    checks: {
      permission,
      workflow: attachedWorkflow<typeof contracts.end>(KEYS.end, ({ params }) => workflowOfExecution(params.id)),
    },
  },
  async ({ params, body, headers, files, user }, reply) => {
    const response = await run(KEYS.end, routes.end, { params, query: undefined, body, headers, files, user });
    if (!isSuccess(response)) throw refusal(KEYS.end, response, appsWorkflowErrorSchema);
    return success<Turn>(KEYS.end, response, reply);
  },
);
