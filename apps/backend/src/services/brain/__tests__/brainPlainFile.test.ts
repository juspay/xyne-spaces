const mockConfig = { enc: { enableDbEncryption: false, enableStorageEncryption: false }, vespa: {} };
const mockRead = jest.fn();
const mockExtract = jest.fn();

jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/database/client', () => ({ db: { messageAttachment: { findFirst: jest.fn(async () => ({ url: 'k1' })) } } }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('@/services/storage', () => ({ getStorageService: () => ({ getFileBuffer: mockRead }) }));
jest.mock('@/services/storage/safeStorageService', () => ({ SafeStorageService: class {} }));
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: () => ({ extractFile: mockExtract }) }));
jest.mock('@/services/encryption/transformForRecipient', () => ({ indexesBehindEncryption: () => false }));
jest.mock('@/services/indexing/orchestratorClient', () => ({}));
jest.mock('@/vespa/client', () => ({ VESPA_NAMESPACE: 'ns' }));
jest.mock('@/vespa/indexText', () => ({ textForIndex: (text: unknown) => text }));
jest.mock('@/vespa/src/types', () => ({ SubApp: {} }));
jest.mock('@/queues/vespaQueue', () => ({ vespaQueue: {} }));
jest.mock('../brainCollection', () => ({}));
jest.mock('../brainInbox', () => ({}));
jest.mock('../brainPageRow', () => ({}));
jest.mock('../brainSourceLookup', () => ({}));

import { extractItem } from '../brainIndexer';

const read = () => extractItem({ id: 'i1', name: 'notes.md' }, 'ws-1', 'brain-source');

describe('a Brain file stored without encryption', () => {
  beforeEach(() => {
    Object.assign(mockConfig.enc, { enableDbEncryption: false, enableStorageEncryption: false });
    mockRead.mockResolvedValue(Buffer.from('# Rollout\n\nWe ship on Friday.\n'));
  });

  it('is read here only when nothing is encrypted', async () => {
    expect((await read()).chunks.length).toBeGreaterThan(0);
  });

  it.each(['enableDbEncryption', 'enableStorageEncryption'] as const)('is refused, its text in no message, with %s on', async (flag) => {
    mockConfig.enc[flag] = true;
    const error = await read().then(() => null, (e: Error) => e);
    expect(error?.message).toMatch(/item i1 is not encrypted/);
    expect(error?.message).not.toMatch(/Friday/);
  });
});
