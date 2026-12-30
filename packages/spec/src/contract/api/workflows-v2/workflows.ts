import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableJson } from '../../../core/unreadable-string.js';

// ─── Workflow definitions and folders (/workflows-v2/...), session ────────────────────────────────
// The dashboard's workflow editor and list (@xyne/workflow-sdk's client, at /api/workflows-v2): the
// workflows and folders a user may see, their lifecycle (activate, review, deactivate), a manual
// run, and a definition's validation. The engine is the package's (createWorkflowRouter); these are
// its route definitions' wire format, written out. The backend checks at compile time that each
// answer schema here is exactly the package's own type (api/workflows-v2/workflows.controller.ts),
// so an SDK bump that changes one fails the build instead of the answer.
//
// What a user may see and do is the package's own per-workflow authorization (the host authorizer,
// given the session's user and workspace): a refusal is 403 `{ error }`, a workflow or folder the
// user cannot see is 404 `{ error }`. Every refusal is `{ error }` (workflowError in
// ../apps/workflows), a request that breaks its contract included (400). A `name` must be letters,
// digits, spaces and _ ( ) + - (else 400).
//
// Dates (`createdAt`, `updatedAt`, `submittedAt`) are ISO strings on the wire.
//
// Loose on purpose, and only where a workflow defines the shape at runtime: a definition's trigger
// and step configs (each trigger and step type's own schema, from the connector registry) and the
// rest of a definition past its envelope (validated by the package's ConfigValidator, which answers
// with issues rather than refusing), a manual run's payload (the workflow's input form), and the
// host-defined `metadata` bag.

/** A workflow-defined value: its shape is the workflow's own (its form or its trigger), known only at runtime. */
const workflowDefined = z.record(z.string(), z.unknown());

/** The package's action vocabulary (`Action`): what a caller may do, and what the UI gates its buttons on. */
export const workflowAction = z.enum([
  'workflow:read',
  'workflow:update',
  'workflow:delete',
  'workflow:activate',
  'workflow:approve',
  'workflow:run',
  'workflow:share',
  'folder:read',
  'folder:update',
  'folder:delete',
  'folder:share',
  'workflow:create',
  'folder:create',
  'template:create',
  'execution:read',
  'execution:approve',
  'execution:rerun',
  'execution:cancel',
  'credential:read',
  'credential:manage',
  'template:read',
  'template:manage',
]);

/** The workspace a workflow or folder belongs to (set from the session at create, never from the body). */
export const resourceAttributes = z.object({
  workspaceId: z.string(),
  createdByUserId: z.string().optional(),
  /** Visible to everyone in the workspace as a viewer. Read off the row; set only by the share routes. */
  isPublic: z.boolean().optional(),
  /** On a workflow's own record only: its id (how a credential lookup knows which workflow asks). */
  workflowId: z.string().optional(),
});

// The two below are typed by name, not by their schema: `workflowRecord` is in most answers here, and
// written out each time they take the API's type past what the compiler will write out (TS7056).

/** A workflow's published version and its draft (the package's `WorkflowRecord['versions']`). */
export interface WorkflowVersions {
  published: number | null;
  draft: {
    version: number;
    config: string;
    submittedAt: number | null;
    needsApproval: boolean;
    rejected?: { reason?: string | undefined } | undefined;
  } | null;
}
const workflowVersions: z.ZodType<WorkflowVersions> = z.object({
  published: z.number().nullable(),
  draft: z
    .object({
      version: z.number(),
      config: z.string(),
      /** Epoch milliseconds; null when it is not waiting for a reviewer. */
      submittedAt: z.number().nullable(),
      /** The caller cannot publish it: it is submitted for approval instead. */
      needsApproval: z.boolean(),
      /** Its last decision, when that was a rejection. */
      rejected: z.object({ reason: z.string().optional() }).optional(),
    })
    .nullable(),
});

