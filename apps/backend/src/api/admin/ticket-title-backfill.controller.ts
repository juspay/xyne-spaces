import { Prisma } from '@prisma/client';
import { AccessType, ActivityType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { BACKFILL_ADMIN_RESOURCE } from '@/middleware/backfillAdminAuth';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { ticketTitleHashes } from '@/utils/ticketTitle';

// ─── Ticket title backfill (/admin/ticket-title-backfill) ──────────────────────
// Ticket.title is sealed (UNREADABLE_PRISMA_COLUMNS). For the caller's workspace, in batches:
//   1. seal: a title still stored as plain text (not `ENC:v1|…`) is written back as it is read
//      (its box), so the encryption extension encrypts it at rest; with DB encryption off there is
//      nothing to seal and the phase is skipped;
//   2. hash: Ticket.titleHash (fact `subjectHash`) for every ticket that has none;
//   3. scrub: title text old activity values carry (TITLE's old / new value, a merge's or a related
//      ticket's targetTicketTitle / sourceTicketTitle) is removed, as the new activities are written.
// Idempotent and resumable: each phase selects only what is still left, so a run that stops (or
// fails a row) is picked up by the next one. Titles are never logged.
// TODO: one-off. Delete after it has run in prod.

const TAG = '[ticket-title-backfill]';

/** The prefix of a value encryption wrote (isCiphertextValue): such a title is already sealed. */
const SEALED_PREFIX = 'ENC:v1|';

/** The backfill admins (TICKET-MIGRATION admin). */
const backfillAdmin = { backfillAdmin: resourceAccess(BACKFILL_ADMIN_RESOURCE, AccessType.ADMIN) };

const toSealWhere = (workspaceId: string): Prisma.TicketWhereInput => ({ workspaceId, NOT: { title: { startsWith: SEALED_PREFIX } } });
const toHashWhere = (workspaceId: string): Prisma.TicketWhereInput => ({ workspaceId, titleHash: null });

/** The activity values that still hold title text: anything matches a string at the path (`startsWith ''`). */
const hasText = (key: string): Prisma.TicketActivityWhereInput => ({ value: { path: [key], string_starts_with: '' } });
const toScrubWhere = (workspaceId: string): Prisma.TicketActivityWhereInput => ({
  workspaceId,
  OR: [
    { activityType: ActivityType.TITLE, OR: [hasText('oldValue'), hasText('newValue')] },
    {
      activityType: { in: [ActivityType.MERGED, ActivityType.UNMERGED, ActivityType.REFERENCE_TICKET] },
      OR: [hasText('targetTicketTitle'), hasText('sourceTicketTitle')],
    },
  ],
});

type Remaining = { toSeal: number | null; toHash: number; activitiesToScrub: number };

async function remainingIn(workspaceId: string): Promise<Remaining> {
  const [toSeal, toHash, activitiesToScrub] = await Promise.all([
    config.enc.enableDbEncryption ? db.ticket.count({ where: toSealWhere(workspaceId) }) : Promise.resolve(null),
    db.ticket.count({ where: toHashWhere(workspaceId) }),
    db.ticketActivity.count({ where: toScrubWhere(workspaceId) }),
  ]);
  return { toSeal, toHash, activitiesToScrub };
}

type Counts = { sealed: number; hashed: number; activitiesScrubbed: number; failed: number };

/**
 * Runs `fn` on batches of the rows `next` finds after the last id, at most `maxBatches` times or
 * until none is left. A failed row is counted and skipped (by the cursor): the next run retries it.
 */
async function inBatches<R extends { id: string }>(
  maxBatches: number,
  next: (afterId: string | undefined) => Promise<R[]>,
  fn: (rows: R[]) => Promise<{ done: number; failed: number }>,
): Promise<{ done: number; failed: number }> {
  let afterId: string | undefined;
  let done = 0;
  let failed = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const rows = await next(afterId);
    if (rows.length === 0) break;
    const result = await fn(rows);
    done += result.done;
    failed += result.failed;
    afterId = rows[rows.length - 1].id;
  }
  return { done, failed };
}

