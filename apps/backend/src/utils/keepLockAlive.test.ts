const evalMock = jest.fn();
jest.mock('@/services/redisService', () => ({ redisService: { getClient: () => ({ eval: evalMock }) } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { keepLockAlive } from './distributedLock';

const handle = { key: 'lock:transcript-processing:room-1', token: 't' };

beforeEach(() => {
  jest.useFakeTimers();
  evalMock.mockReset();
});
afterEach(() => jest.useRealTimers());

describe('keepLockAlive', () => {
  it('renews the lock every third of its TTL until stopped', async () => {
    evalMock.mockResolvedValue(1);
    const stop = keepLockAlive(handle, 180);
    await jest.advanceTimersByTimeAsync(180_000);
    expect(evalMock).toHaveBeenCalledTimes(3);
    expect(evalMock).toHaveBeenLastCalledWith(expect.any(String), 1, handle.key, 't', '180000');
    stop();
    await jest.advanceTimersByTimeAsync(180_000);
    expect(evalMock).toHaveBeenCalledTimes(3);
  });

  it('stops renewing once the lock is no longer ours', async () => {
    evalMock.mockResolvedValue(0);
    keepLockAlive(handle, 180);
    await jest.advanceTimersByTimeAsync(300_000);
    expect(evalMock).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a lock', async () => {
    keepLockAlive(null, 180)();
    await jest.advanceTimersByTimeAsync(300_000);
    expect(evalMock).not.toHaveBeenCalled();
  });
});