/** One step of a version's way to being live (the package's `WorkflowVersionEvent`). */
export interface WorkflowVersionEvent {
  kind: 'submitted' | 'withdrawn' | 'approved' | 'rejected' | 'published';
  at: number;
  actor: { userId: string } | null;
  reason?: string | undefined;
}
const workflowVersionEvents: z.ZodType<WorkflowVersionEvent[]> = z.array(
  z.object({
    kind: z.enum(['submitted', 'withdrawn', 'approved', 'rejected', 'published']),
    at: z.number(),
    actor: z.object({ userId: z.string() }).nullable(),
    reason: z.string().optional(),
  }),
);

/** A workflow definition as stored (the package's `WorkflowRecord`). */
export const workflowRecord = z.object({
  id: z.string(),
  /** DRAFT, ACTIVE, INACTIVE, PENDING_APPROVAL, REJECTED, ... (the package's WorkflowStatus). */
  status: z.string(),
  /** The definition (a WorkflowConfig), as JSON text. Null in a summary listing (`view=summary`). */
  config: z.string().nullable(),
  /** How many top-level steps it has; set only by a summary listing. */
  stepCount: z.number().optional(),
  /** Host-defined metadata (its `name` among it), as JSON text. */
  metadata: z.string().nullable(),
  /** The trigger type. */
  eventType: z.string(),
  summary: z.string().nullable(),
  folderId: z.string(),
  createdAt: z.date(),
  updatedAt: z.date(),
  /** What the caller may do with it; set on reads (list rows and the single read). */
  permittedActions: z.array(workflowAction).optional(),
  attributes: resourceAttributes.optional(),
  /**
   * Set on the single read and on a save: the published version's number (`config` is that one; null
   * before the workflow is first turned on) and the draft holding the edits made since.
   */
  versions: workflowVersions.optional(),
});

/** `workflowRecord`, for the answers that are just that: by name, for the same reason (TS7056). */
export interface WorkflowRecordAnswer extends z.output<typeof workflowRecord> {}
const workflowAnswer: z.ZodType<WorkflowRecordAnswer> = workflowRecord;

/** One workflow, with what the caller may do with it. */
export const workflowWithActions = workflowRecord.extend({ permittedActions: z.array(workflowAction) });

/** One version of a workflow, without its definition (the package's `WorkflowVersionSummary`). */
const workflowVersionSummary = z.object({
  workflowId: z.string(),
  /** 1, 2, 3, ... */
  version: z.number(),
  /** What its author called it when publishing. */
  title: z.string().nullable(),
  /** Epoch milliseconds, unlike the dates here; null while it is still being edited. */
  publishedAt: z.number().nullable(),
  /** Epoch milliseconds; null unless it is waiting for a reviewer. */
  submittedAt: z.number().nullable(),
  /** Who submitted, decided on and published it, oldest first. */
  events: workflowVersionEvents,
  /** Raised by every write to it. */
  revision: z.number(),
});

/** A folder (the package's `FolderRecord`). */
export const folderRecord = z.object({
  id: z.string(),
  name: z.string(),
  /** Host-defined metadata, as JSON text. */
  metadata: z.string().nullable(),
  /** Null (or absent) at the top level. */
  parentId: z.string().nullable().optional(),
  attributes: resourceAttributes.optional(),
  /** What the caller may do with it, including what it may create inside it. */
  permittedActions: z.array(workflowAction).optional(),
});

/** One folder, with what the caller may do with it and in it. */
export const folderWithActions = folderRecord.extend({ permittedActions: z.array(workflowAction) });

/** A workflow awaiting review (the package's `PendingWorkflowSummary`). */
export const pendingWorkflow = z.object({
  workflowId: z.string(),
  /** Absent when it was never named. */
  name: z.string().optional(),
  folderId: z.string(),
  triggerType: z.string(),
  /** The component types that require the review. */
  gatedBy: z.array(z.string()),
  /** Set when a live workflow's draft version is what waits. */
  version: z.number().optional(),
  /** When it entered review. */
  submittedAt: z.date(),
  /** Approve is offered only with `workflow:approve`. */
  permittedActions: z.array(workflowAction).optional(),
});

/** A workflow's latest run (the package's `LastRun`). */
export const lastRun = z.object({ status: z.string(), createdAt: z.date() });

