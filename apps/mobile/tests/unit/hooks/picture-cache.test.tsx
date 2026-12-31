import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockStorage = new Map<string, string>();
const mockGetString = jest.fn((key: string) => mockStorage.get(key) ?? null);
const mockFolders = new Set<string>();
const mockOpened = new Map<string, string[]>();
const mockDeleteAsync = jest.fn((_uri: string): Promise<void> => Promise.resolve());
const mockMultiRemove = jest.fn((_keys: string[]): Promise<void> => Promise.resolve());
let mockWorkspaceId: string | null;
let mockGeneration = 0;

jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache/' },
  File: function File(uri: string) {
    return { uri };
  },
  Directory: class Directory {
    exists: boolean;
    root: string;
    constructor(root: string, name?: string) {
      this.root = root;
      this.exists = name
        ? mockFolders.has(name)
        : [...mockOpened.keys()].some(folder => folder.startsWith(root));
    }
    list(): unknown[] {
      const names = mockOpened.get(this.root);
      if (!names) {
        const inside = [...mockOpened.keys()].filter(folder => folder.startsWith(`${this.root}/`));
        return inside.map(folder => new Directory(folder));
      }
      return names.map(file => ({
        name: file,
        delete: () =>
          mockOpened.set(
            this.root,
            (mockOpened.get(this.root) ?? []).filter(n => n !== file),
          ),
      }));
    }
  },
}));
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  deleteAsync: (uri: string) => mockDeleteAsync(uri),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getAllKeys: () => Promise.resolve(['attachment_cache:a', 'something_else']),
    multiRemove: (keys: string[]) => mockMultiRemove(keys),
  },
}));
jest.mock('@/src/config', () => ({ API_BASE_URL: 'https://api.example' }));
jest.mock('@/src/utils/mtlsDiskCache', () => ({}));
jest.mock('@/src/services/localStorage', () => ({
  getString: (key: string) => mockGetString(key),
  getJson: (key: string) => JSON.parse(mockStorage.get(key) ?? 'null'),
  setJson: (key: string, value: unknown) => void mockStorage.set(key, JSON.stringify(value)),
  deleteKeys: (keys: string[]) => keys.forEach(key => mockStorage.delete(key)),
}));
jest.mock('@/src/services/authSessionLifecycle', () => ({
  getAuthSessionGeneration: () => mockGeneration,
}));
jest.mock('@/src/utils/activeWorkspace', () => ({ getActiveWorkspaceId: () => mockWorkspaceId }));
jest.mock('uuid', () => {
  let count = 0;
  return { v4: () => `11111111-1111-4111-8111-${String((count += 1)).padStart(12, '0')}` };
});

import {
  clearMtlsAttachmentCache,
  deleteOpenedAttachment,
  pictureCacheFile,
  removeUnscopedPictures,
} from '@/src/hooks/useMtlsAttachmentFile';

const pathOf = (id = 'pic'): string | undefined => pictureCacheFile('images', id)?.uri;
const signIn = (userId: string, workspaceId: string): void => {
  mockGeneration += 1;
  mockStorage.set('@lotus_user_id', userId);
  mockWorkspaceId = workspaceId;
};

describe('where pictures are kept', () => {
  beforeEach(() => {
    mockStorage.clear();
    signIn('user-a', 'ws-1');
  });

  it('is by member and workspace, and the same after a restart', () => {
    const before = pathOf();
    expect(before).toMatch(/^file:\/\/\/cache\/pictures\/user-a\/ws-1\/[\w-]+\/images\/pic\.jpg$/);
    mockGeneration += 1;
    expect(pathOf()).toBe(before);
    signIn('user-b', 'ws-2');
    expect(pathOf()).toMatch(/\/pictures\/user-b\/ws-2\//);
  });

  it('is not read from storage again for each picture in a list', () => {
    pathOf('first');
    mockGetString.mockClear();
    pathOf('second');
    pathOf('third');
    expect(mockGetString).not.toHaveBeenCalled();
  });

  it('stays the same while a workspace switch is being asked for', () => {
    const before = pathOf();
    mockWorkspaceId = null;
    expect(pathOf()).toBe(before);
  });

  it('is nowhere for no one, and new after a clean-up', async () => {
    const before = pathOf();
    await clearMtlsAttachmentCache();
    expect(pathOf()).not.toBe(before);
    mockGeneration += 1;
    mockWorkspaceId = null;
    expect(pathOf()).toBeUndefined();
  });
});

describe('an opened file', () => {
  it('is deleted by its attachment, whatever its name or session', async () => {
    signIn('user-a', 'ws-1');
    const nonce = pathOf()?.split('/')[7];
    const sessions = `file:///cache/attachments/user-a/ws-1/${nonce}`;
    const folders = [`${sessions}/g${mockGeneration}`, `${sessions}/g0`];
    for (const folder of folders) mockOpened.set(folder, ['pic-plan.pdf', 'pic2-plan.pdf']);
    deleteOpenedAttachment('pic');
    for (const folder of folders) expect(mockOpened.get(folder)).toEqual(['pic2-plan.pdf']);
    expect(() => deleteOpenedAttachment('../x')).not.toThrow();
  });
});

describe('pictures of older versions', () => {
  it('are removed once', async () => {
    mockFolders.add('images');
    await removeUnscopedPictures();
    expect(mockMultiRemove.mock.calls).toEqual([[['attachment_cache:a']]]);
    expect(mockDeleteAsync.mock.calls).toEqual([['file:///cache/images']]);

    mockFolders.clear();
    await removeUnscopedPictures();
    expect(mockMultiRemove).toHaveBeenCalledTimes(1);
  });
});
