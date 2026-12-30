import { route } from "../../../core/api-route.js";
import { z } from "zod";
import { unreadableString } from "../../../core/unreadable-string.js";

// ─── Workflows (/workflows-v2/...): analytics, schema metadata, credentials. Session ──────────────
// The dashboard's workflow engine (@xyne/workflow-sdk's router, read through its client). The engine
// is the package's; these are its route definitions' wire format, written out. The backend checks
// at compile time that each schema here is exactly the package's own type
// (api/workflows-v2/settings.controller.ts), so an SDK bump that changes one fails the build.
//
// Refusals are the package's `{ error }` (workflowError: 400, 401, 403, 404, 409, 500), a request
// that breaks its contract included (400).
//
// Loose on purpose, and only where the shape is made at runtime: a step's or trigger's JSON Schemas
// (`configSchema`, `outputSchema`: built from each connector's own zod schema), the variable map
// of /schema/available-context (each entry is a step's output JSON Schema), the workflow definition
// it reads (`config`), and a field-options request's `config` (the step's or trigger's own config).

/** A JSON Schema the package builds at runtime from a connector's zod schema. */
const jsonSchema = z.record(z.string(), z.unknown());

// ── Analytics ──

const runsByDay = z.object({
  date: z.string(),
  COMPLETED: z.number(),
  FAILED: z.number(),
  RUNNING: z.number(),
  CANCELLED: z.number(),
});

/** The package's AnalyticsSummaryResult. */
export const analyticsSummary = z.object({
  totalRuns: z.number(),
  successRate: z.number(),
  /** Runs by execution status (`COMPLETED`, `FAILED`, …): only the statuses that occur. */
  byStatus: z.record(z.string(), z.number()),
  runsByDay: z.array(runsByDay),
  byWorkflow: z.array(
    z.object({
      workflowId: z.string(),
      name: z.string(),
      status: z.string(),
      eventType: z.string(),
      totalRuns: z.number(),
      failedRuns: z.number(),
      failureRate: z.number(),
      lastRunAt: z.string().nullable(),
    }),
  ),
  recentFailures: z.array(
    z.object({
      executionId: z.string(),
      workflowId: z.string(),
      workflowName: z.string(),
      createdAt: z.string(),
    }),
  ),
  activeWorkflows: z.number(),
  totalWorkflows: z.number(),
});

/** The package's ApprovalAnalyticsResult: approvals decided since `since`, on time or late, and the mean time to decide. */
export const approvalAnalytics = z.object({
  onTime: z.number(),
  late: z.number(),
  avgDecisionMs: z.number().nullable(),
  decisions: z.number(),
});

/** The package's TopError: a recurring failure message and the runs that hit it. */
export const topError = z.object({
  message: z.string(),
  count: z.number(),
  runs: z.array(z.object({ id: z.string(), workflowId: z.string() })),
});

const conversationJourney = {
  resolved: z.number(),
  handedOff: z.number(),
  leftWithoutChoosing: z.number(),
  leftMidway: z.number(),
  stillOpen: z.number(),
  errored: z.number(),
};

/** The package's ConversationAnalytics: what one conversational flow's runs add up to. */
export const conversationAnalytics = z.object({
  workflowId: z.string(),
  since: z.string(),
  until: z.string(),
  started: z.number(),
  journey: z.object(conversationJourney),
  routing: z.object({
    calls: z.number(),
    succeeded: z.number(),
    failed: z.number(),
  }),
  screens: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      kind: z.enum([
        "menu",
        "message",
        "input",
        "ask-ai",
        "router",
        "end",
        "handoff",
        "custom",
        "unknown",
      ]),
      path: z.array(z.string()),
      reached: z.number(),
      answered: z.number(),
      endedHere: z.number(),
      waitingHere: z.number(),
    }),
  ),
  bucketMs: z.number(),
  byDay: z.array(
    z.object({ ...conversationJourney, date: z.string(), started: z.number() }),
  ),
  timing: z.object({
    finishedAverageMs: z.number().nullable(),
    stepAverageMs: z.number().nullable(),
    processingPerConversationMs: z.number().nullable(),
    finishedMedianMs: z.number().nullable(),
    finishedP90Ms: z.number().nullable(),
    abandonedMedianMs: z.number().nullable(),
  }),
  turns: z.object({
    average: z.number(),
    median: z.number(),
    buckets: z.array(z.object({ label: z.string(), runs: z.number() })),
  }),
  sampled: z.boolean(),
  coveredFrom: z.string().nullable(),
});

