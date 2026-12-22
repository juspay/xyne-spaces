const users = jest.fn();
const members = jest.fn();
jest.mock('@/database/client', () => ({
  DatabaseClient: { getInstance: () => ({ user: { findMany: users }, channelParticipant: { findMany: members } }) },
}));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('@/framework/api', () => ({
  ContractError: class extends Error {
    constructor(readonly status: number, readonly body: unknown) {
      super('contract');
    }
  },
}));

import { assertInvitable, isInvitable } from './callInviteeService';

beforeEach(() => {
  users.mockResolvedValue([{ id: 'a' }]);
  members.mockResolvedValue([{ userId: 'b' }]);
});

it("accepts the workspace's users and the channel's participants", async () => {
  await expect(assertInvitable(['a', 'b', 'a'], 'ws-1', 'ch-1')).resolves.toBeUndefined();
  expect(users).toHaveBeenCalledWith({ where: { id: { in: ['a', 'b'] }, workspaceId: 'ws-1' }, select: { id: true } });
  await expect(assertInvitable(undefined, 'ws-1')).resolves.toBeUndefined();
});

it('refuses anyone else, and channel participants when there is no channel yet', async () => {
  await expect(assertInvitable(['a', 'c'], 'ws-1', 'ch-1')).rejects.toMatchObject({ status: 400 });
  await expect(assertInvitable(['b'], 'ws-1')).rejects.toMatchObject({ status: 400 });
  expect(await isInvitable('c', 'ws-1', 'ch-1')).toBe(false);
});
