import type { z } from 'zod';
import { UnreadableString, api, appsWorkflowErrorSchema } from '@xyne/spec';
import type {
  AuthSpecificValues,
  AvailableContext,
  ConditionOperator,
  ConnectorCredentialTypes,
  CredentialListResponse,
  CredentialSummary,
  FieldOptionsPage,
  OperatorDescriptor,
  RouteDefinition,
  RouteResponse,
  StepDescriptor,
  StepKind,
  StepSummary,
  TriggerCategory,
  TriggerDescriptor,
  TriggerSummary,
} from '@xyne/workflow-sdk';
import type { AnalyticsSummaryResult, ApprovalAnalyticsResult, TopError } from '@xyne/workflow-sdk/client';
import type { ConversationAnalytics } from '@xyne/workflow-sdk/conversational-flow';
import { ContractError, controller, type InvalidRequest, type Reply } from '@/framework/api';
import { adminOrOwner } from '@/framework/dashboardAccess';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { buildRouteRequest, ctxOf, packageRoute, routeFailure } from '@/workflowsV2/router';
import type { XyneCtx } from '@/workflowsV2/types';
import { backfillCredentials, backfillRuns } from '@/workflowsV2/encryption/backfill';
import { BackfillOwnerNotFoundError, backfillOwners } from '@/workflowsV2/ownerBackfill';
import { runDataEncrypted } from '@/workflowsV2/encryption/storedRunJson';
import { workflowText } from '@/workflowsV2/encryption/workflowForm';

// ─── Workflows (/workflows-v2/...): analytics, schema metadata, credentials. Session ──────────────
// The dashboard's side of @xyne/workflow-sdk's router (was workflowsV2/router.ts's session mount,
// `workflowsRouter` behind authMiddleware.authenticate). Each controller runs the package's own
// route handler on the checked request, with the helpers that mount uses, and answers what it
// answered: the success as the contract's JSON, a refusal as its status and `{ error }`.
//
// POST /credentials gets the tenant from the session, as the mount injected it: `attributes` is
// set to the caller's workspace and user, never the client's (the contract drops a sent one).
// /schema/:kind/:type/options gets no abort signal, as before (buildRouteRequest sets none).

// The contract's schemas are the package's types, checked here because @xyne/spec cannot import
// the package: an SDK bump that changes one fails the build, not the answer. Exact once `readonly`
// and intersections are flattened away (they change nothing on the wire). Where the package's type
// is an open set (`StepType`, `StepCategory`: a known union `| (string & {})`) or a TS enum, the
// contract has `string` or the enum's values, and the comparison uses the same.
type Plain<T> = T extends readonly (infer U)[] ? Plain<U>[] : T extends object ? { -readonly [K in keyof T]: Plain<T[K]> } : T;
type Same<A, B> = (<T>() => T extends Plain<A> ? 1 : 2) extends <T>() => T extends Plain<B> ? 1 : 2 ? true : false;
type With<T, O> = Omit<T, keyof O> & O;
type WireTrigger<T> = With<T, { type: string; category: `${TriggerCategory}` }>;
type WireStep<T> = With<T, { type: string; category: string; kind: `${StepKind}` }>;

const contracts = {
  analytics: api.workflowsV2.analytics,
  schema: api.workflowsV2.schema,
  credentials: api.workflowsV2.credentials,
  maintenance: api.workflowsV2.maintenance,
};
type Out<S extends z.ZodType> = z.output<S>;

/** A credential's values as the package takes them: each secret field as the ciphertext it arrived as. */
type Stored<T> = T extends unknown ? { [K in keyof T]: T[K] extends UnreadableString ? string : T[K] } : never;

/** The request's credential values for the package: an unreadable field as its ciphertext (never opened here), the rest as sent. */
function storedValues<T extends Record<string, unknown>>(values: T): Stored<T> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value instanceof UnreadableString ? workflowText(value) : value])) as Stored<T>;
}

