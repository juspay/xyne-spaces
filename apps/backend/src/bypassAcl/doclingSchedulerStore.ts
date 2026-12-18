/**
 * DB state-machine store for the async OCR scheduler.
 *
 * Ported from xyne-search `lib/doclingSchedulerStore.ts` (Drizzle) → Prisma.
 * The claim/lease/admission queries are written as raw SQL via `$queryRaw`/
 * `$executeRaw` because Prisma's query builder cannot express
 * `FOR UPDATE SKIP LOCKED`, `pg_try_advisory_xact_lock`, or the CTEs these rely
 * on. Get these wrong and multiple worker pods double-process the same row.
 * Simple status updates and bulk inserts use the typed Prisma client.
 *
 * Adaptation from xyne-search: collection_items updates key by `fileId` +
 * `isLatest` and set `ingestionStatus` (xyne-spaces lacks uploadStatus/etc.).
 */
import { randomUUID } from 'node:crypto';
import { resolveWorkspaceIdFromModel } from '@/database/tenant/workspace-utils';
import { db } from '@/database/client';
import { config } from '@/config/env';
import { currentWorkspaceId } from '@/database/tenant/context';
import { Prisma } from '@prisma/client';
import { IngestionStatus } from '@xyne/shared';
import { maybeNotifyCollectionIngestionComplete } from '@/services/collectionIngestionNotifier';
import { cleanupStage } from '@/services/ingestion/docling/scheduler/storage';
import {
  DOCLING_FILE_STATUS,
  DOCLING_PART_STATUS,
  type DoclingFile,
  type DoclingPart,
  type DoclingStagedParts,
  type QueueFileForSplitInput,
} from '@/services/ingestion/docling/types';
import { asSystem, rawQuery } from './base';
import type { TableName } from './base';
import type { DbTx } from '@/database/db';

/** Every table the raw claim/lease/admission SQL in this file reads or writes. */
const DOCLING_TABLES: TableName[] = ['DoclingAsyncFile', 'DoclingAsyncPart', 'CollectionItem'];

/**
 * A file that fails terminally is never written and never cleaned up by the
 * writer, so its staged parts and per-part OCR results — document-derived
 * content — would sit in the default bucket forever. Drop them on the terminal
 * transition instead, unless the operator asked to keep temp results for
 * debugging. Detached and best-effort: cleanupStage logs its own failures and
 * never throws, and a failed cleanup must not fail the transition.
 */
const cleanupStageAfterTerminalFailure = (fileId: string): void => {
  if (config.doclingScheduler.keepTempResults) return;
  void cleanupStage(fileId);
};

/** Mark the latest collection item for a file with an ingestion status. */
const setCollectionItemStatus = async (
  tx: DbTx,
  fileId: string,
  status: IngestionStatus,
): Promise<void> => {
  await tx.collectionItem.updateMany({
    where: { fileId, isLatest: true },
    data: { ingestionStatus: status },
  });
};

export const inferDoclingSourcePriority = (input: { collectionId: string }) => {
  // '' sentinel = chat/ticket attachment; a real collectionId = KB collection file.
  // KB files get the highest OCR priority (claimed ORDER BY base_priority DESC).
  const isKb = input.collectionId !== '';
  const basePriority = isKb
    ? config.kbIngestion.ocrPriority // KB collections: highest (default 200)
    : config.kbIngestion.attachmentOcrPriority; // attachments (default 100)
  return { basePriority };
};

/** Insert a file at pending_split. Returns null if it already exists (no-op). */
export const upsertDoclingAsyncFileForSplit = async (
  input: QueueFileForSplitInput,
): Promise<DoclingFile | null> => {
  const basePriority = input.basePriority ?? 0;
  const ws = currentWorkspaceId();
  if (!ws) {
    throw new Error('workspaceId required: no tenant context');
  }
  try {
    const row = await db.doclingAsyncFile.create({
      data: {
        fileId: input.fileId,
        workspaceId: ws,
        collectionId: input.collectionId,
        sourcePath: input.sourcePath,
        sourceStorageKey: input.sourceStorageKey ?? null,
        basePriority,
        priorityOverride: input.priorityOverride ?? null,
        totalPages: input.totalPages ?? 0,
        totalParts: input.totalParts ?? 0,
        pageChunkSize: input.pageChunkSize ?? 0,
        status: DOCLING_FILE_STATUS.PendingSplit,
        availableAt: new Date(),
      },
    });
    return row as unknown as DoclingFile;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return null; // already queued
    }
    throw err;
  }
};

/**
 * Claims the next file waiting to be split. The claim is raw (`FOR UPDATE SKIP LOCKED`, so two
 * workers never take the same file) and returns only the claimed count, 0 or 1; the claimed row is
 * then read back with a plain query by the lease token this call generated.
 */
