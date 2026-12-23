import { beforeEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({
  decryptField: vi.fn(),
  fetchTransitServerKeys: vi.fn(),
  isCiphertextValue: (value: unknown) => typeof value === 'string' && value.startsWith('ENC:v1|'),
  // The placeholder rewrite has its own tests (packages/transform); here text has no token.
  stripDlpTokens: (text: string) => text,
  TransitKeyring: class TransitKeyring {
    constructor(readonly pair: unknown) {}
  },
}));
const encryption = vi.hoisted(() => ({ ready: true, keyring: { open: true } as unknown }));
const store = vi.hoisted(() => ({ getOrCreate: vi.fn() }));
const log = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock('@xyne/shared', () => shared);
vi.mock('../machines/encryptionMachine', () => ({
  getEncryptionState: () => ({ keyring: encryption.keyring }),
  isEncryptionReady: () => encryption.ready,
}));
vi.mock('./transitKeyStore', () => ({ transitKeyStore: store }));
vi.mock('../utils/logger', () => ({ logger: log }));

const PREVIEW = 'ENC:v1|tk-1|aaaa';

async function load(): Promise<typeof import('./notificationPreview')> {
  vi.resetModules();
  return import('./notificationPreview');
}

beforeEach(() => {
  vi.clearAllMocks();
  encryption.ready = true;
  encryption.keyring = { open: true };
  shared.fetchTransitServerKeys.mockResolvedValue({ current: 1, keys: [] });
  store.getOrCreate.mockImplementation((scope: string) =>
    Promise.resolve({ publicKey: `pair-${scope}` }),
  );
});

describe('notificationMessage', () => {
  it('shows the readable message when there is no preview', async () => {
    const { notificationMessage } = await load();
    await expect(notificationMessage({ message: 'Asha: Sent a message' })).resolves.toBe(
      'Asha: Sent a message',
    );
    expect(shared.decryptField).not.toHaveBeenCalled();
  });

  it('shows the preview opened with the open workspace key, the sender in front outside a DM', async () => {
    shared.decryptField.mockResolvedValue('hello team');
    const { notificationMessage } = await load();
    const channel = {
      message: 'Asha: Sent a message',
      preview: PREVIEW,
      workspaceId: 'w1',
      data: { senderName: 'Asha' },
    };
    await expect(notificationMessage(channel)).resolves.toBe('Asha: hello team');
    await expect(
      notificationMessage({ ...channel, data: { senderName: 'Asha', scopeType: 'DM' } }),
    ).resolves.toBe('hello team');
    expect(store.getOrCreate).not.toHaveBeenCalled();
  });

  it("opens another workspace's notification with that workspace's key pair", async () => {
    shared.decryptField.mockImplementation(
      (_preview: string, keyring: { pair?: { publicKey: string } }) =>
        keyring.pair?.publicKey === 'pair-w2'
          ? Promise.resolve('from w2')
          : Promise.reject(new Error('wrong key')),
    );
    const { notificationMessage } = await load();
    const other = {
      message: 'Sent a message',
      preview: PREVIEW,
      workspaceId: 'w2',
      data: { scopeType: 'DM' },
    };
    await expect(notificationMessage(other)).resolves.toBe('from w2');
    await expect(notificationMessage(other)).resolves.toBe('from w2');
    expect(store.getOrCreate).toHaveBeenCalledTimes(1);
    expect(store.getOrCreate).toHaveBeenCalledWith('w2');
  });

  it('falls back to the readable message when no key opens the preview', async () => {
    shared.decryptField.mockRejectedValue(new Error('wrong key'));
    const { notificationMessage } = await load();
    await expect(
      notificationMessage({ message: 'Sent a message', preview: PREVIEW, workspaceId: 'w2' }),
    ).resolves.toBe('Sent a message');
    await expect(
      notificationMessage({ message: 'Sent a message', preview: PREVIEW }),
    ).resolves.toBe('Sent a message');
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('falls back when encryption is not ready, and shows a preview the server sent as text', async () => {
    encryption.ready = false;
    const { notificationMessage } = await load();
    await expect(
      notificationMessage({ message: 'Sent a message', preview: PREVIEW, workspaceId: 'w1' }),
    ).resolves.toBe('Sent a message');
    await expect(
      notificationMessage({
        message: 'Sent a message',
        preview: 'plain text',
        data: { scopeType: 'DM' },
      }),
    ).resolves.toBe('plain text');
    expect(shared.decryptField).not.toHaveBeenCalled();
  });
});