const contractIsThePackage: {
  summary: Same<Out<typeof contracts.analytics.summary.response>, AnalyticsSummaryResult>;
  approvals: Same<Out<typeof contracts.analytics.approvals.response>, ApprovalAnalyticsResult>;
  topError: Same<Out<typeof contracts.analytics.topErrors.response>['topErrors'][number], TopError>;
  conversations: Same<Out<typeof contracts.analytics.conversations.response>, ConversationAnalytics>;
  credentialTypes: Same<Out<typeof contracts.schema.credentials.response>['connectors'][number], ConnectorCredentialTypes>;
  triggerSummary: Same<Out<typeof contracts.schema.triggers.response>['triggers'][number], WireTrigger<TriggerSummary>>;
  triggerDescriptor: Same<Out<typeof contracts.schema.trigger.response>, WireTrigger<TriggerDescriptor>>;
  stepSummary: Same<Out<typeof contracts.schema.steps.response>['steps'][number], WireStep<StepSummary>>;
  stepDescriptor: Same<Out<typeof contracts.schema.step.response>, WireStep<StepDescriptor>>;
  fieldOptions: Same<Out<typeof contracts.schema.options.response>, FieldOptionsPage>;
  operator: Same<Out<typeof contracts.schema.operators.response>['operators'][number], With<OperatorDescriptor, { value: `${ConditionOperator}` }>>;
  availableContext: Same<Out<typeof contracts.schema.availableContext.response>['context'], AvailableContext | null>;
  credentialList: Same<Out<typeof contracts.credentials.list.response>, CredentialListResponse>;
  credentialSummary: Same<Out<typeof contracts.credentials.create.response>, CredentialSummary>;
  credentialValues: Same<Stored<Out<typeof contracts.credentials.replace.body>['values']>, AuthSpecificValues>;
} = {
  summary: true,
  approvals: true,
  topError: true,
  conversations: true,
  credentialTypes: true,
  triggerSummary: true,
  triggerDescriptor: true,
  stepSummary: true,
  stepDescriptor: true,
  fieldOptions: true,
  operator: true,
  availableContext: true,
  credentialList: true,
  credentialSummary: true,
  credentialValues: true,
};
void contractIsThePackage;

/** The package routes served here, by their keys as the package declares them (resolved at startup). */
const KEYS = {
  analyticsSummary: 'GET /analytics/summary',
  analyticsApprovals: 'GET /analytics/approvals',
  analyticsTopErrors: 'GET /analytics/top-errors',
  analyticsConversations: 'GET /analytics/conversations',
  schemaCredentials: 'GET /schema/credentials',
  schemaTriggers: 'GET /schema/triggers',
  schemaSteps: 'GET /schema/steps',
  schemaTrigger: 'GET /schema/triggers/:type',
  schemaStep: 'GET /schema/steps/:type',
  schemaOptions: 'POST /schema/:kind/:type/options',
  schemaOperators: 'GET /schema/operators',
  schemaAvailableContext: 'POST /schema/available-context',
  credentialsList: 'GET /credentials',
  credentialsCreate: 'POST /credentials',
  credentialsReplace: 'PUT /credentials/:name',
  credentialsRevoke: 'POST /credentials/:name/revoke',
  credentialsUpdateAccess: 'POST /credentials/:name/workflows',
} as const;
type Key = (typeof KEYS)[keyof typeof KEYS];
const routes = Object.fromEntries(Object.values(KEYS).map((key) => [key, packageRoute(key)])) as Record<Key, RouteDefinition<XyneCtx>>;

// Every route here was on the session mount: re-check on an SDK bump that moves one.
for (const key of Object.values(KEYS)) {
  if (routes[key].access !== 'session' || routes[key].multipart || routes[key].rawBody) {
    throw new Error(`[workflows] ${key} is no longer a plain session route in @xyne/workflow-sdk; re-check its typed route`);
  }
}

