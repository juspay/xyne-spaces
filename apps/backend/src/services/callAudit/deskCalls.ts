import type { Prisma } from '@prisma/client';
import { CALL_AUDIT_RUN_LIMITS, UNMATCHED_AGENT } from '@xyne/shared';
import { derive, type TelephonyCallState } from '@xyne/spec';
import { db } from '@/database/client';
import type { DbEmail } from '@/database/db';
import { readFacts } from '@/database/readFacts';
import { mapWithConcurrency } from '@/utils/concurrency';

// A call desk's recorded calls, as an audit run picks them. A desk call is an Email row
// (telephonyEmailService): `channelId` is its desk, `sentByUserId` its agent and `createdAt` when
// it started.

/** Rows read at a time, and how many times per walk: a desk of missed calls is not read to its end. */
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

export interface Desk {
  workspaceId: string;
  channelId: string;
}

export interface DeskCall {
  id: string;
  agentId: string;
  providerAgent: string | null;
  customerNumber: string | null;
  startedAt: Date;
  duration: string | null;
}

const CALL_COLUMNS = { id: true, createdAt: true, sentByUserId: true, body: true } satisfies Prisma.EmailSelect;
type CallRow = DbEmail<{ select: typeof CALL_COLUMNS }>;

/** What each row's sealed body says of the call; null for a row that is not a call. */
async function callStates(rows: CallRow[], workspaceId: string): Promise<(TelephonyCallState | null)[]> {
  const facts = await readFacts('Email', rows, { body: { callState: derive.callState } }, workspaceId);
  return facts.map(({ body }) => body?.callState ?? null);
}

/** Only an answered call with a recording can be audited. */
const canBeAudited = (call: TelephonyCallState): boolean =>
  !!call.recording && !!call.status?.toLowerCase().startsWith('answered');

const toDeskCall = (row: CallRow, call: TelephonyCallState): DeskCall => ({
  id: row.id,
  agentId: row.sentByUserId ?? UNMATCHED_AGENT,
  providerAgent: call.agent ?? null,
  customerNumber: call.from ?? null,
  startedAt: row.createdAt,
  duration: call.duration ?? null,
});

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
      select: CALL_COLUMNS,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE_SIZE,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    const states = await callStates(rows, desk.workspaceId);

    for (const [index, row] of rows.entries()) {
      const call = states[index];
      if (!call) continue; // not a call
      if (!canBeAudited(call)) {
        skipped += 1;
        continue;
      }
      calls.push(toDeskCall(row, call));
      if (calls.length === wanted) return { calls, skipped, cutShort: false };
    }
    if (rows.length < PAGE_SIZE) return { calls, skipped, cutShort: false };
    cursor = rows[rows.length - 1].id;
  }
  return { calls, skipped, cutShort: true };
}

/** The calls a run can take: all those between two times, or the newest `maxPerAgent` of each agent. Newest first. */
export async function findDeskCalls(
  desk: Desk,
  agentIds: string[],
  { from, to, maxPerAgent }: { from?: Date; to?: Date; maxPerAgent?: number },
) {
  const max = CALL_AUDIT_RUN_LIMITS.calls;
  const createdAt = { gte: from, lte: to };
  const walks = maxPerAgent
    ? await mapWithConcurrency(agentIds, 5, (agentId) => newestRecorded(desk, { ...takenBy([agentId]), createdAt }, maxPerAgent))
    : // One more than a run takes, to tell whether any are left out.
      [await newestRecorded(desk, { ...takenBy(agentIds), createdAt }, max + 1)];

  const calls = walks.flatMap((walk) => walk.calls).sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  return {
    calls: calls.slice(0, max),
    skipped: walks.reduce((sum, walk) => sum + walk.skipped, 0),
    hasMore: calls.length > max || walks.some((walk) => walk.cutShort),
  };
}

/** The desk's calls among these, each with what its sealed body says of it. */
async function readCalls(desk: Desk, callIds: string[]): Promise<{ call: DeskCall; state: TelephonyCallState }[]> {
  const rows = await db.email.findMany({ where: { ...desk, id: { in: callIds } }, select: CALL_COLUMNS });
  const states = await callStates(rows, desk.workspaceId);
  return rows.flatMap((row, index) => {
    const state = states[index];
    return state ? [{ call: toDeskCall(row, state), state }] : [];
  });
}

/** The picked calls of the desk that can still be audited. */
export async function findPickedCalls(desk: Desk, callIds: string[]): Promise<DeskCall[]> {
  const calls = await readCalls(desk, callIds);
  return calls.filter(({ state }) => canBeAudited(state)).map(({ call }) => call);
}

/** Calls that were audited, by id, with the link of their recording. A call that is not on the desk is left out. */
export async function findAuditedCalls(desk: Desk, callIds: string[]): Promise<Map<string, { call: DeskCall; recordingUrl: string | null }>> {
  const calls = await readCalls(desk, callIds);
  return new Map(calls.map(({ call, state }) => [call.id, { call, recordingUrl: state.recording?.trim() || null }]));
}

/** A call's desk, and where the phone provider keeps its recording. */
export async function findRecording(callId: string, workspaceId: string): Promise<{ deskId: string; url: string | null } | null> {
  const row = await db.email.findFirst({ where: { id: callId, workspaceId }, select: { ...CALL_COLUMNS, channelId: true } });
  if (!row) return null;
  const [call] = await callStates([row], workspaceId);
  return call ? { deskId: row.channelId, url: call.recording?.trim() || null } : null;
}

export interface CallDetails {
  deskId: string;
  agentName: string;
  startedAt: Date;
}

/** Whose calls these are, by call id. A call that is gone is left out. */
export async function findCallDetails(callIds: string[], workspaceId: string): Promise<Map<string, CallDetails>> {
  const rows = await db.email.findMany({
    where: { id: { in: callIds }, workspaceId },
    select: { id: true, channelId: true, sentByUserId: true, createdAt: true },
  });
  const agentIds = [...new Set(rows.flatMap(({ sentByUserId }) => sentByUserId ?? []))];
  const agents = await db.user.findMany({ where: { id: { in: agentIds }, workspaceId }, select: { id: true, name: true, displayName: true } });
  const names = new Map(agents.map(({ id, name, displayName }) => [id, displayName || name]));
  return new Map(
    rows.map((row) => [
      row.id,
      { deskId: row.channelId, agentName: names.get(row.sentByUserId ?? '') ?? 'Unknown agent', startedAt: row.createdAt },
    ]),
  );
}