/** `/workflows-v2/analytics`: run, approval and conversation analytics. Dates are ISO 8601 strings. */
export const workflowsV2Analytics = route("/analytics", {
  /** Runs since `since`, by day over `rangeDays` (default 7), optionally in one folder. */
  summary: {
    method: "GET",
    path: "/summary",
    query: z.object({
      since: z.string(),
      rangeDays: z.string().optional(),
      folderId: z.string().optional(),
    }),
    response: analyticsSummary,
  },
  /** Approvals decided since `since`, on time or late. */
  approvals: {
    method: "GET",
    path: "/approvals",
    query: z.object({ since: z.string() }),
    response: approvalAnalytics,
  },
  /** The `limit` (default 5) most frequent failure messages, optionally since `since` and in one folder. */
  topErrors: {
    method: "GET",
    path: "/top-errors",
    query: z.object({
      since: z.string().optional(),
      limit: z.string().optional(),
      folderId: z.string().optional(),
    }),
    response: z.object({ topErrors: z.array(topError) }),
  },
  /**
   * One conversational flow's analytics from `since` to `until` (default now), cut to the newest
   * week. 400 when the workflow is not a conversational flow.
   */
  conversations: {
    method: "GET",
    path: "/conversations",
    query: z.object({
      workflowId: z.string(),
      since: z.string(),
      until: z.string().optional(),
    }),
    response: conversationAnalytics,
  },
});

// ── Schema metadata (what the builder renders from) ──

/** The package's CredentialTypeRef: a credential type a step or trigger accepts. */
const credentialTypeRef = z.object({ credType: z.string(), label: z.string() });

/** The package's CredentialSlot: a config field that names a credential. */
const credentialSlot = z.object({ name: z.string(), required: z.boolean() });

/** The package's CredentialAuthType. */
export const credentialAuthType = z.enum([
  "bearer",
  "basic",
  "custom_header",
  "oauth2_client_credentials",
  "secret",
  "endpoint_key",
]);

/** The package's ConnectorCredentialTypes: each connector's credential types and the form each needs. */
export const connectorCredentialTypes = z.object({
  connectorId: z.string(),
  connectorName: z.string(),
  credentials: z.array(
    z.object({
      credType: z.string(),
      label: z.string(),
      description: z.string().optional(),
      authType: credentialAuthType,
      /** The form's fields (no values: this is the form, not a credential). */
      fields: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          control: z.enum(["password", "text", "url"]),
          placeholder: z.string().optional(),
        }),
      ),
    }),
  ),
});

/** The package's TriggerSummary. `type` and `category` are open sets (connectors add their own). */
export const triggerSummary = z.object({
  type: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.enum(["event", "webhook", "cron", "manual"]),
  icon: z.string().optional(),
  connectorId: z.string().optional(),
  connectorName: z.string().optional(),
  connectorIcon: z.string().optional(),
});

/** The package's TriggerDescriptor: the summary with its config form and output, as JSON Schema. */
export const triggerDescriptor = triggerSummary.extend({
  configSchema: jsonSchema,
  outputSchema: jsonSchema,
  requiresScopeFilter: z.boolean(),
  scopeFilterFields: z.array(z.string()),
  credentialSlots: z.array(credentialSlot),
  credential: z.array(credentialTypeRef),
  webhook: z.boolean(),
});

