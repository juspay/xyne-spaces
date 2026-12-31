/**
 * A sender's picture still downloading at sign-out must not stay on the phone: when it lands,
 * the file is deleted and nothing is returned.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockDeleted: string[] = [];
const mockOnDisk = new Set<string>();
let mockFinishDownload: (() => void) | null = null;

jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = parts.map(part => (typeof part === 'string' ? part : part.uri)).join('/');
    }
    create(): void {}
  }
  class File {
    uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = parts.map(part => (typeof part === 'string' ? part : part.uri)).join('/');
    }
    get exists(): boolean {
      return mockOnDisk.has(this.uri);
    }
    delete(): void {
      mockOnDisk.delete(this.uri);
      mockDeleted.push(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: 'cache' } };
});

jest.mock('@/src/components/ui/avatar/avatar.utils', () => ({
  isHttpUrl: (value: string) => /^https?:/.test(value),
  resolveProfilePictureRequestUrl: (userId: string, path: string) => `/pictures/${userId}/${path}`,
  sanitizeCacheKey: (key: string) => key.replace(/[^a-z0-9]/gi, '_'),
}));

jest.mock('@/src/utils/mtlsDiskCache', () => ({
  deleteCacheDirectory: jest.fn(),
  cacheMtlsRemoteFileByType: ({ baseName }: { baseName: string }) =>
    new Promise(resolve => {
      mockFinishDownload = (): void => {
        const uri = `cache/lotus-notification-avatars/${baseName}.jpg`;
        mockOnDisk.add(uri);
        resolve({ uri, extension: 'jpg' });
      };
    }),
}));

import {
  clearNotificationAvatarCache,
  resolveNotificationAvatarUri,
} from '@/src/notifications/display/resolveNotificationAvatar';

beforeEach(() => {
  mockDeleted.length = 0;
  mockOnDisk.clear();
  mockFinishDownload = null;
});

describe('notification avatars at sign-out', () => {
  it('keeps a picture downloaded while signed in', async () => {
    const pending = resolveNotificationAvatarUri('u1', 'pic.jpg');
    await Promise.resolve();
    mockFinishDownload!();
    await expect(pending).resolves.toBe('cache/lotus-notification-avatars/u1_pic_jpg.jpg');
    expect(mockDeleted).toEqual([]);
  });

  it('deletes a picture that finishes downloading after sign-out', async () => {
    const pending = resolveNotificationAvatarUri('u2', 'pic.jpg');
    await Promise.resolve();
    clearNotificationAvatarCache();
    mockFinishDownload!();

    await expect(pending).resolves.toBeUndefined();
    expect(mockDeleted).toEqual(['cache/lotus-notification-avatars/u2_pic_jpg.jpg']);
    expect(mockOnDisk.size).toBe(0);
  });
});
