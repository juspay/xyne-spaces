type Row = { dispatchId: string; callExternalId: string; workspaceId: string; role: string; claimedBy: string | null; createdAt: Date; claimableUntil: Date };
let rows: Row[] = [];
type Where = { dispatchId?: string; callExternalId?: string; workspaceId: string; claimedBy?: null; claimableUntil?: { gt: Date }; createdAt?: { lt: Date } };
const matches = (row: Row, { claimableUntil, createdAt, ...equal }: Where) =>
  Object.entries(equal).every(([key, value]) => row[key as keyof Row] === value) &&
  (!claimableUntil || row.claimableUntil > claimableUntil.gt) &&
  (!createdAt || row.createdAt < createdAt.lt);

const callAgentDispatch = {
  create: jest.fn(async ({ data }: { data: Omit<Row, 'claimedBy'> }) => void rows.push({ claimedBy: null, ...data })),
  deleteMany: jest.fn(async ({ where }: { where: Where }) => void (rows = rows.filter((row) => !matches(row, where)))),
  updateMany: jest.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => rows.filter((row) => matches(row, where)).forEach((row) => Object.assign(row, data))),
  findFirst: jest.fn(async ({ where }: { where: Where }) => rows.find((row) => matches(row, where)) ?? null),
};

jest.mock('@/database/client', () => ({ db: {}, DatabaseClient: { getInstance: () => ({ callAgentDispatch }) } }));
jest.mock('./base', () => ({ asService: (_m: unknown, _r: unknown, _a: unknown, _w: unknown, fn: () => unknown) => fn() }));
jest.mock('./tenantUtils', () => ({ resolveWorkspaceIdFromModel: async () => 'ws-1' }));

import { claimAgentDispatch, recordAgentDispatch } from './agentDispatchServices';

const call = { externalId: 'room-1', workspaceId: 'ws-1' };

beforeEach(async () => {
  rows = [];
  await recordAgentDispatch('d-1', 'room-1', 'voice-agent');
});

it('gives a dispatch to the first key that claims it, for good, and again to that key', async () => {
  expect(await claimAgentDispatch(call, 'd-1', 'pk-1')).toEqual({ outcome: 'claimed_by_caller', role: 'voice-agent' });
  expect(await claimAgentDispatch(call, 'd-1', 'pk-2')).toEqual({ outcome: 'claimed' });
  expect(await claimAgentDispatch(call, 'd-1', 'pk-1')).toEqual({ outcome: 'claimed_by_caller', role: 'voice-agent' });
});

it("does not know a dispatch we never made, nor one of another call, and leaves that one free", async () => {
  expect(await claimAgentDispatch(call, 'd-2', 'pk-1')).toEqual({ outcome: 'unknown' });
  expect(await claimAgentDispatch({ ...call, externalId: 'room-2' }, 'd-1', 'pk-1')).toEqual({ outcome: 'unknown' });
  expect(rows[0].claimedBy).toBeNull();
});

it('gives nothing for a dispatch that was not claimed in time', async () => {
  rows[0].claimableUntil = new Date(0);
  expect(await claimAgentDispatch(call, 'd-1', 'pk-1')).toEqual({ outcome: 'claimed' });
});
