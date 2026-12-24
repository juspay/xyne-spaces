import { describe, expect, it } from 'vitest';
import { lockedTurnView } from './lockedTurns';

const views = (locked: boolean[]): ReturnType<typeof lockedTurnView>[] => {
  const messages = locked.map(l => (l ? { locked: true } : {}));
  return messages.map((_, i) => lockedTurnView(messages, i));
};

describe('lockedTurnView', () => {
  it('shows one card for a chat that is locked throughout', () => {
    expect(views([true, true, true, true])).toEqual(['card', 'hidden', 'hidden', 'hidden']);
  });

  it('leaves readable turns alone and marks a later locked run with a line', () => {
    expect(views([false, true, true, false, true, true])).toEqual([
      null,
      'card',
      'hidden',
      null,
      'line',
      'hidden',
    ]);
  });

  it('shows nothing extra for an open chat', () => {
    expect(views([false, false])).toEqual([null, null]);
  });
});
