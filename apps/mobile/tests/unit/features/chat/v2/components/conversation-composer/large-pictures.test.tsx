import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockCachedFiles = new Set<string>();
const mockDownload = jest.fn(async ({ localPath }: { url: string; localPath: string }) => {
  mockCachedFiles.add(localPath);
  return localPath;
});
const mockOpenViewer = jest.fn();
let mockSize: number | undefined;

jest.mock('expo-file-system', () => {
  class File {
    uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join('/');
    }
    get exists(): boolean {
      return mockCachedFiles.has(this.uri);
    }
    get size(): number {
      return this.exists ? 1000 : 0;
    }
  }
  return { File, Directory: File, Paths: { cache: 'file:///cache' } };
});
jest.mock('@/src/hooks/useMtlsAttachmentFile', () => {
  const { File } = require('expo-file-system') as { File: new (...parts: string[]) => unknown };
  return {
    pictureCacheFile: (kind: string, id: string) => new File('file:///cache', kind, `${id}.jpg`),
  };
});
jest.mock('@/src/config', () => ({ API_BASE_URL: 'https://api.test' }));
jest.mock('@/src/utils/mtlsDiskCache', () => ({
  cacheMtlsRemoteFile: (options: { url: string; localPath: string }) => mockDownload(options),
  isAttachmentNotReadyError: () => false,
  isPermanentDownloadMiss: () => false,
}));
jest.mock('@/src/services/authSessionLifecycle', () => ({ getAuthSessionGeneration: () => 1 }));
jest.mock('@/src/features/chat/chatOpenProfiler', () => ({
  chatOpenProfiler: { count: () => {} },
}));
jest.mock('@/src/hooks/useMtlsThumbnail', () => ({
  useMtlsThumbnail: () => ({ uri: null, error: null }),
}));
jest.mock('@/src/components/attachments-viewer/utils/openAttachmentsViewer', () => ({
  openAttachmentsViewer: () => mockOpenViewer(),
}));
jest.mock('@/src/components/chat/file-attachment-card', () => ({ FileAttachmentCard: () => null }));
jest.mock('@/src/components/chat/message/message-attachments.utils', () => ({
  formatFileSize: (bytes: number) => `${bytes / 1024 / 1024} MB`,
}));
jest.mock('@/src/components/attachments-viewer/utils/file-viewer', () => ({
  getAttachmentMediaKind: () => 'image',
}));
jest.mock('@/src/utils/activeAttachments', () => ({ activeAttachmentsOf: (all: unknown) => all }));
jest.mock('expo-router', () => ({ useRouter: () => ({}) }));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Image: ({ source }: { source: { uri: string } }) => (
      <View testID='picture' accessibilityLabel={source.uri} />
    ),
  };
});
jest.mock('uniwind', () => ({ useCSSVariable: () => '#111' }));
jest.mock(
  '@/src/features/chat/v2/components/conversation-composer/conversation-composer-context',
  () => ({
    useConversationComposer: () => ({
      allowMediaHydration: true,
      item: {
        conversationId: 'conversation-1',
        initialMessageAttachments: [{ id: mockPictureId, mimetype: 'image/png', size: mockSize }],
      },
    }),
  }),
);

import { Attachments } from '@/src/features/chat/v2/components/conversation-composer/conversation-composer-attachments';

let mockPictureId = '';
let pictureCount = 0;
const MB = 1024 * 1024;

describe('pictures in a message', () => {
  beforeEach(() => {
    mockPictureId = `picture-${++pictureCount}`;
    mockCachedFiles.clear();
  });

  it.each([12 * MB, undefined])('loads a picture of size %p by itself', async size => {
    mockSize = size;
    render(<Attachments />);
    await waitFor(() => expect(screen.getByTestId('picture')).toBeTruthy());
  });

  it('shows the size of a very large picture and loads it once tapped', async () => {
    mockSize = 400 * MB;
    render(<Attachments />);
    await act(async () => {});
    expect(mockDownload).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText('400 MB'));
    expect(mockOpenViewer).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('picture')).toBeTruthy());
    expect(mockDownload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('400 MB')).toBeNull();
  });

  it('shows a very large picture the member has just sent', async () => {
    mockSize = 400 * MB;
    mockCachedFiles.add(`file:///cache/images/${mockPictureId}.jpg`);
    render(<Attachments />);
    await act(async () => {});
    expect(screen.getByTestId('picture')).toBeTruthy();
    expect(mockDownload).not.toHaveBeenCalled();
  });
});
