import { beforeEach, expect, it, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';

import { useIsThreadUnreadable } from '@/src/hooks/useJoinableChannel';

type Answer = [unknown, { type: string }];
let mockAnswer: Answer;
let mockPending: { kind: string; conversationId: string }[];
const mockUseQuery = jest.fn((_query: unknown, options: { enabled: boolean }): Answer =>
  options.enabled ? mockAnswer : [undefined, { type: 'unknown' }],
);

jest.mock('@xyne/shared', () => ({ ChannelScopeType: {}, ChannelVisibility: {} }));
jest.mock('@xyne/shared/messages', () => ({ getAllPending: () => mockPending }));
jest.mock('@/src/features/chat/v2/components/chat/chat-list-policy', () => ({
  CHAT_OPEN_SYNC_TIMEOUT_MS: 2_000,
}));
jest.mock('@/src/hooks/useChannels', () => ({}));
jest.mock('@/src/hooks/useQuery', () => ({
  useQuery: (query: unknown, options: { enabled: boolean }) => mockUseQuery(query, options),
}));
jest.mock('@/src/zero/queries', () => ({
  queries: { threadConversationV2: (args: unknown) => args },
}));

const render = (isMissing = true) =>
  renderHook((props: { isMissing: boolean }) => useIsThreadUnreadable('t1', props.isMissing), {
    initialProps: { isMissing },
  });
const wait = (): void => act(() => void jest.advanceTimersByTime(2_000));

beforeEach(() => {
  jest.useFakeTimers();
  mockAnswer = [undefined, { type: 'complete' }];
  mockPending = [];
});

it('is unreadable once the server keeps answering with nothing', () => {
  const { result } = render();
  expect(mockUseQuery).toHaveBeenCalledWith({ conversationId: 't1' }, { enabled: true });
  expect(result.current).toBe(false);
  wait();
  expect(result.current).toBe(true);
});

it.each<[string, Answer]>([
  ['loading or offline', [undefined, { type: 'unknown' }]],
  ['failed', [undefined, { type: 'error' }]],
  ['readable without the membership guess', [{ messages: [] }, { type: 'complete' }]],
])('stays readable when the answer is %s', (_name, answer) => {
  mockAnswer = answer;
  const { result } = render();
  wait();
  expect(result.current).toBe(false);
});

it('stays readable when the thread arrives during the wait', () => {
  const { result, rerender } = render();
  act(() => void jest.advanceTimersByTime(1_000));
  rerender({ isMissing: false });
  wait();
  expect(result.current).toBe(false);
});

it('stays readable while its first message is still being sent', () => {
  mockPending = [{ kind: 'channel', conversationId: 't1' }];
  const { result } = render();
  wait();
  expect(result.current).toBe(false);
});
