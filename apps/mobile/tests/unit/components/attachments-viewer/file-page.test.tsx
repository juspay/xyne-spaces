import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

let mockText: string | null = '';

jest.mock('@/src/hooks/useMtlsAttachmentFile', () => ({
  useMtlsAttachmentFile: () => ({
    uri: 'file:///a',
    text: mockText,
    isLoading: false,
    error: null,
    refetch: () => {},
  }),
}));
jest.mock('@/src/hooks/useMtlsThumbnail', () => ({ useMtlsThumbnail: () => ({}) }));
jest.mock('@/src/components/attachments-viewer/utils/saveAttachment', () => ({}));
jest.mock('@/src/components/attachments-viewer/utils/openInDeviceViewer', () => ({}));
jest.mock('@/src/components/attachments-viewer/pages/external-html-viewer', () => ({}));
jest.mock('@/src/components/chat/message/message-attachments.utils', () => ({
  formatFileSize: () => '2 MB',
}));
jest.mock('@/src/theme/useBubbleAccent', () => ({ useBubbleAccent: () => ({}) }));
jest.mock('expo-audio', () => ({}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-webview', () => 'WebView');
jest.mock('react-native-file-viewer', () => ({}));

import { FilePage } from '@/src/components/attachments-viewer/pages/file-page';

const open = (originalFilename: string, text: string | null): void => {
  mockText = text;
  const attachment = { id: 'a', mimetype: '', originalFilename, size: 1 };
  render(<FilePage attachment={attachment as never} />);
};

describe('text and CSV previews', () => {
  beforeEach(() => {
    mockText = '';
  });

  it('shows a small CSV whole', () => {
    open('a.csv', 'name,age\nAda,36');
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  it('stops a big CSV at its limits and says so', () => {
    open('a.csv', Array.from({ length: 2000 }, () => 'x,'.repeat(99) + 'x').join('\n'));
    expect(screen.getAllByText('x')).toHaveLength(5000);
    expect(screen.getByText(/first 100 of 2000 rows and 50 of 100 columns/)).toBeTruthy();
  });

  it('draws only the first lines of a long text, and keeps all of a long line', () => {
    open('a.txt', `${'a'.repeat(4500)}\n${'line\n'.repeat(20_000)}`);
    expect(screen.getAllByText(/^a+$/).map(node => node.props['children'].length)).toEqual([
      2000, 2000, 500,
    ]);
    expect(screen.getAllByText('line').length).toBeLessThan(100);
  });

  it('offers another app for a file too big to read', () => {
    open('a.log', null);
    expect(screen.getByText(/too large to preview/)).toBeTruthy();
  });
});
