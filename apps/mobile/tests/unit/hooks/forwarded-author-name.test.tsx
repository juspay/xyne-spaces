import { beforeEach, expect, it, jest } from '@jest/globals';
import { renderHook } from '@testing-library/react-native';

import { useForwardedAuthorName } from '@/src/hooks/useForwardedMessageNavigation';

type Person = { name: string };
let mockDirectory: Record<string, Person>;

jest.mock('expo-router', () => ({}));
jest.mock('@/src/features/chat/navigation/chatOpenIntent', () => ({}));
jest.mock('@/src/hooks/useUsers', () => ({
  useUser: (id: string): Person | undefined => mockDirectory[id],
}));

const authorName = (id: string | null, nameInMessage: string | null): string =>
  renderHook(() => useForwardedAuthorName(id, nameInMessage)).result.current;

beforeEach(() => {
  mockDirectory = { u1: { name: 'Asha Rao' } };
});

it('names the author from the directory, not from the message', () => {
  expect(authorName('u1', 'The Boss')).toBe('Asha Rao');
});

it('keeps the name in the message for someone the directory does not have', () => {
  expect(authorName('gone', 'Deleted User')).toBe('Deleted User');
  expect(authorName(null, 'Old Message')).toBe('Old Message');
  expect(authorName(null, null)).toBe('Unknown User');
});

it('keeps the name the server gives a call message', () => {
  expect(authorName('u1', 'Xyne Call')).toBe('Xyne Call');
});