export const claimNextDoclingFileToSplit = async (
  workerId: string,
  leaseMs: number,
): Promise<DoclingFile | null> => {
  const leaseToken = randomUUID();
  const claimed = await rawQuery(
    DOCLING_TABLES,
    'claim next file to split: FOR UPDATE SKIP LOCKED lease claim, oldest-priority-first; returns 0/1 only',
    () => db.$executeRaw`
    UPDATE non_zero.docling_async_files
    SET status = ${DOCLING_FILE_STATUS.Splitting},
        lease_owner = ${workerId},
        lease_token = ${leaseToken},
        lease_until = NOW() + (${leaseMs}::int * interval '1 millisecond'),
        updated_at = NOW(),
        error_message = NULL
    WHERE file_id = (
      SELECT file_id
      FROM non_zero.docling_async_files
      WHERE status = ${DOCLING_FILE_STATUS.PendingSplit}
        AND available_at <= NOW()
      ORDER BY COALESCE(priority_override, base_priority) DESC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )`,
  );
  if (claimed === 0) return null;
  return db.doclingAsyncFile.findFirst({ where: { leaseToken } });
};

export const markDoclingFileSplitComplete = async (
  file: DoclingFile,
  stagedParts: DoclingStagedParts,
  resultsDir: string,
): Promise<boolean> => {
  const done = await rawQuery(
    DOCLING_TABLES,
    'mark split complete: raw claim UPDATE inside the file/parts transition transaction',
    () => db.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`
      UPDATE non_zero.docling_async_files
      SET status = ${DOCLING_FILE_STATUS.QueuedForOcr},
          total_pages = ${stagedParts.totalPages},
          total_parts = ${stagedParts.partsTotal},
          page_chunk_size = ${stagedParts.pageChunkSize},
          stage_dir = ${stagedParts.stageDir},
          results_dir = ${resultsDir},
          ready_parts_count = 0,
          lease_owner = NULL,
          lease_token = NULL,
          lease_until = NULL,
          available_at = NOW(),
          updated_at = NOW()
      WHERE file_id = ${file.fileId}
        AND status = ${DOCLING_FILE_STATUS.Splitting}
        AND lease_owner = ${file.leaseOwner}
        AND lease_token = ${file.leaseToken}
        AND lease_until IS NOT NULL AND lease_until >= NOW()`;

      if (claimed === 0) {
        return 0;
      }

      const workspaceId = await resolveWorkspaceIdFromModel(tx, 'doclingAsyncFile', { fileId: file.fileId });

      const ambientWorkspaceId = currentWorkspaceId();
      if (ambientWorkspaceId && ambientWorkspaceId !== workspaceId) {
        throw new Error(`Docling file ${file.fileId} is not in the current workspace`);
      }

      // Awaited inside: a Prisma query starts when awaited.
      await asSystem(
        ['DoclingAsyncPart'],
        'replace the parts of a file just claimed in this workspace: parts from before the workspace column have no workspace to match',
        async () => await tx.doclingAsyncPart.deleteMany({ where: { fileId: file.fileId } }),
      );
      await tx.doclingAsyncPart.createMany({
        data: stagedParts.parts.map((part) => ({
          fileId: file.fileId,
          workspaceId,
          partIndex: part.partIndex,
          docId: part.partDocId,
          partPath: part.partPath,
          startPage: part.startPage,
          endPage: part.endPage,
          pageCount: Math.max(part.endPage - part.startPage, 0),
          partSizeBytes: part.partSizeBytes,
          status: DOCLING_PART_STATUS.Queued,
          availableAt: new Date(),
        })),
      });
      return 1;
    }),
  );
  return done === 1;
};

export const markDoclingFileSplitRetry = async (
  file: DoclingFile,
  errorMessage: string,
  availableAt: Date,
): Promise<boolean> => {
  const rows = await rawQuery(
    DOCLING_TABLES,
    'mark split retry: reset a split lease back to pending_split after a worker failure',
    () => db.$executeRaw`
    UPDATE non_zero.docling_async_files
    SET status = ${DOCLING_FILE_STATUS.PendingSplit},
        available_at = ${availableAt},
        split_attempt_count = split_attempt_count + 1,
        lease_owner = NULL,
        lease_token = NULL,
        lease_until = NULL,
        error_message = ${errorMessage},
        updated_at = NOW()
    WHERE file_id = ${file.fileId}
      AND status = ${DOCLING_FILE_STATUS.Splitting}
      AND lease_owner = ${file.leaseOwner}
      AND lease_token = ${file.leaseToken}
      AND lease_until IS NOT NULL AND lease_until >= NOW()`,
  );
  return rows > 0;
};