/** The package's `ValidationIssueCode`. */
export const validationIssueCode = z.enum([
  'shape',
  'unknownReference',
  'forwardReference',
  'typeMismatch',
  'duplicateStepId',
  'missingCredential',
  'invalidFilter',
  'invalidJump',
  'misconfigured',
  'invalidExpression',
]);

/** One problem in a definition (the package's `ValidationIssue`). */
export const validationIssue = z.object({
  path: z.string(),
  code: validationIssueCode,
  message: z.string(),
  location: z
    .object({
      scope: z.enum(['trigger', 'step']),
      stepId: z.string().optional(),
      field: z.string().optional(),
    })
    .optional(),
});

/** A definition's validation (the package's `ValidationResult`). */
export const validationResult = z.object({ valid: z.boolean(), issues: z.array(validationIssue) });

/** What activating did (the package's `ActivationOutcome`): ACTIVE, or PENDING_APPROVAL and the components that require the review. */
export const activationOutcome = z.object({ status: z.string(), gatedBy: z.array(z.string()) });

/**
 * A workflow definition (the package's `WorkflowConfig`): its trigger and its steps. Typed to its
 * envelope only: each trigger's and step's `config` is that type's own schema (the connector
 * registry's, known at runtime), and the rest (settings, groups, variables, control-flow branches)
 * is the package's ConfigValidator's to judge, which answers with issues (validate) or keeps an
 * unfinished draft (save) rather than refusing. Every field is passed on as sent.
 */
export const workflowConfig = z.looseObject({
  trigger: z.looseObject({ type: z.string() }),
  steps: z.array(z.looseObject({ id: z.string(), type: z.string() })),
});

/** Host-defined metadata merged into a workflow's or folder's (description, tags; the name is its own field). */
const metadata = workflowDefined;

const page = { limit: z.string().optional(), cursor: z.string().optional() };
/** `draft=1` on a call that starts a run: the workflow's draft version, not the published one. */
export const draftRun = { draft: z.string().optional() };
const workflowParams = z.object({ id: z.string() });
const folderParams = z.object({ id: z.string() });
const versionParams = z.object({ id: z.string(), version: z.string() });
const triggerDraftParams = z.object({ id: z.string(), draftId: z.string() });

/** A manual run's form saved half-filled (the package's `TriggerDraftRecord`); only its owner sees it. */
const triggerDraftRecord = z.object({
  id: z.string(),
  workflowId: z.string(),
  /** Absent: unnamed. */
  name: z.string().optional(),
  /** The form's values as it held them. */
  data: workflowDefined,
  createdAt: z.date(),
  modifiedAt: z.date(),
});

/**
 * A save: both always stated, as a save replaces both (a null `name` clears it; a blank one is 400).
 * `data`, the form's values, is shaped by the workflow: the browser seals it whole, and the
 * backend has it split before the package stores it (workflowsV2/encryption/workflowForm.ts).
 */
const triggerDraftBody = z.object({ name: z.string().nullable(), data: unreadableJson(workflowDefined) });

/** One thing a template asks for (the package's `TemplateVariable`). */
const templateVariable = z.object({
  /** Where the answer goes: `steps.0.config.<key>`, `trigger.config.<key>` or `vars.<key>`. */
  path: z.string(),
  rule: z.enum(['required', 'default', 'optional']),
  key: z.string(),
  /** The type of the step, trigger or workflow variable it belongs to. */
  type: z.string(),
  /** The author's value, for others to start from. */
  suggested: z.unknown().optional(),
  /** The JSON Schema of the field it stands for. */
  schema: z.record(z.string(), z.unknown()),
});

/** A workflow others can make their own from (the package's `TemplateView`). */
const workflowTemplate = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  variables: z.array(templateVariable),
  layout: z.string(),
  permittedActions: z.array(workflowAction).optional(),
});

const templateParams = z.object({ id: z.string() });

