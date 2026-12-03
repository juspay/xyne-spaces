#!/usr/bin/env npx tsx
/**
 * One-time recount of user_workload_mappings after archived tickets stopped counting toward
 * workload (utils/workloadUtils.ts). Stored counts are only refreshed when something touches a
 * row, so without this, counts inflated by archived-but-open tickets stay until each row's next
 * refresh.
 *
 * Dry run by default: reports the archived-but-open tickets that currently inflate workload and
 * how many workload rows would be recounted. Pass --apply to recount.
 *
 * Usage:
 *   npx tsx scripts/recount-workloads-excluding-archived.ts [--workspace <workspaceId>] [--apply]
 */
import { TicketStatusV2 } from '@xyne/shared';
import { DatabaseClient } from '../src/database/client';
import { runAsSystem } from '../src/database/tenant/context';
import { syncWorkloadForUsers } from '../src/utils/workloadUtils';

const RECOUNT_ACTOR = 'system';
const OPEN_STATUSES = [TicketStatusV2.TODO, TicketStatusV2.STARTED];

function parseArgs(): { apply: boolean; workspaceId?: string } {
  const args = process.argv.slice(2);
  const workspaceIndex = args.indexOf('--workspace');
  const workspaceId = workspaceIndex >= 0 ? args.at(workspaceIndex + 1) : undefined;
  if (workspaceIndex >= 0 && !workspaceId) {
    throw new Error('--workspace needs a workspace id');
  }
  return { apply: args.includes('--apply'), workspaceId };
}

async function main(): Promise<void> {
  const { apply, workspaceId } = parseArgs();
  const db = DatabaseClient.getInstance();
  const scope = workspaceId ? { workspaceId } : {};

  // What the recount removes: archived tickets still open, grouped per assignee and group.
  const inflating = await db.ticket.groupBy({
    by: ['assignedTo', 'userGroupId'],
    where: {
      ...scope,
      isArchived: true,
      statusV2: { in: OPEN_STATUSES },
      assignedTo: { not: null },
      userGroupId: { not: null },
    },
    _count: { _all: true },
  });
  inflating.sort((a, b) => b._count._all - a._count._all);
  const inflatingTotal = inflating.reduce((sum, row) => sum + row._count._all, 0);

  const userIds = [...new Set(inflating.map(row => row.assignedTo).filter((id): id is string => Boolean(id)))];
  const groupIds = [...new Set(inflating.map(row => row.userGroupId).filter((id): id is string => Boolean(id)))];
  const [users, groups] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
    db.userGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true } }),
  ]);
  const userName = new Map(users.map(u => [u.id, u.name]));
  const groupName = new Map(groups.map(g => [g.id, g.name]));

  console.log(
    `Archived but open tickets counted as workload today: ${inflatingTotal} across ${inflating.length} assignee/group pair(s)`,
  );
  for (const row of inflating.slice(0, 50)) {
    const user = row.assignedTo ? userName.get(row.assignedTo) ?? row.assignedTo : '-';
    const group = row.userGroupId ? groupName.get(row.userGroupId) ?? row.userGroupId : '-';
    console.log(`  ${String(row._count._all).padStart(6)}  ${user}  —  ${group}`);
  }
  if (inflating.length > 50) console.log(`  … ${inflating.length - 50} more`);

  // Every stored workload row is recounted, one (group, board) batch at a time.
  const rows = await db.userWorkloadMapping.findMany({
    where: scope,
    select: { userId: true, userGroupId: true, boardId: true },
  });
  const usersByPair = new Map<string, { userGroupId: string; boardId: string; userIds: string[] }>();
  for (const row of rows) {
    const key = `${row.userGroupId}#${row.boardId}`;
    const pair = usersByPair.get(key) ?? { userGroupId: row.userGroupId, boardId: row.boardId, userIds: [] };
    pair.userIds.push(row.userId);
    usersByPair.set(key, pair);
  }
  console.log(`Workload rows to recount: ${rows.length} in ${usersByPair.size} group/board batch(es)`);

  if (!apply) {
    console.log('Dry run: nothing written. Re-run with --apply to recount.');
    return;
  }

  let done = 0;
  let failed = 0;
  for (const { userGroupId, boardId, userIds: pairUserIds } of usersByPair.values()) {
    try {
      await syncWorkloadForUsers(pairUserIds, userGroupId, boardId, RECOUNT_ACTOR);
    } catch (error) {
      failed++;
      console.error(`Recount failed for group ${userGroupId}, board ${boardId}:`, error);
    }
    done++;
    if (done % 50 === 0 || done === usersByPair.size) {
      console.log(`Recounted ${done}/${usersByPair.size} batch(es)${failed ? `, ${failed} failed` : ''}`);
    }
  }
  if (failed > 0) process.exitCode = 1;
}

runAsSystem(() => main())
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => DatabaseClient.disconnect());
