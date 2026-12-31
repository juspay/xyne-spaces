/**
 * A pasted picture is moved out of the system's temporary folder into one that sign-out clears,
 * and when it cannot be, the temporary copy is deleted rather than left behind.
 */
import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockOnDisk = new Set<string>();
let mockMoveFails = false;

jest.mock('expo-file-system', () => {
  const join = (parts: Array<string | { uri: string }>): string =>
    parts.map(part => (typeof part === 'string' ? part : part.uri)).join('/');
  class Directory {
    uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = join(parts);
    }
    create(): void {}
  }
  class File {
    uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = join(parts);
    }
    get name(): string {
      return this.uri.split('/').at(-1)!;
    }
    get exists(): boolean {
      return mockOnDisk.has(this.uri);
    }
    delete(): void {
      mockOnDisk.delete(this.uri);
    }
    moveSync(destination: File): void {
      if (mockMoveFails) throw new Error('move failed');
      mockOnDisk.delete(this.uri);
      mockOnDisk.add(destination.uri);
    }
  }
  return { Directory, File, Paths: { cache: 'cache' } };
});
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: async (uri: string) =>
    mockOnDisk.has(uri) ? { exists: true, size: 10 } : { exists: false },
}));
jest.mock('@/src/components/input-composer/utils/composer-attachments-picker', () => ({
  PASTED_IMAGE_DIRECTORY: 'PastedImages',
}));
jest.mock('@/src/components/input-composer/utils/attachmentPolicy', () => ({
  getAttachmentRejectionReason: () => null,
  assertAttachmentCountWithinLimit: () => undefined,
}));
jest.mock('@/src/components/input-composer/utils/attachments', () => ({
  applyUploadResultsToAttachments: (items: unknown) => items,
  getFirstUploadFailure: () => undefined,
}));

import {
  deletePastedImage,
  pastedImagesToComposerAttachments,
} from '@/src/components/input-composer/utils/pasteComposerAttachments';

const pasted = { uri: 'tmp/ABC.png', type: 'image/png', width: 1, height: 1 };

beforeEach(() => {
  mockOnDisk.clear();
  mockOnDisk.add(pasted.uri);
  mockMoveFails = false;
});

describe('pasted pictures', () => {
  it('are moved into the folder sign-out clears', async () => {
    const [attachment] = await pastedImagesToComposerAttachments([pasted]);
    expect(attachment?.localUri).toBe('cache/PastedImages/ABC.png');
    expect([...mockOnDisk]).toEqual(['cache/PastedImages/ABC.png']);
  });

  it('are deleted by a box that takes no pictures', () => {
    [pasted].forEach(deletePastedImage);
    expect(mockOnDisk.size).toBe(0);
    expect(() => deletePastedImage(pasted)).not.toThrow();
  });

  it('leave nothing behind when they cannot be moved', async () => {
    mockMoveFails = true;
    await expect(pastedImagesToComposerAttachments([pasted])).resolves.toEqual([]);
    expect(mockOnDisk.size).toBe(0);
  });

  it('their folder is one sign-out clears', () => {
    const picker = readFileSync(
      'src/components/input-composer/utils/composer-attachments-picker.ts',
      'utf8',
    );
    expect(picker).toMatch(/PICKED_FILE_DIRECTORIES = \[[^\]]*PASTED_IMAGE_DIRECTORY/);
    expect(picker).toMatch(/clearPickedFiles = \(\): void => PICKED_FILE_DIRECTORIES\.forEach/);
  });
});
