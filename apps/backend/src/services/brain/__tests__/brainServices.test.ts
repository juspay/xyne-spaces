const mockUser = { findFirst: jest.fn() };
const mockRetry = jest.fn();
const mockEnd = jest.fn();

jest.mock('@/database/client', () => ({ db: { user: mockUser } }));
jest.mock('@/bypassAcl/base', () => ({ inWorkspace: (_tables: unknown, _reason: unknown, _scope: unknown, fn: () => unknown) => fn() }));
jest.mock('@/bypassAcl/tenantUtils', () => ({ forEachWorkspace: jest.fn() }));
jest.mock('@/services/redisService', () => ({ redisService: {} }));
jest.mock('@/services/brain/brainCollection', () => ({}));
jest.mock('@/services/brain/brainInbox', () => ({ retryGivenUp: mockRetry }));
jest.mock('@/services/brain/brainWrites', () => ({ endBuildRun: mockEnd, sweepStoppedBuilds: jest.fn() }));

import { endBuildRunInWorkspace, retryGivenUpInWorkspace } from '@/bypassAcl/brainServices';

describe("claw-auth's two calls about a person's build", () => {
  beforeEach(() => jest.resetAllMocks());

  it('act for a person of the workspace', async () => {
    mockUser.findFirst.mockResolvedValue({ id: 'su-1' });
    mockRetry.mockResolvedValue(2);
    mockEnd.mockResolvedValue({ stopped: true, waiting: 1, lastBatchFailed: false });
    await expect(retryGivenUpInWorkspace('su-1', 'ws-1')).resolves.toBe(2);
    await expect(endBuildRunInWorkspace('su-1', 'ws-1', 5, true)).resolves.toMatchObject({ stopped: true });
    expect(mockUser.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'su-1', workspaceId: 'ws-1' } }));
    expect(mockEnd).toHaveBeenCalledWith('su-1', 'ws-1', 5, true);
  });

  it('change nothing for someone who is not in it', async () => {
    mockUser.findFirst.mockResolvedValue(null);
    await expect(retryGivenUpInWorkspace('su-1', 'ws-2')).resolves.toBeNull();
    await expect(endBuildRunInWorkspace('su-1', 'ws-2')).resolves.toBeNull();
    expect(mockRetry).not.toHaveBeenCalled();
    expect(mockEnd).not.toHaveBeenCalled();
  });
});