/** The package's StepSummary. `type` and `category` are open sets (connectors add their own). */
export const stepSummary = z.object({
  type: z.string(),
  name: z.string(),
  description: z.string(),
  category: z.string(),
  kind: z.enum(["action", "control"]),
  icon: z.string().optional(),
  connectorId: z.string().optional(),
  connectorName: z.string().optional(),
  connectorIcon: z.string().optional(),
  /** Control-flow steps only. */
  branchModel: z.enum(["iterate", "fanout", "map"]).optional(),
  jumps: z.enum(["catch", "pass", "block"]).optional(),
});

/** The package's StepDescriptor: the summary with its config form and output, as JSON Schema. */
export const stepDescriptor = stepSummary.extend({
  configSchema: jsonSchema,
  outputSchema: jsonSchema,
  credentialSlots: z.array(credentialSlot),
  credential: z.array(credentialTypeRef),
  declaredOutputs: z.array(z.object({ key: z.string(), label: z.string() })),
  requiredServices: z.array(z.string()),
  mayEmit: z.array(z.string()),
});

/** The package's FieldOptionsPage: one page of choices for a config field's picker. */
export const fieldOptionsPage = z.object({
  items: z.array(
    z.object({
      value: z.string(),
      label: z.string(),
      description: z.string().optional(),
      hint: z.string().optional(),
      icon: z.string().optional(),
      group: z.string().optional(),
      disabled: z.boolean().optional(),
      disabledReason: z.string().optional(),
    }),
  ),
  nextCursor: z.string().optional(),
  total: z.number().optional(),
  notice: z.string().optional(),
});

/** The package's OperatorDescriptor: a condition operator and what value it takes. */
export const operatorDescriptor = z.object({
  value: z.enum([
    "eq",
    "neq",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "gt",
    "gte",
    "lt",
    "lte",
    "exists",
    "not_exists",
    "is_empty",
  ]),
  label: z.string(),
  valueType: z.enum(["string", "number", "boolean", "none"]),
  needs: z
    .enum([
      "string",
      "number",
      "boolean",
      "array",
      "object",
      "scalar",
      "unknown",
    ])
    .optional(),
});

/**
 * The package's AvailableContext: the variables in scope at a step, by path, each a step's output
 * JSON Schema (made at runtime). null when the step is not in the workflow.
 */
export const availableContext = z.record(z.string(), jsonSchema).nullable();

const schemaTypeParams = z.object({ type: z.string() });

/** `/workflows-v2/schema`: the steps, triggers, credential types and operators the builder renders. */
export const workflowsV2Schema = route("/schema", {
  /** Every credential type, by connector. */
  credentials: {
    method: "GET",
    path: "/credentials",
    response: z.object({ connectors: z.array(connectorCredentialTypes) }),
  },
  triggers: {
    method: "GET",
    path: "/triggers",
    response: z.object({ triggers: z.array(triggerSummary) }),
  },
  steps: {
    method: "GET",
    path: "/steps",
    response: z.object({ steps: z.array(stepSummary) }),
  },
  /** One trigger with its JSON Schemas; 404 when no connector provides it. */
  trigger: {
    method: "GET",
    path: "/triggers/:type",
    params: schemaTypeParams,
    response: triggerDescriptor,
  },
  /** One step with its JSON Schemas; 404 when no connector provides it. */
  step: {
    method: "GET",
    path: "/steps/:type",
    params: schemaTypeParams,
    response: stepDescriptor,
  },
  /**
   * Choices for one config field (`field`) of a step or trigger (`kind`: `steps` / `triggers`, else
   * 400), as the person editing it: `workflowId` (the workflow being edited) or `folderId` (where a
   * new one is made) names the tenant. `values` resolves stored choices back to their labels.
   */
  options: {
    method: "POST",
    path: "/:kind/:type/options",
    params: z.object({ kind: z.string(), type: z.string() }),
    body: z.object({
      field: z.string(),
      /** The step's or trigger's config so far: its shape is the component's, known only at runtime. */
      config: z.record(z.string(), z.unknown()).nullish(),
      search: z.string().nullish(),
      cursor: z.string().nullish(),
      values: z.array(z.string()).nullish(),
      workflowId: z.string().nullish(),
      folderId: z.string().nullish(),
      template: z.object({ id: z.string(), path: z.string(), answers: z.record(z.string(), z.unknown()) }).nullish(),
    }),
    response: fieldOptionsPage,
  },
  operators: {
    method: "GET",
    path: "/operators",
    response: z.object({ operators: z.array(operatorDescriptor) }),
  },
  /** The variables in scope at step `atStepId` of the workflow definition `config`. */
  availableContext: {
    method: "POST",
    path: "/available-context",
    body: z.object({
      /** A whole workflow definition (WorkflowConfig): its steps' configs are each component's own. */
      config: z.record(z.string(), z.unknown()),
      atStepId: z.string(),
    }),
    response: z.object({ context: availableContext }),
  },
});

