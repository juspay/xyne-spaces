const flags = { brainIngestEnabled: true, clawEnabled: true };
let inboxListener: ((ownerUserId: string, workspaceId: string) => Promise<void>) | undefined;
const mockOnInboxChanged = jest.fn((fn: typeof inboxListener) => {
  inboxListener = fn;
});

jest.mock('@/config/env', () => ({
  config: {
    vespa: {
      get brainIngestEnabled() {
        return flags.brainIngestEnabled;
      },
    },
    xyneClaw: {
      get enabled() {
        return flags.clawEnabled;
      },
      authUrl: 'http://claw-auth.test/',
    },
  },
}));
jest.mock('@/claw/jwt', () => ({ spacesCanSign: () => true }));
jest.mock('@/claw/serviceAuth', () => ({
  serviceAuthHeaders: (aud: string, method: string, url: string) => ({ 'x-service-assertion': `${aud} ${method} ${new URL(url).pathname}` }),
}));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('../brainInbox', () => ({
  onInboxChanged: (fn: typeof inboxListener) => mockOnInboxChanged(fn),
}));
jest.mock('../brainCardStatus', () => ({
  brainCardStatus: jest.fn(async () => ({ calls: 3, files: 2, waitingNames: ['notes.md'] })),
}));

import { logger } from '@/utils/logger';
import { registerBrainCardListener, scheduleBrainCard, sendBrainCard } from '../brainCard';

const fetchMock = jest.fn();

describe('brain card', () => {
  beforeEach(() => {
    flags.brainIngestEnabled = true;
    flags.clawEnabled = true;
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, text: async () => '' });
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
  });

  it('registers on the inbox only when asked, and only once', () => {
    expect(mockOnInboxChanged).not.toHaveBeenCalled();
    registerBrainCardListener();
    registerBrainCardListener();
    expect(mockOnInboxChanged).toHaveBeenCalledTimes(1);
    expect(inboxListener).toBeDefined();
  });

  it("sends the person's counts to claw-auth, signed as Spaces", async () => {
    await sendBrainCard('su-1', 'ws-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://claw-auth.test/claw/api/v1/internal/brain-card');
    expect(init.headers['x-service-assertion']).toBe('xyne-claw-auth POST /claw/api/v1/internal/brain-card');
    expect(JSON.parse(init.body)).toMatchObject({ spacesUserId: 'su-1', workspaceId: 'ws-1', calls: 3, files: 2, waitingNames: ['notes.md'] });
  });

  it('does nothing with brain ingestion or Claw off', async () => {
    flags.brainIngestEnabled = false;
    await sendBrainCard('su-1', 'ws-1');
    flags.brainIngestEnabled = true;
    flags.clawEnabled = false;
    await sendBrainCard('su-1', 'ws-1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('logs a failure and never throws it', async () => {
    fetchMock.mockRejectedValue(new Error('down'));
    await expect(sendBrainCard('su-1', 'ws-1')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it("sends one card for a burst of changes to one person's inbox", async () => {
    registerBrainCardListener();
    jest.useFakeTimers();
    try {
      scheduleBrainCard('su-1', 'ws-1');
      scheduleBrainCard('su-1', 'ws-1');
      await inboxListener!('su-1', 'ws-1');
      expect(fetchMock).not.toHaveBeenCalled();
      jest.advanceTimersByTime(2_000);
    } finally {
      jest.useRealTimers();
    }
    await new Promise((r) => setImmediate(r));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
