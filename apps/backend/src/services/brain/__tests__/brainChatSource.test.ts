const mockItems = { findFirst: jest.fn() };
const mockEnsure = jest.fn();
const mockStore = jest.fn();
const mockCreateFileItem = jest.fn();
const mockAddJob = jest.fn();

jest.mock('@xyne/shared', () => ({ IngestionStatus: { PENDING: 'PENDING' } }));
jest.mock('@/database/client', () => ({ db: { collectionItem: mockItems } }));
jest.mock('@/database/repositories', () => ({ repositories: {} }));
jest.mock('@/database/repositories/collectionRepository', () => ({
  CollectionRepository: jest.fn().mockImplementation(() => ({ createFileItem: mockCreateFileItem, createItemVersion: jest.fn() })),
}));
jest.mock('@/bypassAcl/brainServices', () => ({ ensureBrainCollection: mockEnsure }));
jest.mock('@/services/encryption/sealedFile', () => ({ storeSealedTextFile: mockStore }));
jest.mock('@/queues/vespaQueue', () => ({ vespaQueue: { addJob: mockAddJob } }));
jest.mock('@/services/callShareService', () => ({ callShareService: {} }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('../brainInbox', () => ({}));
jest.mock('../brainBuildLock', () => ({}));
jest.mock('../brainCardStatus', () => ({}));
jest.mock('../brainPageRow', () => ({}));
jest.mock('../brainPageIds', () => ({ pageFileName: jest.fn(), pageIdOf: jest.fn() }));
jest.mock('../brainSourceLookup', () => ({}));

import { sourceIdOf } from '@xyne/brain-core';
import { UnreadableString } from '@xyne/spec/core/unreadable-string';
import { BrainWriteError, writeChatSource } from '../brainWrites';

const sealed = UnreadableString.make('ENC:v1|dek-ws1|sealed-note');
const fileName = '2026-12-23 chat-0123abcd.md';

beforeEach(() => {
  jest.clearAllMocks();
  mockEnsure.mockResolvedValue({ root: { id: 'root' }, byPath: { 'sources/chats': 'chats-folder', 'sources/uploads': 'uploads-folder' } });
  mockStore.mockResolvedValue({ path: 'gcs/key', size: 120 });
  mockCreateFileItem.mockResolvedValue({ fileId: 'f1', versionNumber: 1 });
});

describe('writeChatSource', () => {
  it('stores the sealed note in sources/chats and queues its file job', async () => {
    mockItems.findFirst.mockResolvedValue(null);
    await expect(writeChatSource({ userId: 'u1', workspaceId: 'w1', fileName, markdown: sealed })).resolves.toEqual({
      sourceId: sourceIdOf('f1', 1),
      fileId: 'f1',
      created: true,
    });
    expect(mockStore).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'w1', value: sealed, fileName, folderId: 'chats-folder' }));
    expect(mockCreateFileItem).toHaveBeenCalledWith(expect.objectContaining({ collectionId: 'chats-folder', name: fileName, ownerId: 'u1' }));
    expect(mockAddJob).toHaveBeenCalledWith(expect.objectContaining({ docId: 'f1', jobType: 'feed', workspaceId: 'w1' }));
  });

  it('keeps the note already there when the same note is saved again', async () => {
    mockItems.findFirst.mockResolvedValue({ id: 'i1', fileId: 'f1', versionNumber: 1 });
    await expect(writeChatSource({ userId: 'u1', workspaceId: 'w1', fileName, markdown: sealed })).resolves.toEqual({
      sourceId: sourceIdOf('f1', 1),
      fileId: 'f1',
      created: false,
    });
    expect(mockStore).not.toHaveBeenCalled();
    expect(mockAddJob).not.toHaveBeenCalled();
  });

  it('refuses a file name that is not the date and a code', async () => {
    for (const bad of ['Checkout retries.md', '2026-12-23 chat-0123abcd.txt', '../2026-12-23 chat-0123abcd.md']) {
      await expect(writeChatSource({ userId: 'u1', workspaceId: 'w1', fileName: bad, markdown: sealed })).rejects.toBeInstanceOf(BrainWriteError);
    }
    expect(mockEnsure).not.toHaveBeenCalled();
    expect(mockStore).not.toHaveBeenCalled();
  });
});