export const admitDoclingOcrFiles = async (input: {
  activeFileLimit: number;
  admittedPageBudget: number;
}): Promise<number> => {
  if (input.activeFileLimit <= 0 || input.admittedPageBudget <= 0) {
    return 0;
  }
  const rows = await rawQuery(
    DOCLING_TABLES,
    'admit OCR files: advisory-locked CTE that ranks queued files by priority/age and admits as many as fit the page budget',
    () => db.$executeRaw`
    WITH admit_lock AS (
      SELECT pg_try_advisory_xact_lock(hashtext('docling_ocr_file_admit')) AS locked
    ),
    active_state AS (
      SELECT
        COUNT(DISTINCT f.file_id)::int AS active_files,
        COALESCE(SUM(
          CASE
            WHEN p.status IN (${DOCLING_PART_STATUS.Queued}, ${DOCLING_PART_STATUS.Submitting}, ${DOCLING_PART_STATUS.Submitted})
            THEN COALESCE(p.page_count, GREATEST(p.end_page - p.start_page, 0))
            ELSE 0
          END
        ), 0)::int AS admitted_pages
      FROM non_zero.docling_async_files f
      LEFT JOIN non_zero.docling_async_parts p ON p.file_id = f.file_id
      WHERE f.status = ${DOCLING_FILE_STATUS.OcrActive}
    ),
    capacity AS (
      SELECT
        GREATEST(${input.activeFileLimit}::int - active_files, 0)::int AS slots,
        GREATEST(${input.admittedPageBudget}::int - admitted_pages, 0)::int AS pages,
        active_files,
        admitted_pages
      FROM active_state
    ),
    available_files AS (
      SELECT
        f.file_id,
        f.total_pages,
        COALESCE(f.priority_override, f.base_priority) AS file_priority,
        f.created_at
      FROM non_zero.docling_async_files f
      CROSS JOIN capacity c
      CROSS JOIN admit_lock l
      LEFT JOIN collection_items ci ON ci."fileId" = f.file_id AND ci."isLatest" = true
      WHERE f.status = ${DOCLING_FILE_STATUS.QueuedForOcr}
        AND f.available_at <= NOW()
        AND l.locked
        AND c.slots > 0
        AND (ci."fileId" IS NULL OR ci."deletedAt" IS NULL)
      ORDER BY COALESCE(f.priority_override, f.base_priority) DESC, f.created_at ASC
      FOR UPDATE OF f SKIP LOCKED
    ),
    ranked_files AS (
      SELECT
        file_id,
        total_pages,
        file_priority,
        created_at,
        ROW_NUMBER() OVER (ORDER BY file_priority DESC, created_at ASC, file_id ASC) AS queued_rank
      FROM available_files
    ),
    eligible_files AS (
      SELECT r.*
      FROM ranked_files r, capacity cap
      WHERE GREATEST(r.total_pages, 0) <= cap.pages
        OR (cap.active_files = 0 AND cap.admitted_pages = 0 AND r.queued_rank = 1)
    ),
    candidates AS (
      SELECT
        file_id,
        total_pages,
        queued_rank AS rn,
        SUM(GREATEST(total_pages, 0)) OVER (
          ORDER BY file_priority DESC, created_at ASC, file_id ASC
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS cumulative_pages
      FROM eligible_files
    ),
    selected AS (
      SELECT c.file_id
      FROM candidates c, capacity cap
      WHERE c.cumulative_pages <= cap.pages
        OR (cap.active_files = 0 AND cap.admitted_pages = 0 AND c.rn = 1)
      ORDER BY c.rn
      LIMIT (SELECT slots FROM capacity)
    )
    UPDATE non_zero.docling_async_files f
    SET status = ${DOCLING_FILE_STATUS.OcrActive},
        ocr_activated_at = COALESCE(f.ocr_activated_at, NOW()),
        updated_at = NOW()
    FROM selected
    WHERE f.file_id = selected.file_id`,
  );
  return rows;
};

export type DoclingOcrPageCounters = {
  pendingOcrPages: number;
  activeOcrPages: number;
  activeOcrChunks: number;
  admittedOcrPages: number;
  completedOcrPagesPerMinute: number;
};
export const markDoclingPartSubmitted = async (
  fileId: string,
  partIndex: number,
  jobId: string,
): Promise<void> => {
  await rawQuery(
    DOCLING_TABLES,
    'mark part submitted: transition a claimed part from submitting to submitted',
    () => db.$executeRaw`
    UPDATE non_zero.docling_async_parts
    SET status = ${DOCLING_PART_STATUS.Submitted},
        submitted_at = NOW(),
        lease_owner = NULL,
        lease_until = NULL,
        updated_at = NOW()
    WHERE file_id = ${fileId}
      AND part_index = ${partIndex}
      AND current_job_id = ${jobId}
      AND status = ${DOCLING_PART_STATUS.Submitting}`,
  );
};

