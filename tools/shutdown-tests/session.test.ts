import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.useRealTimers());
const options = (del: ReturnType<typeof vi.fn>) => ({
  sandboxId: 'test-id', claimName: 'claim', namespace: 'test',
  routerUrl: 'http://127.0.0.1', idleTimeoutMs: 10,
  k8sClient: { deleteNamespacedCustomObject: del } as never,
});

it('host admission drain stops idle destruction, including late sessions, until explicit disposal', async () => {
  vi.useFakeTimers();
  const { Session } = await import('../../packages/kata-sdk/src/session');
  const remove = vi.fn(async () => {});
  const signals = process.listenerCount('SIGTERM');
  new Session(options(remove));
  Session.beginDrain();
  new Session({ ...options(remove), sandboxId: 'late', claimName: 'late-claim' });
  await vi.advanceTimersByTimeAsync(100);
  expect(remove).not.toHaveBeenCalled();
  expect(process.listenerCount('SIGTERM')).toBe(signals);
  await Session.shutdownAll();
  expect(remove).toHaveBeenCalledTimes(2);
});

it('claim destruction is joined across repeated calls and failed deletes remain retryable', async () => {
  const { Session } = await import('../../packages/kata-sdk/src/session');
  const remove = vi.fn().mockRejectedValueOnce(new Error('Kubernetes unavailable')).mockResolvedValue({});
  const session = new Session(options(remove));
  Session.beginDrain();
  const first = session.destroy();
  expect(session.destroy()).toBe(first);
  await expect(first).rejects.toThrow('Kubernetes unavailable');
  await Session.shutdownAll();
  expect(remove).toHaveBeenCalledTimes(2);
  await Session.shutdownAll();
  expect(remove).toHaveBeenCalledTimes(2);
});

it('already-deleted Kubernetes claims are successful cleanup', async () => {
  const { Session } = await import('../../packages/kata-sdk/src/session');
  const remove = vi.fn().mockRejectedValue({ code: 404 });
  const session = new Session(options(remove));
  Session.beginDrain();
  await session.destroy();
  await Session.shutdownAll();
  expect(remove).toHaveBeenCalledOnce();
});
