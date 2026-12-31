import { beforeEach, expect, it, jest } from '@jest/globals';
import { Alert, AppState } from 'react-native';

import {
  clearPendingCommunityWorkspace,
  confirmPendingCommunityWorkspace,
  getPendingCommunityWorkspace,
  setPendingCommunityWorkspace,
} from '@/src/services/communityIntent';
import { deleteKeys } from '@/src/services/localStorage';

const alert = jest.spyOn(Alert, 'alert');
const answerWith = (label: string): void => {
  alert.mockImplementation((_title, _message, buttons) => {
    buttons?.find(({ text }) => text === label)?.onPress?.();
  });
};

beforeEach(() => {
  AppState.currentState = 'active';
  clearPendingCommunityWorkspace();
  alert.mockReset();
});

it('joins a community from a link only after Join, and asks once', async () => {
  answerWith('Join');
  setPendingCommunityWorkspace('c1', 'Open Source', true);

  expect((await confirmPendingCommunityWorkspace())?.id).toBe('c1');
  expect(alert.mock.calls[0]?.[0]).toBe('Join Open Source?');
  expect((await confirmPendingCommunityWorkspace())?.id).toBe('c1');
  expect(alert).toHaveBeenCalledTimes(1);
});

it('drops a community from a link on Not now', async () => {
  answerWith('Not now');
  setPendingCommunityWorkspace('c1', null, true);

  expect(await confirmPendingCommunityWorkspace()).toBeNull();
  expect(alert.mock.calls[0]?.[0]).toBe('Join this community?');
  expect(getPendingCommunityWorkspace()).toBeNull();
});

it('does not ask about a community chosen in the app, also after a link', async () => {
  setPendingCommunityWorkspace('c1', null, true);
  setPendingCommunityWorkspace('c2', 'Chosen');

  expect((await confirmPendingCommunityWorkspace())?.id).toBe('c2');
  expect(alert).not.toHaveBeenCalled();
});

it('waits for the app to be open before asking', async () => {
  answerWith('Join');
  AppState.currentState = 'background';
  const remove = jest.fn();
  const listen = jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove } as never);
  setPendingCommunityWorkspace('c1', null, true);

  const confirmed = confirmPendingCommunityWorkspace();
  const onChange = listen.mock.calls[0]?.[1] as (state: string) => void;
  onChange('inactive');
  await Promise.resolve();
  expect(alert).not.toHaveBeenCalled();
  onChange('active');

  expect((await confirmed)?.id).toBe('c1');
  expect(remove).toHaveBeenCalledTimes(1);
});

it('sends nothing when the question goes away without an answer', async () => {
  alert.mockImplementation((_title, _message, _buttons, options) => options?.onDismiss?.());
  setPendingCommunityWorkspace('c1', null, true);
  expect(await confirmPendingCommunityWorkspace()).toBeNull();
});

it('asks again when another invite was opened during the question', async () => {
  setPendingCommunityWorkspace('c1', 'First', true);
  alert.mockImplementationOnce((_title, _message, buttons) => {
    setPendingCommunityWorkspace('c2', 'Second', true);
    buttons?.find(({ text }) => text === 'Join')?.onPress?.();
  });
  alert.mockImplementationOnce((_title, _message, buttons) => {
    buttons?.find(({ text }) => text === 'Not now')?.onPress?.();
  });

  expect(await confirmPendingCommunityWorkspace()).toBeNull();
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Join First?', 'Join Second?']);
});

it('asks about an invite saved by an older version', async () => {
  answerWith('Not now');
  setPendingCommunityWorkspace('c1');
  deleteKeys(['pending_community_from_link']);
  expect(await confirmPendingCommunityWorkspace()).toBeNull();
  expect(alert).toHaveBeenCalledTimes(1);
});

it('asks nothing without a pending community', async () => {
  expect(await confirmPendingCommunityWorkspace()).toBeNull();
  expect(alert).not.toHaveBeenCalled();
});