export const markDoclingPartSubmitRetry = async (input: {
  fileId: string;
  partIndex: number;
  jobId: string;
  errorMessage: string;
  availableAt: Date;
}): Promise<void> => {
  await rawQuery(
    DOCLING_TABLES,
    'mark part submit retry: reset a submit lease back to queued after a worker failure, touch the parent file row so pollers notice',
    () => db.$executeRaw`
    WITH reset AS (
      UPDATE non_zero.docling_async_parts
      SET status = ${DOCLING_PART_STATUS.Queued},
          available_at = ${input.availableAt},
          lease_owner = NULL,
          lease_until = NULL,
          submit_permit_id = NULL,
          error_message = ${input.errorMessage},
          updated_at = NOW()
      WHERE file_id = ${input.fileId}
        AND part_index = ${input.partIndex}
        AND current_job_id = ${input.jobId}
        AND status IN (${DOCLING_PART_STATUS.Submitting}, ${DOCLING_PART_STATUS.Submitted})
      RETURNING file_id
    )
    UPDATE non_zero.docling_async_files f
    SET updated_at = NOW()
    FROM reset
    WHERE f.file_id = reset.file_id`,
  );
};

export const getDoclingPartByJobId = async (
  jobId: string,
): Promise<DoclingPart | null> =>
  db.doclingAsyncPart.findUnique({ where: { currentJobId: jobId } });

export const getDoclingFile = async (fileId: string): Promise<DoclingFile | null> =>
  db.doclingAsyncFile.findUnique({ where: { fileId } });

export const getDoclingPartsForFile = async (
  fileId: string,
): Promise<DoclingPart[]> =>
  db.doclingAsyncPart.findMany({ where: { fileId }, orderBy: { partIndex: 'asc' } });

export const markDoclingPartReady = async (input: {
  fileId: string;
  partIndex: number;
  jobId: string;
  resultPath: string;
}): Promise<void> => {
  await rawQuery(
    DOCLING_TABLES,
    'mark part ready: claim UPDATE plus the ready-count bump and file-completion check, inside one transaction',
    () => db.$transaction(async (tx) => {
      const ready = await tx.$executeRaw`
      UPDATE non_zero.docling_async_parts
      SET status = ${DOCLING_PART_STATUS.Ready},
          result_path = ${input.resultPath},
          ready_at = NOW(),
          lease_owner = NULL,
          lease_until = NULL,
          updated_at = NOW()
      WHERE file_id = ${input.fileId}
        AND part_index = ${input.partIndex}
        AND current_job_id = ${input.jobId}
        AND status IN (${DOCLING_PART_STATUS.Submitting}, ${DOCLING_PART_STATUS.Submitted})`;

      if (ready === 0) {
        return;
      }

      await tx.$executeRaw`
      UPDATE non_zero.docling_async_files
      SET ready_parts_count = ready_parts_count + 1,
          updated_at = NOW()
      WHERE file_id = ${input.fileId}`;

      await tx.$executeRaw`
      UPDATE non_zero.docling_async_files
      SET status = ${DOCLING_FILE_STATUS.ReadyToWrite},
          available_at = NOW(),
          updated_at = NOW()
      WHERE file_id = ${input.fileId}
        AND status = ${DOCLING_FILE_STATUS.OcrActive}
        AND ready_parts_count >= total_parts`;
    }),
  );
};

export const failDoclingFile = async (
  fileId: string,
  errorMessage: string,
): Promise<void> => {
  await rawQuery(
    DOCLING_TABLES,
    'fail file: raw status UPDATEs on the file and every part, inside the terminal-transition transaction',
    () => db.$transaction(async (tx) => {
      await tx.$executeRaw`
      UPDATE non_zero.docling_async_files
      SET status = ${DOCLING_FILE_STATUS.Failed},
          lease_owner = NULL, lease_token = NULL, lease_until = NULL,
          error_message = ${errorMessage}, updated_at = NOW()
      WHERE file_id = ${fileId}`;
      await tx.$executeRaw`
      UPDATE non_zero.docling_async_parts
      SET status = ${DOCLING_PART_STATUS.Failed},
          error_message = ${errorMessage},
          lease_owner = NULL, lease_until = NULL, updated_at = NOW()
      WHERE file_id = ${fileId}`;
      await setCollectionItemStatus(tx, fileId, IngestionStatus.FAILED);
    }),
  );
  // Terminal transition committed — check if the whole collection is now done.
  void maybeNotifyCollectionIngestionComplete(fileId).catch(() => {});
  cleanupStageAfterTerminalFailure(fileId);
};