/** `/workflows-v2`: workflow definitions and folders. Key order is the mount order. */
export const workflows = route('', {
  /** The workflows the caller may see, a page at a time (`limit`, `cursor`), optionally in one folder. */
  list: {
    method: 'GET',
    path: '/workflows',
    /** `view=summary`: each without its definition (`config` null), with its `stepCount`. */
    query: z.object({ ...page, folderId: z.string().optional(), view: z.literal('summary').optional() }),
    response: z.object({ workflows: z.array(workflowRecord), nextCursor: z.string().optional() }),
  },
  /** The workflows awaiting review the caller may see, a page at a time. */
  pending: {
    method: 'GET',
    path: '/workflows/pending',
    query: z.object(page),
    response: z.object({ items: z.array(pendingWorkflow), nextCursor: z.string().optional() }),
  },
  /** Each workflow's latest run, by workflow id: in one folder, or of `workflowIds` (comma-separated or repeated). */
  lastRuns: {
    method: 'GET',
    path: '/workflows/last-runs',
    query: z.object({
      folderId: z.string().optional(),
      workflowIds: z.union([z.string(), z.array(z.string())]).optional(),
    }),
    response: z.object({ lastRuns: z.record(z.string(), lastRun) }),
  },
  /** How many workflows the caller may see: in all, and per folder (with how many are active). */
  counts: {
    method: 'GET',
    path: '/workflows/counts',
    response: z.object({
      total: z.number(),
      byFolder: z.record(z.string(), z.object({ total: z.number(), active: z.number() })),
    }),
  },
  /**
   * Validate a definition (the body); with `workflowId`, also against the components it uses as
   * that workflow (credentials, channels). 200 with the issues, valid or not; 400 without a trigger
   * and steps.
   */
  validate: {
    method: 'POST',
    path: '/workflows/validate',
    query: z.object({ workflowId: z.string().optional() }),
    body: workflowConfig,
    response: validationResult,
  },
  /** One workflow, with what the caller may do with it. 404 when it cannot see it. */
  get: {
    method: 'GET',
    path: '/workflows/:id',
    params: workflowParams,
    response: workflowWithActions,
  },
  /**
   * Create a workflow in a folder (the caller needs `workflow:create` there). 201 with it: live,
   * or awaiting review when its components require one. 400 (a missing name, definition or
   * folder; a definition the package refuses).
   */
  create: {
    method: 'POST',
    path: '/workflows',
    body: z.object({
      name: z.string(),
      config: workflowConfig,
      folderId: z.string(),
      metadata: metadata.nullish(),
      summary: z.string().nullish(),
    }),
    response: workflowAnswer,
  },
  /**
   * Change a workflow: its name, definition, metadata (merged), summary (null clears it), or folder
   * (a move). Null or absent leaves a field as it is (but `summary`). A definition goes into the
   * draft version once the workflow has been turned on; `publish` makes it live. 404, 400.
   */
  update: {
    method: 'PUT',
    path: '/workflows/:id',
    params: workflowParams,
    body: z.object({
      name: z.string().nullish(),
      config: workflowConfig.nullish(),
      metadata: metadata.nullish(),
      summary: z.string().nullish(),
      folderId: z.string().nullish(),
    }),
    response: workflowAnswer,
  },
  /** Turn a workflow on: live, or sent for review when its components require one. 400 when it cannot be. */
  activate: {
    method: 'POST',
    path: '/workflows/:id/activate',
    params: workflowParams,
    response: activationOutcome,
  },
  /** Turn a workflow off. */
  deactivate: {
    method: 'POST',
    path: '/workflows/:id/deactivate',
    params: workflowParams,
    response: z.object({ deactivated: z.literal(true) }),
  },
  /**
   * Approve a workflow awaiting review, or a live one's submitted draft version: it goes live (the
   * caller needs `workflow:approve`).
   * `configFingerprint` names the definition the reviewer saw; 400 when it changed since.
   */
  approve: {
    method: 'POST',
    path: '/workflows/:id/approve',
    params: workflowParams,
    body: z.object({ configFingerprint: z.string().nullish() }),
    response: z.object({ approved: z.literal(true) }),
  },
  /**
   * Decline a workflow awaiting review (REJECTED until it is edited), or a live one's submitted draft
   * version, which goes back to its author with the `reason` while the published one keeps running.
   */
  reject: {
    method: 'POST',
    path: '/workflows/:id/reject',
    params: workflowParams,
    body: z.object({ reason: z.string().max(2000).nullish() }),
    response: z.object({ rejected: z.literal(true) }),
  },
  /**
   * Run a workflow by hand with the payload (`input`; none is `{}`): its published version, or with
   * `draft=1` its draft, for someone who may edit it. 201 `{ executionId }`; 404,
   * 409 (a run name someone typed is taken), 400.
   */
  trigger: {
    method: 'POST',
    path: '/workflows/:id/trigger',
    params: workflowParams,
    query: z.object(draftRun),
    /**
     * The run's input: its shape is the workflow's trigger form, known only at runtime, so the
     * browser seals it whole as `input`, and the backend has it split before the package runs it
     * (workflowsV2/encryption/workflowForm.ts).
     */
    body: z.object({ input: unreadableJson(workflowDefined) }),
    sourceToDerived: { input: {} },
    response: z.object({ executionId: z.string() }),
  },
  /** Delete a workflow: its trigger stops and it is archived, out of every list (its runs are kept). 404. */
  delete: {
    method: 'DELETE',
    path: '/workflows/:id',
    params: workflowParams,
    response: z.object({ deleted: z.literal(true) }),
  },
  /**
   * Send a live workflow's draft version to a reviewer; the published one keeps running. 404; 400
   * when there is no draft, it already waits, needs no approval, or could not go live.
   */
  submit: {
    method: 'POST',
    path: '/workflows/:id/submit',
    params: workflowParams,
    body: z.object({ title: z.string().max(200).nullish() }),
    response: workflowAnswer,
  },
  /**
   * Make the draft version the live one, under an optional title. 404; 400 when there is no draft,
   * it could not go live, or it needs an approval the caller cannot give (`submit` it instead).
   */
  publish: {
    method: 'POST',
    path: '/workflows/:id/publish',
    params: workflowParams,
    body: z.object({ title: z.string().max(200).nullish() }),
    response: workflowAnswer,
  },
  /** A workflow's published versions, newest first, a page at a time, without their definitions. 404. */
  listVersions: {
    method: 'GET',
    path: '/workflows/:id/versions',
    params: workflowParams,
    query: z.object(page),
    response: z.object({ versions: z.array(workflowVersionSummary), nextCursor: z.string().optional() }),
  },
  /** One version, with its definition (`config`, JSON text). 404; 400 when `version` is not a positive whole number. */
  getVersion: {
    method: 'GET',
    path: '/workflows/:id/versions/:version',
    params: versionParams,
    response: workflowVersionSummary.extend({ config: z.string() }),
  },
  /** Every draft the caller owns, across workflows they may still run, newest first (Home's Drafts list). */
  listMyTriggerDrafts: {
    method: 'GET',
    path: '/trigger-drafts',
    response: z.object({ drafts: z.array(triggerDraftRecord.extend({ workflowName: z.string() })) }),
  },
  /** The caller's drafts for one workflow, newest first. 404 when they may not run it. */
  listTriggerDrafts: {
    method: 'GET',
    path: '/workflows/:id/trigger-drafts',
    params: workflowParams,
    response: z.object({ drafts: z.array(triggerDraftRecord) }),
  },
  /** Save the run form as a new draft. 201 `{ draftId }`; 404, 400. */
  createTriggerDraft: {
    method: 'POST',
    path: '/workflows/:id/trigger-drafts',
    params: workflowParams,
    body: triggerDraftBody,
    sourceToDerived: { data: {} },
    response: z.object({ draftId: z.string() }),
  },
  /** Overwrite one of the caller's drafts (name and values). 404, 400. */
  updateTriggerDraft: {
    method: 'PUT',
    path: '/workflows/:id/trigger-drafts/:draftId',
    params: triggerDraftParams,
    body: triggerDraftBody,
    sourceToDerived: { data: {} },
    response: z.object({ saved: z.literal(true) }),
  },
  /** Throw one of the caller's drafts away (its uploaded files stay). 404. */
  deleteTriggerDraft: {
    method: 'DELETE',
    path: '/workflows/:id/trigger-drafts/:draftId',
    params: triggerDraftParams,
    response: z.object({ deleted: z.literal(true) }),
  },
  /**
   * Run one of the caller's drafts: it is used up by the run. 201 `{ executionId }`; 404, 409 (its
   * run name is taken), 400 — on a failure the draft stays, to be corrected and run again.
   */
  runTriggerDraft: {
    method: 'POST',
    path: '/workflows/:id/trigger-drafts/:draftId/run',
    params: triggerDraftParams,
    query: z.object(draftRun),
    response: z.object({ executionId: z.string() }),
  },
  /** The folders the caller may see, a page at a time. */
  listFolders: {
    method: 'GET',
    path: '/folders',
    query: z.object(page),
    response: z.object({ folders: z.array(folderRecord), nextCursor: z.string().optional() }),
  },
  /** One folder, with what the caller may do with it and in it. 404 when it cannot see it. */
  getFolder: {
    method: 'GET',
    path: '/folders/:id',
    params: folderParams,
    response: folderWithActions,
  },
  /** What the caller may do at the top level (create a folder, manage credentials). */
  capabilities: {
    method: 'GET',
    path: '/capabilities',
    response: z.object({ permittedActions: z.array(workflowAction) }),
  },
  /** Create a folder, at the top level or in `parentId` (the caller needs `folder:create` there). 201 with it; 400. */
  createFolder: {
    method: 'POST',
    path: '/folders',
    body: z.object({
      name: z.string(),
      parentId: z.string().nullish(),
      metadata: metadata.nullish(),
    }),
    response: folderRecord,
  },
  /** Rename a folder, or move it (`parentId`; null is the top level). 400. */
  updateFolder: {
    method: 'PUT',
    path: '/folders/:id',
    params: folderParams,
    body: z.object({ name: z.string().nullish(), parentId: z.string().nullish() }),
    response: z.object({ updated: z.literal(true) }),
  },
  /** Delete a folder. 409 while it still holds workflows; 400. */
  deleteFolder: {
    method: 'DELETE',
    path: '/folders/:id',
    params: folderParams,
    response: z.object({ deleted: z.literal(true) }),
  },
  /** Move folders and workflows in one go (drag and drop): how many moved. 400 when there is nothing to move or a move is refused. */
  moveBatch: {
    method: 'POST',
    path: '/move-batch',
    body: z.object({
      folders: z.array(z.object({ id: z.string(), parentId: z.string().nullable() })).nullish(),
      workflows: z.array(z.object({ id: z.string(), folderId: z.string() })).nullish(),
    }),
    response: z.object({ moved: z.number() }),
  },
  /** The workspace's workflow templates, newest first. */
  listTemplates: {
    method: 'GET',
    path: '/templates',
    response: z.object({ templates: z.array(workflowTemplate) }),
  },
  /** Make a template of a workflow from the fields in `variables`, or replace one (`templateId`; its author or an approver). The caller must be able to edit the workflow, else 403. 201 with it; 400, 404. */
  saveTemplate: {
    method: 'POST',
    path: '/templates',
    body: z.object({
      workflowId: z.string(),
      templateId: z.string().optional(),
      name: z.string(),
      description: z.string().nullish(),
      variables: z.array(templateVariable.pick({ path: true, rule: true })),
      layout: z.string(),
    }),
    response: z.object({ template: workflowTemplate }),
  },
  /** Delete a template (its author or an approver, else 403). Workflows made from it stay. 404. */
  deleteTemplate: {
    method: 'DELETE',
    path: '/templates/:id',
    params: templateParams,
    response: z.object({ deleted: z.literal(true) }),
  },
  /**
   * Make a workflow from a template, in a folder the caller may create in (else 403). 201: live, awaiting
   * review, or a draft, with the paths still to fill in (`missing`) or what is wrong (`problems`). 400 for an
   * answer that does not fit its field or was not asked for, with nothing made. 404.
   */
  useTemplate: {
    method: 'POST',
    path: '/templates/:id/use',
    params: templateParams,
    body: z.object({ name: z.string(), folderId: z.string(), answers: workflowDefined.optional() }),
    response: z.object({
      workflowId: z.string(),
      status: z.string(),
      missing: z.array(z.string()),
      problems: z.array(z.string()),
    }),
  },
});
