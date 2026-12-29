import { expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { LinkPreviewThumbnail } from '@/src/components/chat/link-preview-thumbnail';

const mockImage = jest.fn<(props: { source: { uri: string } }) => null>(() => null);
jest.mock('expo-image', () => ({
  Image: (props: { source: { uri: string } }) => mockImage(props),
}));

const show = (uri: string | null): void => {
  render(<LinkPreviewThumbnail uri={uri} isVideo={false} iconColor='#111' />);
};

it('loads the picture only after a tap, and then keeps showing it', () => {
  show('https://site.test/a.png');
  expect(mockImage).not.toHaveBeenCalled();

  fireEvent.press(screen.getByLabelText('Load picture'));
  expect(mockImage.mock.calls.at(-1)?.[0].source.uri).toBe('https://site.test/a.png');

  screen.unmount();
  show('https://site.test/a.png');
  expect(screen.queryByLabelText('Load picture')).toBeNull();
  show('https://site.test/b.png');
  expect(screen.getByLabelText('Load picture')).toBeTruthy();
});

it('offers nothing to load when the page has no picture', () => {
  show(null);
  expect(screen.queryByLabelText('Load picture')).toBeNull();
});
