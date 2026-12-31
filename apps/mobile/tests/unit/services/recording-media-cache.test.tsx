import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockDeleteAsync = jest.fn((_uri: string, _options?: unknown): Promise<void> =>
  Promise.resolve(),
);
const mockReadDirectoryAsync = jest.fn((_uri: string): Promise<string[]> => Promise.resolve([]));

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  deleteAsync: (uri: string, options?: unknown) => mockDeleteAsync(uri, options),
  readDirectoryAsync: (uri: string) => mockReadDirectoryAsync(uri),
}));

import {
  clearRecordingMediaCache,
  deleteCachedRecordingMedia,
} from '@/src/services/recordingMediaCache';

function deleted(): string[] {
  return mockDeleteAsync.mock.calls.map(([uri]) => uri).sort();
}

describe('recording media cache', () => {
  beforeEach(() => {
    mockDeleteAsync.mockClear();
    mockReadDirectoryAsync.mockReset();
    mockReadDirectoryAsync.mockResolvedValue([]);
  });

  it('removes only the deleted recording’s files', async () => {
    mockReadDirectoryAsync.mockResolvedValue([
      'call%201-rec1.m4a',
      'call%201-rec2.mp4',
      'other-rec.m4a',
    ]);

    await deleteCachedRecordingMedia('call 1');

    expect(deleted()).toEqual([
      'file:///cache/call-recordings/call%201-rec1.m4a',
      'file:///cache/call-recordings/call%201-rec2.mp4',
      'file:///cache/recordings/call%201.m4a',
      'file:///cache/recordings/call%201.mp4',
    ]);
  });

  it('still clears the list’s files when the call folder is missing', async () => {
    mockReadDirectoryAsync.mockRejectedValue(new Error('no such directory'));

    await deleteCachedRecordingMedia('c1');

    expect(deleted()).toEqual([
      'file:///cache/recordings/c1.m4a',
      'file:///cache/recordings/c1.mp4',
    ]);
  });

  it('empties both folders on sign-out, even if a delete fails', async () => {
    mockDeleteAsync.mockRejectedValueOnce(new Error('busy'));

    await expect(clearRecordingMediaCache()).resolves.toBeUndefined();

    expect(deleted()).toEqual(['file:///cache/call-recordings', 'file:///cache/recordings']);
  });
});
