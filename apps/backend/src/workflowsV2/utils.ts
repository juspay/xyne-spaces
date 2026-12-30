import type {
  AuditEntry,
  CredentialAuthType,
  CredentialStatus,
  CredentialSummary,
  ExecutionOrigin,
  ExecutionRecord,
  FolderRecord,
  StepRecord,
  TemplateRecord,
  EditableVersion,
  TemplateVariable,
  TriggerDraftRecord,
  WorkflowRecord,
  WorkflowVersionRecord,
  WorkflowVersionSummary,
} from '@xyne/workflow-sdk';
import { GateCategory, parseAuditKindData, VersionStatus } from '@xyne/workflow-sdk';
import type {
  Prisma,
  Workflow,
  WorkflowAuditEntry,
  WorkflowFolder,
  WorkflowTemplate,
  WorkflowTriggerDraft,
  WorkflowVersion,
} from '@prisma/client';
import { DEFAULT_FOLDER_ID } from './constants';
import type { XyneResourceAttrs } from './types';

// ─── Cursor codec ────────────────────────────────────────────────────────────

/**
 * Executions are listed newest-first and paged by `createdAt`, so the cursor is just
 * that timestamp. Base64 so it is opaque to clients and cannot be hand-edited into a
 * different query shape.
 */
export const encodeCursor = (at: Date): string =>
  Buffer.from(String(at.getTime())).toString('base64');

export const decodeCursor = (cursor: string): Date =>
  new Date(Number(Buffer.from(cursor, 'base64').toString()));

/**
 * A positional cursor over the columns an ORDER BY names, in the same order.
 *
 * Deliberately NOT "the row with this id": rows leave these lists by design — an
 * approval gets approved, a run resumes — and a cursor that looks its row up by
 * id returns an empty page the moment someone resolves the row it names,
 * stranding everything behind it. A tuple comparison has no such row to lose,
 * and stays an indexed seek at any depth.
 *
 * Base64 so it is opaque to clients and cannot be hand-edited into another query.
 */
export const encodeSeek = (parts: readonly string[]): string =>
  Buffer.from(JSON.stringify(parts)).toString('base64');

export const decodeSeek = (cursor: string): string[] | null => {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64').toString());
    return Array.isArray(parsed) && parsed.every((part) => typeof part === 'string')
      ? (parsed as string[])
      : null;
  } catch {
    // A cursor we cannot read is a cursor we ignore: serving page one beats 500.
    return null;
  }
};

export const readTagsFromMetadata = (metadata: string | null): string[] | null => {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as { tags?: unknown };
    if (!Array.isArray(parsed.tags)) return null;
    const tags = parsed.tags.filter((t): t is string => typeof t === 'string');
    return tags.length > 0 ? tags : null;
  } catch {
    return null;
  }
};

/** `parallel_x:swot#0/approve` -> `approve`. The label; the path is what resumes. */
export const leafStepId = (nodePath: string): string => {
  const leaf = nodePath.slice(nodePath.lastIndexOf('/') + 1);
  return leaf.length > 0 ? leaf : nodePath;
};

/** `null` for an absent or unparseable config, so a config is parsed once and searched many times. */
export const parseConfigOrNull = (config: string | null): unknown => {
  if (!config) return null;
  try {
    return JSON.parse(config);
  } catch {
    return null;
  }
};