// ── Credentials ──
//
// A credential's values are write-only. Its secret fields (a token, a password, a key) are
// unreadable: the client encrypts them, and the handler stores the ciphertext it is handed. The
// rest (a username, a header's name, an address) are plain. Nothing is ever answered. Every answer below is a strict object, so
// a secret that leaked into an answer is a contract violation (500, not sent), not a stripped field.

/** The package's CredentialSummary: never the values. Times are epoch milliseconds. */
export const credentialSummary = z.strictObject({
  name: z.string(),
  credType: z.string(),
  authType: credentialAuthType,
  status: z.enum(["ACTIVE", "REVOKED"]),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** The only workflows that may use it; none when empty. Always sent by this host. */
  allowedWorkflowIds: z.array(z.string()).optional(),
});

/** The package's Action: what the caller may do on a resource. */
export const workflowAction = z.enum([
  "workflow:read",
  "workflow:update",
  "workflow:delete",
  "workflow:activate",
  "workflow:approve",
  "workflow:run",
  "workflow:share",
  "folder:read",
  "folder:update",
  "folder:delete",
  "folder:share",
  "workflow:create",
  "folder:create",
  "template:create",
  "execution:read",
  "execution:approve",
  "execution:rerun",
  "execution:cancel",
  "credential:read",
  "credential:manage",
  "template:read",
  "template:manage",
]);

/** The package's CredentialListItem: the summary, its scope, and what the caller may do with it. */
export const credentialListItem = z.strictObject({
  summary: credentialSummary,
  attributes: z
    .strictObject({
      workspaceId: z.string(),
      createdByUserId: z.string().optional(),
      isPublic: z.boolean().optional(),
      workflowId: z.string().optional(),
    })
    .optional(),
  permittedActions: z.array(workflowAction).optional(),
});

/** The package's AuthSpecificValues: one auth type's values (the server checks them against the type's). */
export const credentialValues = z.union([
  z.strictObject({ token: unreadableString() }),
  z.strictObject({ username: z.string(), password: unreadableString() }),
  z.strictObject({ name: z.string(), value: unreadableString() }),
  z.strictObject({
    tokenUrl: z.string(),
    clientId: z.string(),
    clientSecret: unreadableString(),
  }),
  z.strictObject({ value: unreadableString() }),
  z.strictObject({ endpoint: z.string(), apiKey: unreadableString() }),
]);

const credentialName = z.object({ name: z.string() });

