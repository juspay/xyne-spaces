/**
 * Approving an AI action is consent to all of it: Approve stays off until the whole call has been
 * on screen, and the exact tool name is shown beside the readable label.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('lucide-react-native', () => {
  const React = require('react') as typeof import('react');
  const { Text } = require('react-native') as typeof import('react-native');
  const icon = (): ReturnType<typeof React.createElement> => React.createElement(Text, null, '');
  return { Check: icon, Shield: icon, X: icon };
});
jest.mock('uniwind', () => ({ useCSSVariable: () => '#000' }));
jest.mock('@/src/utils/haptics', () => ({ haptics: { buttonTap: async () => undefined } }));

import { PendingActions } from '@/src/features/xyne-ai/components/PendingActions';
import type { PendingAction } from '@/src/features/xyne-ai/api/xyneAIEvents';

const action = {
  id: 'a1',
  tool: 'github__delete_repository',
  serverType: 'github',
  params: { repo: 'org/app' },
} as unknown as PendingAction;

const approve = () => screen.getByRole('button', { name: 'Approve' });
const isApproveOff = (): boolean | undefined =>
  (approve().props as { accessibilityState?: { disabled?: boolean } }).accessibilityState?.disabled;
const sizeParams = (height: number): void => {
  const scroll = screen.UNSAFE_getByType(require('react-native').ScrollView);
  fireEvent(scroll, 'contentSizeChange', 300, height);
};

describe('AI action approval', () => {
  it('keeps Approve off for a long action until "Show all" has been pressed', () => {
    const onRespond = jest
      .fn<(action: PendingAction, approved: boolean) => Promise<void>>()
      .mockResolvedValue(undefined);
    render(<PendingActions actions={[action]} onRespond={onRespond} />);
    expect(screen.getByText('github__delete_repository')).toBeTruthy();

    sizeParams(900);
    expect(isApproveOff()).toBe(true);
    fireEvent.press(approve());
    expect(onRespond).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText('Show all'));
    expect(isApproveOff()).toBe(false);
    fireEvent.press(approve());
    expect(onRespond.mock.calls).toEqual([[action, true]]);
  });

  it('allows Approve once a short action is measured and fits', () => {
    render(<PendingActions actions={[action]} onRespond={async () => undefined} />);
    expect(isApproveOff()).toBe(true);
    sizeParams(40);
    expect(isApproveOff()).toBe(false);
  });

  it('lets Decline work at once', () => {
    const onRespond = jest
      .fn<(action: PendingAction, approved: boolean) => Promise<void>>()
      .mockResolvedValue(undefined);
    render(<PendingActions actions={[action]} onRespond={onRespond} />);
    fireEvent.press(screen.getByRole('button', { name: 'Decline' }));
    expect(onRespond.mock.calls).toEqual([[action, false]]);
  });
});
