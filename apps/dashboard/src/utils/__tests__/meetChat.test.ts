import { describe, expect, it } from 'vitest';
import { meetChatCount } from '../meetNotetaker';
import {
  groupMessages,
  splitLinks,
} from '../../routes/CallDetailScreen/MeetChatTab/MeetChatTab.utils';

describe('meetChatCount', () => {
  it('is the delivered message count of a call that points at a carrier', () => {
    expect(meetChatCount({ meetChatFrom: 'room-1', meetChatCount: 4 })).toBe(4);
  });

  it('is 0 without a pointer, a count, or metadata', () => {
    expect(meetChatCount({ meetChatCount: 4 })).toBe(0);
    expect(meetChatCount({ meetChatFrom: 'room-1' })).toBe(0);
    expect(meetChatCount({ meetChatFrom: 'room-1', meetChatCount: '4' })).toBe(0);
    expect(meetChatCount(null)).toBe(0);
    expect(meetChatCount([])).toBe(0);
  });
});

describe('the Meet chat tab', () => {
  const message = (id: string, sender: string, timestamp: number) => ({
    id,
    sender,
    text: id,
    timestamp,
  });

  it('groups consecutive messages from one sender within five minutes', () => {
    const groups = groupMessages([
      message('a', 'Ana', 100),
      message('b', 'Ana', 200),
      message('c', 'Ravi', 210),
      message('d', 'Ana', 220),
      message('e', 'Ana', 220 + 301),
    ]);
    expect(groups.map(group => [group.sender, group.messages.map(m => m.id)])).toEqual([
      ['Ana', ['a', 'b']],
      ['Ravi', ['c']],
      ['Ana', ['d']],
      ['Ana', ['e']],
    ]);
  });

  it('finds http(s) links only', () => {
    expect(splitLinks('see https://x.io/a?b=1 and javascript:alert(1)')).toEqual([
      'see ',
      'https://x.io/a?b=1',
      ' and javascript:alert(1)',
    ]);
    expect(splitLinks('no links')).toEqual(['no links']);
  });
});