export const failDoclingFileIfOwned = async (
  file: DoclingFile,
  expectedStatus: string,
  errorMessage: string,
): Promise<boolean> => {
  const owned = await rawQuery(
    DOCLING_TABLES,
    'fail file if owned: raw claim UPDATE plus part failure, inside the terminal-transition transaction',
    () => db.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`
      UPDATE non_zero.docling_async_files
      SET status = ${DOCLING_FILE_STATUS.Failed},
          lease_owner = NULL, lease_token = NULL, lease_until = NULL,
          error_message = ${errorMessage}, updated_at = NOW()
      WHERE file_id = ${file.fileId}
        AND status = ${expectedStatus}
        AND lease_owner = ${file.leaseOwner}
        AND lease_token = ${file.leaseToken}
        AND lease_until IS NOT NULL AND lease_until >= NOW()`;

      if (claimed === 0) {
        return 0;
      }

      await tx.$executeRaw`
      UPDATE non_zero.docling_async_parts
      SET status = ${DOCLING_PART_STATUS.Failed},
          error_message = ${errorMessage},
          lease_owner = NULL, lease_until = NULL, updated_at = NOW()
      WHERE file_id = ${file.fileId}`;
      await setCollectionItemStatus(tx, file.fileId, IngestionStatus.FAILED);
      return 1;
    }),
  );
  if (owned === 1) {
    void maybeNotifyCollectionIngestionComplete(file.fileId).catch(() => {});
    cleanupStageAfterTerminalFailure(file.fileId);
  }
  return owned === 1;
};

/**
 * Claims the next file ready to be written. Same pattern as claimNextDoclingFileToSplit: the raw
 * `FOR UPDATE SKIP LOCKED` claim returns only 0/1, and the row is read back by its lease token.
 */
export const claimNextDoclingFileToWrite = async (
  workerId: string,
  leaseMs: number,
): Promise<DoclingFile | null> => {
  const leaseToken = randomUUID();
  const claimed = await rawQuery(
    DOCLING_TABLES,
    'claim next file to write: FOR UPDATE SKIP LOCKED lease claim, oldest-priority-first; returns 0/1 only',
    () => db.$executeRaw`
    UPDATE non_zero.docling_async_files
    SET status = ${DOCLING_FILE_STATUS.Writing},
        lease_owner = ${workerId},
        lease_token = ${leaseToken},
        lease_until = NOW() + (${leaseMs}::int * interval '1 millisecond'),
        write_attempt_count = write_attempt_count + 1,
        updated_at = NOW()
    WHERE file_id = (
      SELECT file_id
      FROM non_zero.docling_async_files
      WHERE status = ${DOCLING_FILE_STATUS.ReadyToWrite}
        AND available_at <= NOW()
      ORDER BY COALESCE(priority_override, base_priority) DESC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )`,
  );
  if (claimed === 0) return null;
  return db.doclingAsyncFile.findFirst({ where: { leaseToken } });
};

export const markDoclingFileWriteRetry = async (
  file: DoclingFile,
  errorMessage: string,
  availableAt: Date,
): Promise<boolean> => {
  const rows = await rawQuery(
    DOCLING_TABLES,
    'mark write retry: reset a write lease back to ready_to_write after a worker failure',
    () => db.$executeRaw`
    UPDATE non_zero.docling_async_files
    SET status = ${DOCLING_FILE_STATUS.ReadyToWrite},
        available_at = ${availableAt},
        lease_owner = NULL, lease_token = NULL, lease_until = NULL,
        error_message = ${errorMessage}, updated_at = NOW()
    WHERE file_id = ${file.fileId}
      AND status = ${DOCLING_FILE_STATUS.Writing}
      AND lease_owner = ${file.leaseOwner}
      AND lease_token = ${file.leaseToken}
      AND lease_until IS NOT NULL AND lease_until >= NOW()`,
  );
  return rows > 0;
};

export const markDoclingFileCompleted = async (input: {
  fileId: string;
  statusMessage: string;
  leaseOwner?: string | null;
  leaseToken?: string | null;
}): Promise<boolean> => {
  const completed = await rawQuery(
    DOCLING_TABLES,
    'mark file completed: raw claim UPDATE plus part-written status, inside the terminal-transition transaction',
    () => db.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`
      UPDATE non_zero.docling_async_files
      SET status = ${DOCLING_FILE_STATUS.Completed},
          completed_at = NOW(),
          lease_owner = NULL, lease_token = NULL, lease_until = NULL,
          error_message = NULL, updated_at = NOW()
      WHERE file_id = ${input.fileId}
        AND status = ${DOCLING_FILE_STATUS.Writing}
        AND lease_owner = ${input.leaseOwner}
        AND lease_token = ${input.leaseToken}
        AND lease_until IS NOT NULL AND lease_until >= NOW()`;

      if (claimed === 0) {
        return 0;
      }

      await setCollectionItemStatus(tx, input.fileId, IngestionStatus.COMPLETED);
      await tx.$executeRaw`
      UPDATE non_zero.docling_async_parts
      SET status = ${DOCLING_PART_STATUS.Written}, written_at = NOW(), updated_at = NOW()
      WHERE file_id = ${input.fileId}`;
      return 1;
    }),
  );
  if (completed === 1) {
    void maybeNotifyCollectionIngestionComplete(input.fileId).catch(() => {});
  }
  return completed === 1;
};

