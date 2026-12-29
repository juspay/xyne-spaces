import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockRefetch = jest.fn();
let mockImage: { uri: string | null; isLoading: boolean; error: Error | null };

jest.mock('@/src/hooks/useMtlsImage', () => ({
  useMtlsImage: () => ({ ...mockImage, refetch: mockRefetch }),
}));
jest.mock('@/src/hooks/useMtlsAttachmentFile', () => ({}));
jest.mock('@/src/hooks/useMtlsThumbnail', () => ({}));
jest.mock('@/src/components/attachments-viewer/utils/saveAttachment', () => ({}));
jest.mock('@/src/components/attachments-viewer/utils/openInDeviceViewer', () => ({}));
jest.mock('@/src/components/attachments-viewer/pages/external-html-viewer', () => ({}));
jest.mock('@/src/components/chat/message/message-attachments.utils', () => ({}));
jest.mock('@/src/theme/useBubbleAccent', () => ({}));
jest.mock('expo-audio', () => ({}));
jest.mock('expo-image', () => ({ Image: 'ExpoImage' }));
jest.mock('react-native-gesture-handler', () => ({
  ...jest.requireActual<typeof import('react-native-gesture-handler')>(
    'react-native-gesture-handler',
  ),
  GestureDetector: ({ children }: { children: unknown }) => children,
}));
jest.mock('react-native-reanimated', () => {
  const { View } = require('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    default: { View, createAnimatedComponent: (component: unknown) => component },
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: () => ({}),
  };
});
jest.mock('react-native-webview', () => 'WebView');
jest.mock('react-native-file-viewer', () => ({}));

import { ImagePage } from '@/src/components/attachments-viewer/pages/image-page';

const open = (image: Partial<typeof mockImage>): void => {
  mockImage = { uri: null, isLoading: false, error: null, ...image };
  render(<ImagePage attachment={{ id: 'a' } as never} />);
};
const picture = () => screen.UNSAFE_queryByType('ExpoImage' as never);

describe('picture page', () => {
  it('says why a picture did not load, and tries again', () => {
    open({ error: new Error('Failed to fetch file: 500') });
    expect(screen.getByText('Failed to fetch file: 500')).toBeTruthy();
    fireEvent.press(screen.getByText('Try again'));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('keeps showing the saved picture when only its refresh failed', () => {
    open({ uri: 'file:///a.jpg', error: new Error('offline') });
    expect(picture()).toBeTruthy();
    expect(screen.queryByText('Preview failed')).toBeNull();
  });

  it('says so when the phone cannot read the picture', () => {
    open({ uri: 'file:///a.jpg' });
    fireEvent(picture()!, 'error');
    expect(screen.getByText(/can’t be shown here/)).toBeTruthy();
    expect(screen.queryByText('Try again')).toBeNull();
  });
});
