import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import CommunityJoinScreen from '@/app/(protected)/community-join';
import {
  getPendingCommunityWorkspace,
  setPendingCommunityWorkspace,
} from '@/src/services/communityIntent';

const mockJoin = jest.fn<(id: string) => Promise<{ kind: string }>>();
const mockReplace = jest.fn();
const mockRouter = { replace: mockReplace };

jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('uniwind', () => ({ useCSSVariable: () => '#000000' }));
jest.mock('@/src/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { workspaceId: 'mine' }, joinCommunityAndSwitch: mockJoin }),
}));
jest.mock('@/src/services/CommunityServices', () => ({
  listCommunityWorkspaces: async () => [{ workspaces: [{ id: 'other', name: 'Open Source' }] }],
  flattenCommunityWorkspaces: (list: { workspaces: unknown[] }[]) =>
    list.flatMap(({ workspaces }) => workspaces),
}));

const openInvite = async (workspaceId: string): Promise<void> => {
  setPendingCommunityWorkspace(workspaceId);
  await render(
    <QueryClientProvider client={new QueryClient()}>
      <CommunityJoinScreen />
    </QueryClientProvider>,
  );
};

describe('community invite link', () => {
  beforeEach(() => {
    mockJoin.mockResolvedValue({ kind: 'joined' });
  });

  it('names the community and joins only after a tap', async () => {
    await openInvite('other');
    expect(await screen.findByText('Join Open Source?')).toBeTruthy();
    expect(mockJoin).not.toHaveBeenCalled();

    await act(async () => fireEvent.press(screen.getByText('Join')));
    expect(mockJoin).toHaveBeenCalledWith('other');
    expect(mockReplace).toHaveBeenCalledWith('/(protected)');
  });

  it('goes home without joining on Not now', async () => {
    await openInvite('other');
    await act(async () => fireEvent.press(await screen.findByText('Not now')));

    expect(mockJoin).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/(protected)');
  });

  it('does not ask again after the user goes back', async () => {
    await openInvite('other');
    expect(await screen.findByText('Join Open Source?')).toBeTruthy();

    expect(getPendingCommunityWorkspace()).toBeNull();
  });

  it('asks nothing for the community that is already open', async () => {
    await openInvite('mine');

    expect(mockReplace).toHaveBeenCalledWith('/(protected)');
    expect(mockJoin).not.toHaveBeenCalled();
  });
});