/** `/workflows-v2/credentials`: the workspace's credential vault. */
export const workflowsV2Credentials = route("/credentials", {
  /** A page of credentials (ACTIVE and REVOKED), by name. */
  list: {
    method: "GET",
    path: "",
    query: z.object({
      limit: z.string().optional(),
      cursor: z.string().optional(),
    }),
    response: z.strictObject({
      credentials: z.array(credentialListItem),
      nextCursor: z.string().optional(),
      /** Whether credentials here take workflow allow-lists (always, on this host). */
      supportsWorkflowAccess: z.boolean().optional(),
    }),
  },
  /**
   * Create a credential of a connector's type (`credType`); `values` must fit its auth type. Only
   * the workflows in `allowedWorkflowIds` may use it: none when it is empty or left out. 201
   * with its summary; 403 without `credential:manage`; 409 when the name is taken.
   */
  create: {
    method: "POST",
    path: "",
    body: z.object({
      name: z.string(),
      credType: z.string(),
      values: credentialValues,
      allowedWorkflowIds: z.array(z.string()).optional(),
    }),
    response: credentialSummary,
  },
  /** Replace a credential's values (checked against its stored auth type); 404, 403, 409 when revoked. */
  replace: {
    method: "PUT",
    path: "/:name",
    params: credentialName,
    body: z.object({ values: credentialValues }),
    response: credentialSummary,
  },
  /**
   * Replace the workflows allowed to use a credential: only these from now on, none when empty.
   * 404, 403 without `credential:manage` or a workflow the caller cannot read, 409 when revoked.
   */
  updateAccess: {
    method: "POST",
    path: "/:name/workflows",
    params: credentialName,
    body: z.object({ workflowIds: z.array(z.string()) }),
    response: credentialSummary,
  },
  /** Revoke a credential (ACTIVE → REVOKED, idempotent); 404, 403. */
  revoke: {
    method: "POST",
    path: "/:name/revoke",
    params: credentialName,
    response: credentialSummary,
  },
});

// ── Maintenance (a workspace owner or admin, once per workspace) ──

/** What a backfill did to the rows it read. `next` is where to go on from; null when there are no more. */
export const backfillResult = z.strictObject({
  scanned: z.number(),
  changed: z.number(),
  /** Left alone: already in the stored form, or a run that is still going. */
  skipped: z.number(),
  failed: z.number(),
  next: z.string().nullable(),
});

/**
 * Rows written before run data and credentials were stored encrypted, brought to the form new
 * rows have, for the caller's workspace. Each call may be repeated: a row already in that form is
 * skipped. 403 for anyone but an owner or admin; 409 where stored data is not encrypted.
 */
export const workflowsV2Maintenance = route("/maintenance", {
  /** Every credential of the workspace: each secret field as workspace ciphertext. */
  backfillCredentials: {
    method: "POST",
    path: "/backfill-credentials",
    response: backfillResult,
  },
  /** One page of the workspace's runs, oldest first, with their steps: `after` is the last answer's `next`. */
  backfillRuns: {
    method: "POST",
    path: "/backfill-runs",
    query: z.object({
      after: z.string().optional(),
      limit: z.string().regex(/^\d+$/).optional(),
    }),
    response: backfillResult,
  },
  /**
   * Every workflow, folder and credential that has no owner (made before roles existed) gets
   * `userId` as its owner and is made public. Not tied to encryption: answers where it is off too.
   * 404 when `userId` is not a person in the workspace.
   */
  backfillOwners: {
    method: "POST",
    path: "/backfill-owners",
    body: z.strictObject({ userId: z.string().min(1) }),
    response: backfillResult,
  },
});

// ── Webhooks (no login: the workflow's trigger verifies the sender) ──

/** What the provider sent on the query string (a handshake's `hub.challenge`, say): the provider's own. */
const providerQuery = z.record(z.string(), z.unknown());
const webhookParams = z.object({ workflowId: z.string() });

/**
 * `/workflows-v2/webhooks`: a workflow's webhook trigger. The answer is the trigger's own (status,
 * headers and body as the trigger replies: JSON, text, or nothing), written as it is; a failure
 * before the trigger replies is a workflowError. Rate limited per caller.
 */
export const workflowsV2Webhooks = route("/webhooks", {
  /** A provider's GET handshake (e.g. Meta's `hub.challenge`): answered by the trigger, never starts a run. */
  handshake: {
    method: "GET",
    path: "/:workflowId",
    params: webhookParams,
    query: providerQuery,
    /** The trigger's reply: its shape is the provider's, known only at runtime. */
    response: z.unknown(),
    stream: true,
  },
  /**
   * A provider's delivery. The body is read as the exact bytes sent (any content type, up to 10mb),
   * which the trigger verifies its signature over before it starts a run.
   */
  receive: {
    method: "POST",
    path: "/:workflowId",
    params: webhookParams,
    query: providerQuery,
    /** The trigger's reply: its shape is the provider's, known only at runtime. */
    response: z.unknown(),
    stream: true,
  },
});