/**
 * Mark a file COMPLETED after the synchronous fallback ladder ingested it
 * (the async OCR path was exhausted). Unlike markDoclingFileCompleted this does
 * NOT require a held write-lease — at fail time the file is already lease-free.
 * `statusMessage` is recorded in error_message for observability (e.g. which
 * engine recovered it).
 */
export const completeDoclingFileViaSyncFallback = async (
  fileId: string,
  statusMessage: string,
): Promise<void> => {
  await rawQuery(
    DOCLING_TABLES,
    'complete file via sync fallback: raw status UPDATEs on the file and every part, inside the terminal-transition transaction',
    () => db.$transaction(async (tx) => {
      await tx.$executeRaw`
      UPDATE non_zero.docling_async_files
      SET status = ${DOCLING_FILE_STATUS.Completed},
          completed_at = NOW(),
          lease_owner = NULL, lease_token = NULL, lease_until = NULL,
          error_message = ${statusMessage}, updated_at = NOW()
      WHERE file_id = ${fileId}`;
      await tx.$executeRaw`
      UPDATE non_zero.docling_async_parts
      SET status = ${DOCLING_PART_STATUS.Written}, written_at = NOW(), updated_at = NOW()
      WHERE file_id = ${fileId}`;
      await setCollectionItemStatus(tx, fileId, IngestionStatus.COMPLETED);
    }),
  );
  // Terminal transition committed — check if the whole collection is now done.
  void maybeNotifyCollectionIngestionComplete(fileId).catch(() => {});
};

export const requeueExpiredDoclingLeases = async (now = new Date()): Promise<void> => {
  await rawQuery(
    DOCLING_TABLES,
    'requeue expired leases: raw status UPDATEs on files and parts whose lease expired without a worker checking in',
    async () => {
      await db.$executeRaw`
    UPDATE non_zero.docling_async_files
    SET status = CASE
          WHEN status = ${DOCLING_FILE_STATUS.Splitting} THEN ${DOCLING_FILE_STATUS.PendingSplit}
          WHEN status = ${DOCLING_FILE_STATUS.Writing} THEN ${DOCLING_FILE_STATUS.ReadyToWrite}
          ELSE status
        END,
        lease_owner = NULL, lease_token = NULL, lease_until = NULL,
        available_at = ${now}, updated_at = NOW()
    WHERE status IN (${DOCLING_FILE_STATUS.Splitting}, ${DOCLING_FILE_STATUS.Writing})
      AND lease_until IS NOT NULL
      AND lease_until < NOW()`;

      await db.$executeRaw`
    WITH expired AS (
      UPDATE non_zero.docling_async_parts
      SET status = ${DOCLING_PART_STATUS.Queued},
          lease_owner = NULL, lease_until = NULL, submit_permit_id = NULL,
          available_at = ${now}, updated_at = NOW()
      WHERE status = ${DOCLING_PART_STATUS.Submitting}
        AND lease_until IS NOT NULL
        AND lease_until < NOW()
      RETURNING file_id
    )
    UPDATE non_zero.docling_async_files f
    SET updated_at = NOW()
    FROM (
      SELECT file_id FROM expired GROUP BY file_id
    ) expired_counts
    WHERE f.file_id = expired_counts.file_id`;
    },
  );
};

export const listExpiredSubmittingDoclingParts = async (
  limit: number,
): Promise<DoclingPart[]> =>
  db.doclingAsyncPart.findMany({
    where: {
      status: DOCLING_PART_STATUS.Submitting,
      leaseUntil: { not: null, lt: new Date() },
      submitPermitId: { not: null },
    },
    orderBy: { leaseUntil: 'asc' },
    take: Math.max(limit, 1),
  });

export const listTimedOutSubmittedDoclingParts = async (
  timeoutMs: number,
  limit: number,
): Promise<DoclingPart[]> =>
  db.doclingAsyncPart.findMany({
    where: {
      status: DOCLING_PART_STATUS.Submitted,
      submittedAt: { not: null, lt: new Date(Date.now() - timeoutMs) },
    },
    orderBy: { submittedAt: 'asc' },
    take: Math.max(limit, 1),
  });

export type ClaimDoclingPartsForSubmitBatchInput = {
  workerId: string;
  permitIds: string[];
  leaseMs: number;
  perFileInflightPages: number;
  admittedPageBudget: number;
  maxParts: number;
};

