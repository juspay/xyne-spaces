import type { ExternalSource } from '@prisma/client';
import {
  isFailedPoll,
  isPollableSource,
  isUnsettledSent,
  pollBackoffMs,
  pollMailbox,
  SENT_SETTLE_MS,
  type CatchUpResult,
  type PollDeps,
} from './mailboxPoll';

const source = (overrides: Partial<ExternalSource> = {}): ExternalSource =>
  ({
    id: 'src-1',
    name: 'google-desk--example-com',
    workspaceId: 'ws-1',
    isActive: true,
    credentials: 'encrypted',
    lastSyncCursor: '100',
    ...overrides,
  }) as ExternalSource;

const result = (overrides: Partial<CatchUpResult> = {}): CatchUpResult => ({
  processed: 0,
  newTickets: 0,
  skipped: 0,
  errors: [],
  deferred: 0,
  ...overrides,
});

const makeDeps = (overrides: Partial<PollDeps> = {}) => {
  const deps = {
    loadSource: jest.fn(async () => source()),
    currentHistoryId: jest.fn(async () => '500'),
    catchUp: jest.fn(async () => result({ processed: 1 })),
    seedCursor: jest.fn(async () => undefined),
    isCursorExpired: jest.fn((error: unknown) => (error as { status?: number }).status === 404),
    isPermanentAuthError: jest.fn((error: Error) => /invalid_grant/.test(error.message)),
    disconnect: jest.fn(async () => undefined),
    ...overrides,
  };
  return deps as typeof deps & PollDeps;
};

describe('isPollableSource', () => {
  it('never polls a one-off DL member backfill source', () => {
    expect(isPollableSource(source({ name: 'google-dl-sync--member--abc' }))).toBe(false);
  });
  it('needs credentials and a workspace', () => {
    expect(isPollableSource(source())).toBe(true);
    expect(isPollableSource(source({ credentials: '' }))).toBe(false);
  });
});

describe('isUnsettledSent', () => {
  const now = 1_000_000_000;
  const sent = (age: number) => ({ labelIds: ['SENT'], internalDate: String(now - age) });

  it('holds a message sent moments ago', () => {
    expect(isUnsettledSent(sent(5_000), SENT_SETTLE_MS, now)).toBe(true);
  });
  it('releases it once settled', () => {
    expect(isUnsettledSent(sent(SENT_SETTLE_MS), SENT_SETTLE_MS, now)).toBe(false);
  });
  it('never holds received mail', () => {
    expect(isUnsettledSent({ labelIds: ['INBOX'], internalDate: String(now) }, SENT_SETTLE_MS, now)).toBe(false);
  });
  it('does not hold forever on a missing or future date', () => {
    expect(isUnsettledSent({ labelIds: ['SENT'] }, SENT_SETTLE_MS, now)).toBe(false);
    expect(isUnsettledSent(sent(-SENT_SETTLE_MS * 10), SENT_SETTLE_MS, now)).toBe(false);
  });
});

describe('pollBackoffMs', () => {
  it('doubles from the interval and is capped', () => {
    expect(pollBackoffMs(1, 30_000)).toBe(60_000);
    expect(pollBackoffMs(2, 30_000)).toBe(120_000);
    expect(pollBackoffMs(50, 30_000)).toBe(300_000);
  });
  it('is never shorter than the interval', () => {
    expect(pollBackoffMs(1, 3_600_000)).toBe(3_600_000);
  });
});

describe('pollMailbox', () => {
  it('catches up from the stored cursor', async () => {
    const deps = makeDeps();
    expect((await pollMailbox('src-1', deps)).status).toBe('synced');
    expect(deps.catchUp).toHaveBeenCalledWith(expect.objectContaining({ id: 'src-1' }), '100');
  });

  it('skips missing, inactive and temporary sources', async () => {
    for (const loaded of [null, source({ isActive: false }), source({ name: 'google-dl-sync--a--b' })]) {
      const deps = makeDeps({ loadSource: jest.fn(async () => loaded) });
      expect((await pollMailbox('src-1', deps)).status).toBe('skipped');
      expect(deps.catchUp).not.toHaveBeenCalled();
    }
  });

  it('seeds a source with no cursor instead of importing old mail', async () => {
    const deps = makeDeps({ loadSource: jest.fn(async () => source({ lastSyncCursor: null })) });
    expect(await pollMailbox('src-1', deps)).toEqual({ status: 'seeded', reason: 'no-cursor' });
    expect(deps.seedCursor).toHaveBeenCalledWith(expect.anything(), '500', 'no-cursor');
    expect(deps.catchUp).not.toHaveBeenCalled();
  });

  it('reseeds when Gmail no longer has the history', async () => {
    const deps = makeDeps({
      catchUp: jest.fn(async () => {
        throw Object.assign(new Error('gone'), { status: 404 });
      }),
    });
    expect(await pollMailbox('src-1', deps)).toEqual({ status: 'seeded', reason: 'cursor-expired' });
  });

  it('keeps the source connected on a transient error', async () => {
    const deps = makeDeps({
      catchUp: jest.fn(async () => {
        throw new Error('socket hang up');
      }),
    });
    expect((await pollMailbox('src-1', deps)).status).toBe('failed');
    expect(deps.disconnect).not.toHaveBeenCalled();
    expect(deps.seedCursor).not.toHaveBeenCalled();
  });

  const deadToken = jest.fn(async () => {
    throw new Error('invalid_grant');
  });

  it('disconnects when Gmail rejects the credentials', async () => {
    const deps = makeDeps({ catchUp: deadToken });
    expect((await pollMailbox('src-1', deps)).status).toBe('disconnected');
    expect(deps.disconnect).toHaveBeenCalledWith('src-1', 'invalid_grant');
  });

  it('does not disconnect a source reconnected during the run', async () => {
    const loadSource = jest
      .fn()
      .mockResolvedValueOnce(source())
      .mockResolvedValueOnce(source({ credentials: 'new' }));
    const deps = makeDeps({ catchUp: deadToken, loadSource });
    expect((await pollMailbox('src-1', deps)).status).toBe('skipped');
    expect(deps.disconnect).not.toHaveBeenCalled();
  });
});

describe('isFailedPoll', () => {
  it('backs off on failed messages but not on deferred ones', () => {
    expect(isFailedPoll({ status: 'synced', result: result({ errors: ['x'] }) })).toBe(true);
    expect(isFailedPoll({ status: 'synced', result: result({ deferred: 1 }) })).toBe(false);
    expect(isFailedPoll({ status: 'failed', error: 'x' })).toBe(true);
  });
});
