/**
 * workflow.workflow_attachments and workflow.workflow_attachment_links: each stored workflow file,
 * who stored it, and what uses it — a workflow (a link with no execution) or one of its runs. The
 * rules built on them are attachmentAccess.ts (requests) and adapters/storage.ts (a run's own reads
 * and writes). Security review WFA-18.
 *
 * Only the database here, so the storage adapter can use it without reaching the runtime.
 */
import { db } from '@/database/client';

/** A file and what uses it. `workflowIds` includes the workflow of every run that uses it. */
export interface AttachmentRecord {
  handle: string;
  workspaceId: string;
  uploadedByUserId: string | null;
  workflowIds: string[];
  executionIds: string[];
}

/** A use of a file: a workflow, or one of its runs. */
export interface AttachmentUse {
  workflowId: string;
  executionId?: string | undefined;
}

export interface NewAttachmentRecord {
  handle: string;
  workspaceId: string;
  uploadedByUserId: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  /** What uses it from the start: a file a run's step writes belongs to that run. */
  uses?: AttachmentUse[];
}

/** How many of a file's uses are read for a decision; workflow-wide ones come first. */
const MAX_USES_READ = 200;

export const getAttachmentRecord = async (handle: string): Promise<AttachmentRecord | null> => {
  const file = await db.workflowAttachment.findUnique({
    where: { handle },
    select: { id: true, handle: true, workspaceId: true, uploadedByUserId: true },
  });
  if (!file) return null;
  const links = await db.workflowAttachmentLink.findMany({
    where: { attachmentId: file.id },
    select: { workflowId: true, executionId: true },
    orderBy: { executionId: { sort: 'asc', nulls: 'first' } },
    take: MAX_USES_READ,
  });
  return {
    handle: file.handle,
    workspaceId: file.workspaceId,
    uploadedByUserId: file.uploadedByUserId,
    workflowIds: [...new Set(links.map((link) => link.workflowId))],
    executionIds: links.flatMap((link) => (link.executionId ? [link.executionId] : [])),
  };
};

/** The recorded files among these handles. A handle with no row is left out. */
const filesFor = async (handles: readonly string[]) => {
  if (handles.length === 0) return [];
  return db.workflowAttachment.findMany({
    where: { handle: { in: [...handles] } },
    select: { id: true, handle: true, workspaceId: true },
  });
};

/**
 * Adds uses to recorded files, skipping a use a file already has: a link is its file, workflow
 * and run, so two equal ones are one use. (A database unique key cannot say this, because a
 * workflow-wide link has no run and Postgres counts two nulls as different.)
 */
const addUses = async (
  files: ReadonlyArray<{ id: string; workspaceId: string }>,
  uses: readonly AttachmentUse[],
): Promise<void> => {
  if (files.length === 0 || uses.length === 0) return;
  const existing = await db.workflowAttachmentLink.findMany({
    where: {
      attachmentId: { in: files.map((file) => file.id) },
      OR: uses.map((use) => ({ workflowId: use.workflowId, executionId: use.executionId ?? null })),
    },
    select: { attachmentId: true, workflowId: true, executionId: true },
  });
  const key = (attachmentId: string, workflowId: string, executionId: string | null) =>
    `${attachmentId}\u0000${workflowId}\u0000${executionId ?? ''}`;
  const have = new Set(existing.map((link) => key(link.attachmentId, link.workflowId, link.executionId)));
  const data = files.flatMap((file) =>
    uses.flatMap((use) => {
      const executionId = use.executionId ?? null;
      const k = key(file.id, use.workflowId, executionId);
      if (have.has(k)) return [];
      have.add(k);
      return [{ attachmentId: file.id, workflowId: use.workflowId, executionId, workspaceId: file.workspaceId }];
    }),
  );
  if (data.length > 0) await db.workflowAttachmentLink.createMany({ data });
};

/** Records files just stored, with what uses them from the start. A handle already recorded keeps its row. */
export const recordAttachments = async (rows: readonly NewAttachmentRecord[]): Promise<void> => {
  if (rows.length === 0) return;
  await db.workflowAttachment.createMany({
    data: rows.map(({ uses: _uses, ...file }) => file),
    skipDuplicates: true,
  });
  const withUses = rows.filter((row) => row.uses && row.uses.length > 0);
  if (withUses.length === 0) return;
  const files = await filesFor(withUses.map((row) => row.handle));
  for (const row of withUses) {
    await addUses(files.filter((file) => file.handle === row.handle), row.uses ?? []);
  }
};

/** Records that a workflow, or one of its runs, uses these files. Unrecorded handles are left alone. */
export const linkAttachments = async (handles: readonly string[], use: AttachmentUse): Promise<void> => {
  await addUses(await filesFor(handles), [use]);
};

/** A rerun reuses its source run's files: the new run is recorded against them too. */
export const copyRunLinks = async (fromExecutionId: string, toExecutionId: string): Promise<void> => {
  const links = await db.workflowAttachmentLink.findMany({
    where: { executionId: fromExecutionId },
    select: { attachmentId: true, workflowId: true, workspaceId: true },
  });
  const byWorkflow = new Map<string, Array<{ id: string; workspaceId: string }>>();
  for (const link of links) {
    const files = byWorkflow.get(link.workflowId) ?? [];
    files.push({ id: link.attachmentId, workspaceId: link.workspaceId });
    byWorkflow.set(link.workflowId, files);
  }
  for (const [workflowId, files] of byWorkflow) {
    await addUses(files, [{ workflowId, executionId: toExecutionId }]);
  }
};

/**
 * Whether a run may read a file: one used by its workflow or by itself. A handle that reached the
 * run some other way (a response, a model's output, a webhook payload naming another workflow's
 * file) is not. A file with no row was stored before these tables and keeps the workspace check
 * the adapter already makes.
 */
export const runMayRead = async (handle: string, run: { workflowId: string; executionId: string }): Promise<boolean> => {
  const file = await db.workflowAttachment.findUnique({ where: { handle }, select: { id: true } });
  if (!file) return true;
  const use = await db.workflowAttachmentLink.findFirst({
    where: { attachmentId: file.id, OR: [{ workflowId: run.workflowId }, { executionId: run.executionId }] },
    select: { id: true },
  });
  return use !== null;
};