/** The step with id `stepId`, at any depth of the workflow's parsed config; null when there is none. */
export const findStepNode = (parsedConfig: unknown, stepId: string): Record<string, unknown> | null => {
  let found: Record<string, unknown> | null = null;
  const walk = (node: unknown): void => {
    if (found !== null || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record['id'] === stepId && typeof record['type'] === 'string') {
      found = record;
      return;
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(parsedConfig);
  return found;
};

/**
 * The author's own title for a step, from the workflow's parsed config.
 *
 * The leaf id is what the engine addresses; the title is what a reviewer
 * recognises. Searched rather than indexed because a step may sit at any depth
 * inside parallels and loops. An unparseable config costs the label, never the row.
 */
export const findStepTitle = (parsedConfig: unknown, stepId: string): string | null => {
  let found: string | null = null;
  const walk = (node: unknown): void => {
    if (found !== null || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record['id'] === stepId && typeof record['title'] === 'string' && record['title']) {
      found = record['title'];
      return;
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(parsedConfig);
  return found;
};

// ─── Row → SDK record mappers ────────────────────────────────────────────────

export const readNameFromMetadata = (metadata: string | null): string | null => {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata) as { name?: unknown };
    return typeof parsed.name === 'string' ? parsed.name : null;
  } catch {
    return null;
  }
};

/** Whether a version can still change: it is not live and never was. */
export const isEditable = (status: string): boolean => status !== VersionStatus.ACTIVE && status !== VersionStatus.ARCHIVED;

/**
 * What a workflow is read with: its live version. The number and the definition come from that one
 * row, never from a pointer on the workflow: read apart, a publish in between would mismatch them.
 */
export const WITH_LIVE_VERSION = {
  versions: { where: { status: VersionStatus.ACTIVE }, take: 1 },
} as const satisfies Prisma.WorkflowInclude;

type WithVersions = { versions: readonly Pick<WorkflowVersion, 'version' | 'status' | 'config'>[] };
const liveOf = (row: WithVersions) => row.versions.find(({ status }) => status === VersionStatus.ACTIVE);

export const toWorkflowRecord = (row: Workflow & WithVersions): WorkflowRecord => ({
  id: row.id,
  status: row.status,
  config: liveOf(row)?.config ?? null,
  liveVersion: liveOf(row)?.version ?? null,
  metadata: row.metadata,
  eventType: row.eventType,
  summary: row.summary,
  folderId: row.folderId ?? DEFAULT_FOLDER_ID,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  attributes: {
    workspaceId: row.workspaceId,
    isPublic: row.isPublic,
    workflowId: row.id,
  } satisfies XyneResourceAttrs,
});

export const toVersionSummary = (
  row: Omit<WorkflowVersion, 'workspaceId' | 'config' | 'updatedAt'>
): WorkflowVersionSummary => ({
  workflowId: row.workflowId,
  version: row.version,
  status: row.status as VersionStatus,
  title: row.title,
  publishedAt: row.publishedAt,
  submittedBy: row.submittedBy,
  rejectReason: row.rejectReason,
});

export const toVersionRecord = (row: Omit<WorkflowVersion, 'workspaceId' | 'updatedAt'>): WorkflowVersionRecord => ({
  ...toVersionSummary(row),
  config: row.config,
});

export const toEditableVersion = (row: WorkflowVersion): EditableVersion => ({
  version: row.version,
  status: row.status as VersionStatus,
  config: row.config,
  title: row.title,
  submittedBy: row.submittedBy,
  rejectReason: row.rejectReason,
});

export const toFolderRecord = (row: WorkflowFolder): FolderRecord => ({
  id: row.id,
  name: row.name,
  metadata: row.metadata,
  parentId: row.parentId,
  attributes: { workspaceId: row.workspaceId, isPublic: row.isPublic } satisfies XyneResourceAttrs,
});

export const toTemplateRecord = (row: Omit<WorkflowTemplate, 'config' | 'createdAt' | 'updatedAt'>): TemplateRecord => ({
  id: row.id,
  name: row.name,
  description: row.description,
  variables: JSON.parse(row.variables) as TemplateVariable[],
  layout: row.layout,
  attributes: { workspaceId: row.workspaceId, createdByUserId: row.createdBy } satisfies XyneResourceAttrs,
});

/** A stored entry, its kind and data checked against the SDK's schema as they are read back. */
export const toAuditEntry = (row: WorkflowAuditEntry): AuditEntry =>
  ({
    id: row.id,
    executionId: row.executionId,
    workflowId: row.workflowId,
    at: row.at,
    actor: row.actor === null ? null : (JSON.parse(row.actor) as { userId: string }),
    ...parseAuditKindData(row.id, { kind: row.kind, data: JSON.parse(row.data) as unknown }),
  }) as AuditEntry;

/** `name` absent means unnamed, as the SDK's record has it. */
export const toTriggerDraftRecord = (row: WorkflowTriggerDraft): TriggerDraftRecord => ({
  id: row.id,
  workflowId: row.workflowId,
  ...(row.name !== null ? { name: row.name } : {}),
  data: JSON.parse(row.data) as Record<string, unknown>,
  createdAt: row.createdAt,
  modifiedAt: row.modifiedAt,
});

export const toExecutionRecord = (
  row: {
    id: string;
    workflowId: string;
    status: string;
    createdAt: Date;
    updatedAt: Date;
    parentWorkflowExecutionId: string | null;
    tag: string;
  },
  workflowMetadata: string | null,
  /** What the run's state row adds: its workflow version, and the scheduling of a run that waited. */
  state?: StateColumns | null
): ExecutionRecord => ({
  id: row.id,
  workflowId: row.workflowId,
  status: row.status,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  ...(row.tag === 'rerun' && row.parentWorkflowExecutionId
    ? { sourceExecutionId: row.parentWorkflowExecutionId }
    : {}),
  ...schedulingFacts(state),
  workflowVersion: state?.workflowVersion ?? null,
  workflowName: readNameFromMetadata(workflowMetadata) ?? row.workflowId,
});

interface StateColumns extends SchedulingColumns {
  workflowVersion: number | null;
}

interface SchedulingColumns {
  fireAt: Date | null;
  origin: string | null;
  endReason: string | null;
}

const schedulingFacts = (
  scheduling: SchedulingColumns | null | undefined
): Partial<Pick<ExecutionRecord, 'fireAt' | 'origin' | 'endReason'>> => {
  if (!scheduling) return {};
  const origin = parseOrigin(scheduling.origin);
  return {
    ...(scheduling.fireAt ? { fireAt: scheduling.fireAt } : {}),
    ...(origin ? { origin } : {}),
    ...(scheduling.endReason ? { endReason: scheduling.endReason } : {}),
  };
};

const parseOrigin = (raw: string | null): ExecutionOrigin | null => {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isExecutionOrigin(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const isExecutionOrigin = (value: unknown): value is ExecutionOrigin => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const event = (value as { event?: unknown }).event;
  if (typeof event !== 'object' || event === null) return false;
  const { type, payload } = event as { type?: unknown; payload?: unknown };
  return typeof type === 'string' && typeof payload === 'object' && payload !== null;
};

/** `stepName` is nullable on the shared table but always set on rows the adapter writes. */
export const toStepRecord = (row: {
  stepName: string | null;
  status: string | null;
  stepExecutorType: string;
  data: string | null;
  stepSubType?: string | null;
}): StepRecord => ({
  stepName: row.stepName ?? '',
  status: row.status ?? '',
  executorType: row.stepExecutorType,
  data: row.data,
  ...(isGateCategory(row.stepSubType) ? { category: row.stepSubType } : {}),
});

const GATE_CATEGORIES: ReadonlySet<string> = new Set(Object.values(GateCategory));

const isGateCategory = (value: string | null | undefined): value is GateCategory =>
  value !== null && value !== undefined && GATE_CATEGORIES.has(value);

/** A credential's summary, with the workflows allowed to use it (none when the list is empty). */
export const toCredentialSummary = (row: {
  name: string;
  credType: string;
  authType: string;
  status: string;
  workflowAccess: ReadonlyArray<{ workflowId: string }>;
  createdAt: Date;
  updatedAt: Date;
}): CredentialSummary => ({
  name: row.name,
  credType: row.credType,
  authType: row.authType as CredentialAuthType,
  status: row.status as CredentialStatus,
  createdAt: row.createdAt.getTime(),
  updatedAt: row.updatedAt.getTime(),
  allowedWorkflowIds: row.workflowAccess.map((access) => access.workflowId),
});

// ─── Guards ──────────────────────────────────────────────────────────────────

export const attrsOf = (attributes: unknown): XyneResourceAttrs | undefined =>
  attributes as XyneResourceAttrs | undefined;

export const requireWorkspaceId = (attributes: unknown, method: string): string => {
  const workspaceId = attrsOf(attributes)?.workspaceId;
  if (!workspaceId) {
    throw new Error(
      `workflows persistence: ${method} called without attributes.workspaceId — ` +
        'the route must inject it from the session before dispatching to the SDK'
    );
  }
  return workspaceId;
};

export const notBacked = (method: string, reason: string): never => {
  throw new Error(`workflows persistence: ${method} is not available — ${reason}`);
};

// ─── JSON values ─────────────────────────────────────────────────────────────

/**
 * `value` with every string value in it, at any depth and in order, replaced by `map`'s answer.
 * Object keys are not strings here: they are kept as they are and never given to `map`, so text an
 * outside service put in a key is not sealed by a caller that seals "every string".
 */
export const mapStrings = (value: unknown, map: (text: string) => string): unknown => {
  if (typeof value === 'string') return map(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, map));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, mapStrings(inner, map)])
    );
  }
  return value;
};

/** Every string value in `value`, at any depth, in the order `mapStrings` visits them; keys are left out. */
export const stringsOf = (value: unknown): string[] => {
  const out: string[] = [];
  mapStrings(value, (text) => {
    out.push(text);
    return text;
  });
  return out;
};