export const claimDoclingPartsForSubmitBatch = async (
  input: ClaimDoclingPartsForSubmitBatchInput,
): Promise<DoclingPart[]> => {
  const permitIds = input.permitIds
    .filter((id) => id.length > 0)
    .slice(0, Math.max(Math.min(input.maxParts, 100), 1));

  if (permitIds.length === 0 || input.perFileInflightPages <= 0 || input.admittedPageBudget <= 0) {
    return [];
  }

  const attemptToken = randomUUID();

  const claimed = await rawQuery(
    DOCLING_TABLES,
    'claim parts for submit batch: advisory-locked CTE ranking queued parts by file priority/age within per-file and global page budgets; returns the claimed count only',
    () => db.$executeRaw`
    WITH ocr_page_budget_lock AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(672945, 42001)
    ),
    active_pages_by_file AS MATERIALIZED (
      SELECT
        active.file_id,
        SUM(GREATEST(COALESCE(active.page_count, GREATEST(active.end_page - active.start_page, 0)), 1)) AS active_pages
      FROM non_zero.docling_async_parts active
      WHERE active.status IN (${DOCLING_PART_STATUS.Submitting}, ${DOCLING_PART_STATUS.Submitted})
      GROUP BY active.file_id
    ),
    global_state AS (
      SELECT COALESCE(SUM(active_pages), 0) AS global_active_pages
      FROM active_pages_by_file
    ),
    candidate_files AS MATERIALIZED (
      SELECT
        f.file_id,
        COALESCE(ap.active_pages, 0) AS active_pages,
        gs.global_active_pages,
        COALESCE(f.priority_override, f.base_priority) AS file_priority,
        f.created_at
      FROM non_zero.docling_async_files f
      CROSS JOIN ocr_page_budget_lock
      CROSS JOIN global_state gs
      LEFT JOIN active_pages_by_file ap ON ap.file_id = f.file_id
      WHERE f.status = ${DOCLING_FILE_STATUS.OcrActive}
        AND (
          COALESCE(ap.active_pages, 0) < ${input.perFileInflightPages}
          OR COALESCE(ap.active_pages, 0) = 0
        )
        AND EXISTS (
          SELECT 1
          FROM non_zero.docling_async_parts queued
          WHERE queued.file_id = f.file_id
            AND queued.status = ${DOCLING_PART_STATUS.Queued}
            AND queued.available_at <= NOW()
        )
      ORDER BY COALESCE(f.priority_override, f.base_priority) DESC, f.created_at ASC, f.file_id ASC
      FOR UPDATE OF f SKIP LOCKED
    ),
    candidate_parts AS (
      SELECT
        cf.file_id,
        next_part.part_index,
        next_part.page_count,
        cf.active_pages,
        cf.global_active_pages,
        cf.file_priority,
        cf.created_at
      FROM candidate_files cf
      JOIN LATERAL (
        SELECT
          p.part_index,
          GREATEST(COALESCE(p.page_count, GREATEST(p.end_page - p.start_page, 0)), 1) AS page_count
        FROM non_zero.docling_async_parts p
        WHERE p.file_id = cf.file_id
          AND p.status = ${DOCLING_PART_STATUS.Queued}
          AND p.available_at <= NOW()
        ORDER BY p.part_index ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      ) next_part ON true
      WHERE (
        cf.active_pages + next_part.page_count <= ${input.perFileInflightPages}
        OR cf.active_pages = 0
      )
    ),
    eligible AS (
      SELECT *
      FROM candidate_parts
      WHERE (
        global_active_pages + page_count <= ${input.admittedPageBudget}
        OR global_active_pages = 0
      )
    ),
    ranked AS (
      SELECT
        file_id,
        part_index,
        page_count,
        global_active_pages,
        ROW_NUMBER() OVER (
          ORDER BY file_priority DESC, created_at ASC, file_id ASC, part_index ASC
        ) AS selected_rank,
        SUM(page_count) OVER (
          ORDER BY file_priority DESC, created_at ASC, file_id ASC, part_index ASC
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS cumulative_selected_pages
      FROM eligible
    ),
    selected AS (
      SELECT
        file_id,
        part_index,
        selected_rank
      FROM ranked
      WHERE (
          global_active_pages + cumulative_selected_pages <= ${input.admittedPageBudget}
          OR global_active_pages = 0
        )
      ORDER BY selected_rank
      LIMIT ${permitIds.length}
    ),
    -- Permit ids are bound as one text[] parameter (never spliced into the SQL);
    -- WITH ORDINALITY gives each its 1-based rank to pair with selected_rank.
    -- text, not uuid: disabled-mode permits look like 'disabled:<kind>:<uuid>'.
    selected_permits (selected_rank, permit_id) AS (
      SELECT t.ord::int, t.permit_id
      FROM unnest(${permitIds}::text[]) WITH ORDINALITY AS t(permit_id, ord)
    ),
    claimed AS (
      UPDATE non_zero.docling_async_parts p
      SET status = ${DOCLING_PART_STATUS.Submitting},
          attempt_count = p.attempt_count + 1,
          current_job_id = 'docling:' || p.file_id || ':part:' || p.part_index || ':attempt:' || ${attemptToken} || '-' || selected.selected_rank::text,
          lease_owner = ${input.workerId},
          lease_until = NOW() + (${input.leaseMs}::int * interval '1 millisecond'),
          submit_permit_id = selected_permits.permit_id,
          submitted_at = NULL,
          ready_at = NULL,
          result_path = NULL,
          error_message = NULL,
          updated_at = NOW()
      FROM selected
      JOIN selected_permits ON selected_permits.selected_rank::int = selected.selected_rank::int
      WHERE p.file_id = selected.file_id
        AND p.part_index = selected.part_index
        AND p.status = ${DOCLING_PART_STATUS.Queued}
      RETURNING p.file_id
    )
    SELECT 1 FROM claimed`,
  );
  if (claimed === 0) return [];
  // Read the claimed parts back: each got one of this batch's fresh permits and a job id carrying
  // this call's attempt token.
  return db.doclingAsyncPart.findMany({
    where: { submitPermitId: { in: permitIds }, currentJobId: { contains: attemptToken } },
    orderBy: { partIndex: 'asc' },
  });
};

