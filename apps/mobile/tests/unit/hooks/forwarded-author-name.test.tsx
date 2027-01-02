import { beforeEach, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react-native';

import { useForwardedAuthorName } from '@/src/hooks/useForwardedMessageNavigation';

type Person = { name: string };
let mockDirectory: Record<string, Person>;
let mockIsResolving = false;

jest.mock('expo-router', () => ({}));
jest.mock('@/src/features/chat/navigation/chatOpenIntent', () => ({}));
jest.mock('@/src/hooks/useUsers', () => ({
  useUserLookup: (id: string) => ({ user: mockDirectory[id], isResolving: mockIsResolving }),
}));

const authorName = (id: string | null, nameInMessage: string | null): string =>
  renderHook(() => useForwardedAuthorName(id, nameInMessage)).result.current;

beforeEach(() => {
  mockDirectory = { u1: { name: 'Asha Rao' } };
  mockIsResolving = false;
});

it('names the author from the directory, not from the message', () => {
  expect(authorName('u1', 'The Boss')).toBe('Asha Rao');
});

it('marks the name in the message when the directory does not have that person', () => {
  expect(authorName('gone', 'The Boss')).toBe('Not verified: The Boss');
  expect(authorName(null, 'The Boss')).toBe('Not verified: The Boss');
  expect(authorName(null, null)).toBe('Unknown User');
  expect(authorName('gone', 'Unknown User')).toBe('Unknown User');
});

it('does not mark a name while the directory is still loading', () => {
  mockIsResolving = true;
  expect(authorName('u9', 'Ravi Nair')).toBe('Ravi Nair');
});

it('keeps the name the server gives a call message', () => {
  expect(authorName('u1', 'Xyne Call')).toBe('Xyne Call');
});