/** A request that breaks its contract: 400 in the package's own refusal shape, `{ error }` (workflowError). */
export const invalidRequest: InvalidRequest = (issues) =>
  new ContractError(400, { error: issues.map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`).join('; ') });

type RunInput = {
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body: unknown;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  user: AuthenticatedUser | undefined;
};

/**
 * The package route's answer to the checked request, as the session caller; what it throws is a
 * ContractError (routeFailure: its own status below 500, else a logged 500 `Internal error`).
 */
async function run(key: Key, input: RunInput, attributed = false): Promise<RouteResponse> {
  const route = routes[key];
  try {
    const ctx = ctxOf(input.user);
    const request = buildRouteRequest(
      { params: input.params ?? {}, query: input.query ?? {}, body: input.body, headers: { ...input.headers }, files: undefined },
      false,
    );
    if (attributed) {
      // The tenant the credential is created in: the session's, overwriting anything sent.
      const body = (request.body ?? {}) as Record<string, unknown>;
      (request as { body: unknown }).body = { ...body, attributes: { workspaceId: ctx.workspaceId, createdByUserId: ctx.userId } };
    }
    return await route.handler(request, ctx);
  } catch (error) {
    const failure = routeFailure(error, key);
    throw new ContractError(failure.status, failure.body);
  }
}

/**
 * The package's answer: a JSON success with its status and headers on the reply (the body is
 * checked against the contract as it is sent), or its refusal, `{ error }` with its status. A
 * refusal that does not fit is a server error, as an answer that does not fit its contract is.
 */
function answer<T>(key: Key, response: RouteResponse, reply: Reply): T {
  if (response.stream || response.bodyStream || response.body instanceof Uint8Array) {
    throw new Error(`[workflows] ${key} answered a stream or bytes where JSON was expected; re-check on the SDK bump`);
  }
  if (response.status < 200 || response.status > 299) {
    const parsed = appsWorkflowErrorSchema.safeParse(response.body);
    if (!parsed.success) {
      logger.error('[workflows] refusal does not match its contract; not sent', { route: key, status: response.status, issues: parsed.error.issues });
      throw new ContractError(500, { error: 'Internal server error', code: 'RESPONSE_CONTRACT_VIOLATION' });
    }
    throw new ContractError(response.status, parsed.data, undefined, response.headers);
  }
  reply.status(response.status);
  for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, value);
  return response.body as T;
}

const options = { invalidRequest };

// ── Analytics ──

/** GET /workflows-v2/analytics/summary: runs since `since`, by day, status and workflow. */
export const workflowsAnalyticsSummary = controller(contracts.analytics.summary, { ...options }, async ({ query, headers, user }, reply) =>
  answer<Out<typeof contracts.analytics.summary.response>>(
    KEYS.analyticsSummary,
    await run(KEYS.analyticsSummary, { query, body: undefined, headers, user }),
    reply,
  ),
);

/** GET /workflows-v2/analytics/approvals: approvals decided since `since`, on time or late. */
export const workflowsAnalyticsApprovals = controller(contracts.analytics.approvals, { ...options }, async ({ query, headers, user }, reply) =>
  answer<Out<typeof contracts.analytics.approvals.response>>(
    KEYS.analyticsApprovals,
    await run(KEYS.analyticsApprovals, { query, body: undefined, headers, user }),
    reply,
  ),
);

/** GET /workflows-v2/analytics/top-errors: the most frequent failure messages. */
export const workflowsAnalyticsTopErrors = controller(contracts.analytics.topErrors, { ...options }, async ({ query, headers, user }, reply) =>
  answer<Out<typeof contracts.analytics.topErrors.response>>(
    KEYS.analyticsTopErrors,
    await run(KEYS.analyticsTopErrors, { query, body: undefined, headers, user }),
    reply,
  ),
);

/** GET /workflows-v2/analytics/conversations: one conversational flow's analytics. */
export const workflowsAnalyticsConversations = controller(contracts.analytics.conversations, { ...options }, async ({ query, headers, user }, reply) =>
  answer<Out<typeof contracts.analytics.conversations.response>>(
    KEYS.analyticsConversations,
    await run(KEYS.analyticsConversations, { query, body: undefined, headers, user }),
    reply,
  ),
);

// ── Schema metadata ──

/** GET /workflows-v2/schema/credentials: every credential type, by connector. */
export const workflowsSchemaCredentials = controller(contracts.schema.credentials, { ...options }, async ({ headers, user }, reply) =>
  answer<Out<typeof contracts.schema.credentials.response>>(
    KEYS.schemaCredentials,
    await run(KEYS.schemaCredentials, { body: undefined, headers, user }),
    reply,
  ),
);

/** GET /workflows-v2/schema/triggers: every trigger's summary. */
export const workflowsSchemaTriggers = controller(contracts.schema.triggers, { ...options }, async ({ headers, user }, reply) =>
  answer<Out<typeof contracts.schema.triggers.response>>(KEYS.schemaTriggers, await run(KEYS.schemaTriggers, { body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/schema/steps: every step's summary. */
export const workflowsSchemaSteps = controller(contracts.schema.steps, { ...options }, async ({ headers, user }, reply) =>
  answer<Out<typeof contracts.schema.steps.response>>(KEYS.schemaSteps, await run(KEYS.schemaSteps, { body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/schema/triggers/:type: one trigger with its JSON Schemas (404 unknown). */
export const workflowsSchemaTrigger = controller(contracts.schema.trigger, { ...options }, async ({ params, headers, user }, reply) =>
  answer<Out<typeof contracts.schema.trigger.response>>(KEYS.schemaTrigger, await run(KEYS.schemaTrigger, { params, body: undefined, headers, user }), reply),
);

/** GET /workflows-v2/schema/steps/:type: one step with its JSON Schemas (404 unknown). */
export const workflowsSchemaStep = controller(contracts.schema.step, { ...options }, async ({ params, headers, user }, reply) =>
  answer<Out<typeof contracts.schema.step.response>>(KEYS.schemaStep, await run(KEYS.schemaStep, { params, body: undefined, headers, user }), reply),
);

/** POST /workflows-v2/schema/:kind/:type/options: choices for one config field's picker. */
export const workflowsSchemaFieldOptions = controller(contracts.schema.options, { ...options }, async ({ params, body, headers, user }, reply) =>
  answer<Out<typeof contracts.schema.options.response>>(KEYS.schemaOptions, await run(KEYS.schemaOptions, { params, body, headers, user }), reply),
);

/** GET /workflows-v2/schema/operators: the condition operators. */
export const workflowsSchemaOperators = controller(contracts.schema.operators, { ...options }, async ({ headers, user }, reply) =>
  answer<Out<typeof contracts.schema.operators.response>>(KEYS.schemaOperators, await run(KEYS.schemaOperators, { body: undefined, headers, user }), reply),
);

/** POST /workflows-v2/schema/available-context: the variables in scope at a step. */
export const workflowsSchemaAvailableContext = controller(contracts.schema.availableContext, { ...options }, async ({ body, headers, user }, reply) =>
  answer<Out<typeof contracts.schema.availableContext.response>>(
    KEYS.schemaAvailableContext,
    await run(KEYS.schemaAvailableContext, { body, headers, user }),
    reply,
  ),
);

// ── Credentials (the answers never hold a credential's values: strict contract objects) ──

/** GET /workflows-v2/credentials: a page of credential summaries. */
export const workflowsCredentialsList = controller(contracts.credentials.list, { ...options }, async ({ query, headers, user }, reply) =>
  answer<Out<typeof contracts.credentials.list.response>>(KEYS.credentialsList, await run(KEYS.credentialsList, { query, body: undefined, headers, user }), reply),
);

/** POST /workflows-v2/credentials: create a credential in the caller's workspace; 201 with its summary. */
export const workflowsCredentialsCreate = controller(contracts.credentials.create, { ...options }, async ({ body, headers, user }, reply) =>
  answer<Out<typeof contracts.credentials.create.response>>(KEYS.credentialsCreate, await run(KEYS.credentialsCreate, { body: { ...body, values: storedValues(body.values) }, headers, user }, true), reply),
);

/** PUT /workflows-v2/credentials/:name: replace a credential's values; its summary. */
export const workflowsCredentialsReplace = controller(contracts.credentials.replace, { ...options }, async ({ params, body, headers, user }, reply) =>
  answer<Out<typeof contracts.credentials.replace.response>>(KEYS.credentialsReplace, await run(KEYS.credentialsReplace, { params, body: { values: storedValues(body.values) }, headers, user }), reply),
);

/** POST /workflows-v2/credentials/:name/workflows: replace the workflows allowed to use a credential; its summary. */
export const workflowsCredentialsUpdateAccess = controller(contracts.credentials.updateAccess, { ...options }, async ({ params, body, headers, user }, reply) =>
  answer<Out<typeof contracts.credentials.updateAccess.response>>(KEYS.credentialsUpdateAccess, await run(KEYS.credentialsUpdateAccess, { params, body, headers, user }), reply),
);

/** POST /workflows-v2/credentials/:name/revoke: revoke a credential; its summary. */
export const workflowsCredentialsRevoke = controller(contracts.credentials.revoke, { ...options }, async ({ params, body, headers, user }, reply) =>
  answer<Out<typeof contracts.credentials.revoke.response>>(KEYS.credentialsRevoke, await run(KEYS.credentialsRevoke, { params, body, headers, user }), reply),
);

// ── Maintenance ──

/** A workspace owner or admin sweeps the whole workspace (database access scoped to it, not to their own rows). */
const maintenanceOptions = { ...options, workspaceScoped: true, checks: { admin: adminOrOwner() } };

/** The workspace being backfilled: the caller's own. 409 where stored data is not encrypted. */
function maintenanceWorkspace(user: AuthenticatedUser | undefined): string {
  if (!user?.workspaceId) throw new ContractError(401, { error: 'Workspace not found for user' });
  if (!runDataEncrypted()) throw new ContractError(409, { error: 'Stored data is not encrypted in this deployment: there is nothing to backfill to' });
  return user.workspaceId;
}

/** POST /workflows-v2/maintenance/backfill-credentials: the workspace's credentials, in the stored form new ones have. */
export const workflowsBackfillCredentials = controller(contracts.maintenance.backfillCredentials, maintenanceOptions, async ({ user }) =>
  backfillCredentials(maintenanceWorkspace(user)),
);

/**
 * POST /workflows-v2/maintenance/backfill-owners: `userId` becomes the owner of every workflow,
 * folder and credential in the caller's workspace that has none, and each is made public.
 */
export const workflowsBackfillOwners = controller(contracts.maintenance.backfillOwners, maintenanceOptions, async ({ body, user }) => {
  if (!user?.workspaceId) throw new ContractError(401, { error: 'Workspace not found for user' });
  try {
    const result = await backfillOwners(user.workspaceId, body.userId);
    logger.info(`[workflows] ${user.id} backfilled owners for workspace ${user.workspaceId} to ${body.userId}: ${JSON.stringify(result)}`);
    return result;
  } catch (err) {
    if (err instanceof BackfillOwnerNotFoundError) throw new ContractError(404, { error: err.message });
    throw err;
  }
});

/** POST /workflows-v2/maintenance/backfill-runs: one page of the workspace's runs and their steps, in the stored form new ones have. */
export const workflowsBackfillRuns = controller(contracts.maintenance.backfillRuns, maintenanceOptions, async ({ query, user }) =>
  backfillRuns(maintenanceWorkspace(user), { ...(query.after ? { after: query.after } : {}), ...(query.limit ? { limit: Number(query.limit) } : {}) }),
);
