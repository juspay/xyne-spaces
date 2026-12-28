import type { Prisma } from '@prisma/client';
import { CALL_AUDIT_RUN_LIMITS, UNMATCHED_AGENT } from '@xyne/shared';
import { derive } from '@xyne/spec';
import { db } from '@/database/client';
import { readFacts } from '@/database/readFacts';
import { mapWithConcurrency } from '@/utils/concurrency';

// A call desk's recorded calls, as an audit run picks them. A desk call is an Email row
// (telephonyEmailService): `channelId` is its desk, `sentByUserId` its agent and `createdAt` when
// it started.

/** Rows read at a time, and how many times per walk: a desk of missed calls is not read to its end. */
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

interface Desk {
  workspaceId: string;
  channelId: string;
}

interface DeskCall {
  id: string;
  agentId: string;
  providerAgent: string | null;
  customerNumber: string | null;
  startedAt: Date;
  duration: string | null;
}

/** Who took calls on the desk lately: user ids, and UNMATCHED_AGENT for calls matched to nobody. */
export async function findDeskAgentIds(desk: Desk): Promise<string[]> {
  const rows = await db.email.groupBy({
    by: ['sentByUserId'],
    where: { ...desk, createdAt: { gte: daysAgo(CALL_AUDIT_RUN_LIMITS.days) } },
  });
  return rows.map((row) => row.sentByUserId ?? UNMATCHED_AGENT);
}

function takenBy(agentIds: string[]): Prisma.EmailWhereInput {
  const userIds = agentIds.filter((id) => id !== UNMATCHED_AGENT);
  const users = { sentByUserId: { in: userIds } };
  return userIds.length === agentIds.length ? users : { OR: [users, { sentByUserId: null }] };
}

/**
 * The newest `wanted` calls that can be audited: answered, with a recording. Both are in the sealed
 * body, where no filter reaches, so rows are read newest first and judged on their `callState` fact.
 * `cutShort`: it stopped at MAX_PAGES with rows left.
 */
async function newestRecorded(desk: Desk, where: Prisma.EmailWhereInput, wanted: number) {
  const calls: DeskCall[] = [];
  let skipped = 0;
  let cursor: string | undefined;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = await db.email.findMany({
      where: { ...desk, ...where },
      select: { id: true, createdAt: true, sentByUserId: true, body: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE_SIZE,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    const facts = await readFacts('Email', rows, { body: { callState: derive.callState } }, desk.workspaceId);

    for (const [index, row] of rows.entries()) {
      const call = facts[index].body?.callState;
      if (!call) continue; // not a call
      if (!call.recording || !call.status?.toLowerCase().startsWith('answered')) {
        skipped += 1;
        continue;
      }
      calls.push({
        id: row.id,
        agentId: row.sentByUserId ?? UNMATCHED_AGENT,
        providerAgent: call.agent ?? null,
        customerNumber: call.from ?? null,
        startedAt: row.createdAt,
        duration: call.duration ?? null,
      });
      if (calls.length === wanted) return { calls, skipped, cutShort: false };
    }
    if (rows.length < PAGE_SIZE) return { calls, skipped, cutShort: false };
    cursor = rows[rows.length - 1].id;
  }
  return { calls, skipped, cutShort: true };
}

/** The calls a run can take: the last N of each agent, or all of the last N days. Newest first. */
export async function findDeskCalls(desk: Desk, agentIds: string[], { last, unit }: { last: number; unit: 'calls' | 'days' }) {
  const max = CALL_AUDIT_RUN_LIMITS.calls;
  const walks =
    unit === 'calls'
      ? await mapWithConcurrency(agentIds, 5, (agentId) => newestRecorded(desk, takenBy([agentId]), last))
      : // One more than a run takes, to tell whether any are left out.
        [await newestRecorded(desk, { ...takenBy(agentIds), createdAt: { gte: daysAgo(last) } }, max + 1)];

  const calls = walks.flatMap((walk) => walk.calls).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  return {
    calls: calls.slice(0, max),
    skipped: walks.reduce((sum, walk) => sum + walk.skipped, 0),
    hasMore: calls.length > max || walks.some((walk) => walk.cutShort),
  };
}