export const releaseClaimedDoclingPartForSubmitCapacity = async (input: {
  fileId: string;
  partIndex: number;
  jobId: string;
  errorMessage: string;
  availableAt: Date;
}): Promise<void> => {
  await rawQuery(
    DOCLING_TABLES,
    'release a claimed-but-unsubmitted part back to queued, freeing its submit capacity',
    () => db.$executeRaw`
    UPDATE non_zero.docling_async_parts
    SET status = ${DOCLING_PART_STATUS.Queued},
        current_job_id = NULL,
        attempt_count = GREATEST(attempt_count - 1, 0),
        available_at = ${input.availableAt},
        lease_owner = NULL,
        lease_until = NULL,
        submit_permit_id = NULL,
        error_message = ${input.errorMessage},
        updated_at = NOW()
    WHERE file_id = ${input.fileId}
      AND part_index = ${input.partIndex}
      AND current_job_id = ${input.jobId}
      AND status = ${DOCLING_PART_STATUS.Submitting}
      AND submitted_at IS NULL`,
  );
};

/**
 * Files still in progress in the scheduler whose collection item was deleted, oldest deletion
 * first, for the reaper to fail. Two plain reads (the tables share fileId but no relation): the
 * in-progress files, then which of them have a deleted collection item.
 */
export const listDeletedActiveDoclingFileIds = async (
  limit = 50,
): Promise<string[]> => {
  const active = await db.doclingAsyncFile.findMany({
    where: { status: { notIn: [DOCLING_FILE_STATUS.Completed, DOCLING_FILE_STATUS.Failed] } },
    select: { fileId: true, updatedAt: true },
  });
  if (active.length === 0) return [];

  const deleted = await db.collectionItem.findMany({
    where: { fileId: { in: active.map((f) => f.fileId) }, deletedAt: { not: null } },
    select: { fileId: true, deletedAt: true },
  });
  // Earliest deletion per file (a file has one collection item per version).
  const deletedAt = new Map<string, number>();
  for (const item of deleted) {
    const at = item.deletedAt!.getTime();
    const seen = deletedAt.get(item.fileId);
    if (seen === undefined || at < seen) deletedAt.set(item.fileId, at);
  }
  const updatedAt = new Map(active.map((f) => [f.fileId, f.updatedAt.getTime()]));
  return [...deletedAt.keys()]
    .sort((x, y) => deletedAt.get(x)! - deletedAt.get(y)! || updatedAt.get(x)! - updatedAt.get(y)!)
    .slice(0, Math.max(limit, 1));
};

/** Which of the given submit-permit ids still belong to a part being submitted or in OCR. */
export const listLiveDoclingSubmitPermitIds = async (
  permitIds: string[],
): Promise<Set<string>> => {
  const unique = Array.from(new Set(permitIds.filter(Boolean)));
  if (unique.length === 0) return new Set();
  const rows = await db.doclingAsyncPart.findMany({
    where: {
      submitPermitId: { in: unique },
      status: { in: [DOCLING_PART_STATUS.Submitting, DOCLING_PART_STATUS.Submitted] },
    },
    select: { submitPermitId: true },
    distinct: ['submitPermitId'],
  });
  return new Set(rows.map((row) => row.submitPermitId).filter((id): id is string => typeof id === 'string'));
};

/** Which of the given job ids still belong to a part being submitted or in OCR. */
export const listLiveDoclingCurrentJobIds = async (
  jobIds: string[],
): Promise<Set<string>> => {
  const unique = Array.from(new Set(jobIds.filter(Boolean)));
  if (unique.length === 0) return new Set();
  const rows = await db.doclingAsyncPart.findMany({
    where: {
      currentJobId: { in: unique },
      status: { in: [DOCLING_PART_STATUS.Submitting, DOCLING_PART_STATUS.Submitted] },
    },
    select: { currentJobId: true },
  });
  return new Set(rows.map((row) => row.currentJobId).filter((id): id is string => typeof id === 'string'));
};