/** Writes each row's update, counting failures (logged by id only). */
async function eachRow<R extends { id: string }>(rows: R[], phase: string, write: (row: R) => Promise<unknown>): Promise<{ done: number; failed: number }> {
  let done = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await write(row);
      done++;
    } catch (error) {
      failed++;
      logger.error(`${TAG} ${phase} failed`, { id: row.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { done, failed };
}

async function backfill(workspaceId: string, batchSize: number, maxBatches: number): Promise<Counts> {
  const after = (afterId: string | undefined) => (afterId ? { id: { gt: afterId } } : {});

  // 1. Seal: the title written back as read (its box); its hash goes with it.
  const sealed = config.enc.enableDbEncryption
    ? await inBatches(
        maxBatches,
        (afterId) =>
          db.ticket.findMany({
            where: { AND: [toSealWhere(workspaceId), after(afterId)] },
            select: { id: true, title: true },
            orderBy: { id: 'asc' },
            take: batchSize,
          }),
        async (rows) => {
          const hashes = await ticketTitleHashes(rows.map((row) => row.title), workspaceId);
          return eachRow(rows, 'seal', (row) => {
            const index = rows.indexOf(row);
            return db.ticket.update({ where: { id: row.id }, data: { title: row.title, titleHash: hashes[index] } });
          });
        },
      )
    : { done: 0, failed: 0 };

  // 2. Hash: every ticket still without a titleHash.
  const hashed = await inBatches(
    maxBatches,
    (afterId) =>
      db.ticket.findMany({
        where: { AND: [toHashWhere(workspaceId), after(afterId)] },
        select: { id: true, title: true },
        orderBy: { id: 'asc' },
        take: batchSize,
      }),
    async (rows) => {
      const hashes = await ticketTitleHashes(rows.map((row) => row.title), workspaceId);
      // A blank title has no hash (null): it stays selected, so it is not counted as done.
      const withHash = rows.flatMap((row, index) => (hashes[index] ? [{ id: row.id, titleHash: hashes[index] }] : []));
      return eachRow(withHash, 'hash', (row) => db.ticket.update({ where: { id: row.id }, data: { titleHash: row.titleHash } }));
    },
  );

  // 3. Scrub: the title keys removed from old activity values (a TITLE value becomes `{ field: 'title' }`).
  const scrubbed = await inBatches(
    maxBatches,
    (afterId) =>
      db.ticketActivity.findMany({
        where: { AND: [toScrubWhere(workspaceId), after(afterId)] },
        select: { id: true, activityType: true, value: true },
        orderBy: { id: 'asc' },
        take: batchSize,
      }),
    (rows) =>
      eachRow(rows, 'scrub', (row) => {
        const value = row.value && typeof row.value === 'object' && !Array.isArray(row.value) ? (row.value as Prisma.JsonObject) : {};
        const scrubbedValue: Prisma.InputJsonObject =
          row.activityType === ActivityType.TITLE
            ? { field: 'title' }
            : Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'targetTicketTitle' && key !== 'sourceTicketTitle'));
        return db.ticketActivity.update({ where: { id: row.id }, data: { value: scrubbedValue } });
      }),
  );

  return {
    sealed: sealed.done,
    hashed: hashed.done,
    activitiesScrubbed: scrubbed.done,
    failed: sealed.failed + hashed.failed + scrubbed.failed,
  };
}

/** The caller's workspace, or the refusal the Express route answered. */
function callerWorkspaceId(user: AuthenticatedUser | undefined): string {
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { success: false, error: 'Workspace not found for user' });
  return workspaceId;
}

/** GET /admin/ticket-title-backfill/status: what is still left in the caller's workspace. */
export const ticketTitleBackfillStatus = controller(
  api.admin.ticketTitleBackfill.status,
  { workspaceScoped: true, checks: backfillAdmin },
  async ({ user }) => {
    const workspaceId = callerWorkspaceId(user);
    return { success: true as const, workspaceId, remaining: await remainingIn(workspaceId) };
  },
);

/** POST /admin/ticket-title-backfill/run: body `{ dryRun?, batchSize?, maxBatches? }` (dry run by default). */
export const ticketTitleBackfillRun = controller(
  api.admin.ticketTitleBackfill.run,
  { workspaceScoped: true, checks: backfillAdmin },
  async ({ body, user }) => {
    const workspaceId = callerWorkspaceId(user);
    const { dryRun, batchSize, maxBatches } = body;
    const counts = dryRun ? { sealed: 0, hashed: 0, activitiesScrubbed: 0, failed: 0 } : await backfill(workspaceId, batchSize, maxBatches);
    const remaining = await remainingIn(workspaceId);
    logger.info(`${TAG} finished`, { workspaceId, dryRun, ...counts, ...remaining });
    return { success: true as const, workspaceId, dryRun, ...counts, remaining };
  },
);
