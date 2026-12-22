import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { containsMention } from '@/src/components/activity/activity-item/activity-item.utils';
import {
  buildThreadCard,
  messageTimeLabel,
  newRepliesLabel,
  peopleLabel,
  type ThreadMessage,
} from '@/src/features/threads/model/thread-card';

const ME = 'me';

let clock = 0;
const msg = (
  id: string,
  senderId: string,
  overrides: Partial<ThreadMessage> = {},
): ThreadMessage => {
  clock += 1000;
  return {
    messageId: id,
    senderId,
    content: `<p>${id}</p>`,
    createdAt: clock,
    isDeleted: false,
    edited: false,
    msgType: 'TEXT',
    ...overrides,
  };
};
const mention = (id: string, senderId: string): ThreadMessage =>
  msg(id, senderId, {
    content: `<p><span data-mention="" data-user-id="${ME}">@me</span> ${id}</p>`,
  });

/** A thread: root, then replies; everything up to `readCount` replies has been read. */
function thread(
  replies: ThreadMessage[],
  readCount: number,
): { messages: ThreadMessage[]; readUpTo: number } {
  clock = 0;
  const root = msg('root', 'diego');
  const all = [root, ...replies];
  const readUpTo = all[readCount]!.createdAt;
  return { messages: all, readUpTo };
}

const ids = (items: { kind: string; message?: ThreadMessage; count?: number }[]): string[] =>
  items.map(item => (item.kind === 'fold' ? `fold:${item.count}` : item.message!.messageId));

describe('buildThreadCard', () => {
  it('shows the last two replies when nothing is new', () => {
    clock = 0;
    const messages = [msg('root', 'diego'), msg('a', 'aria'), msg('b', 'kofi'), msg('c', 'ravi')];
    const card = buildThreadCard(messages, messages[3]!.createdAt, ME);
    assert.equal(card.root?.messageId, 'root');
    assert.deepEqual(
      card.older.map(m => m.messageId),
      ['b', 'c'],
    );
    assert.deepEqual(card.fresh, []);
    assert.equal(card.newCount, 0);
    assert.equal(card.earlierCount, 1);
  });

  it('shows three replies in a row as one new part', () => {
    clock = 0;
    const replies = [msg('r1', 'ravi'), msg('a', 'aria'), msg('b', 'kofi'), msg('c', 'diego')];
    const messages = [msg('root', 'ravi'), ...replies];
    const card = buildThreadCard(messages, messages[1]!.createdAt, ME);
    assert.deepEqual(ids(card.fresh), ['a', 'b', 'c']);
    assert.equal(card.newCount, 3);
    assert.deepEqual(card.older, []);
    assert.equal(card.earlierCount, 1);
  });

  it('keeps one read reply for context when one is new', () => {
    clock = 0;
    const messages = [msg('root', ME), msg('a', 'aria'), msg('b', 'aria')];
    const card = buildThreadCard(messages, messages[1]!.createdAt, ME);
    assert.deepEqual(
      card.older.map(m => m.messageId),
      ['a'],
    );
    assert.deepEqual(ids(card.fresh), ['b']);
    assert.equal(card.earlierCount, 0);
  });

  it('folds all but the latest two when many are new and none mentions you', () => {
    const { messages, readUpTo } = thread(
      ['a', 'b', 'c', 'd', 'e', 'f'].map(id => msg(id, 'kofi')),
      0,
    );
    const card = buildThreadCard(messages, readUpTo, ME);
    assert.deepEqual(ids(card.fresh), ['fold:4', 'e', 'f']);
    assert.equal(card.newCount, 6);
    assert.deepEqual(card.older, []);
  });

  it('never folds away an older reply that mentions you', () => {
    const { messages, readUpTo } = thread(
      [
        mention('m', 'ravi'),
        ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map(id => msg(id, 'mei')),
      ],
      0,
    );
    const card = buildThreadCard(messages, readUpTo, ME);
    assert.deepEqual(ids(card.fresh), ['m', 'fold:8', 'i']);
    assert.equal(card.newCount, 10);
  });

  it('folds normally when the mention is already among the last two', () => {
    const { messages, readUpTo } = thread(
      [
        msg('a', 'kofi'),
        msg('b', 'kofi'),
        msg('c', 'kofi'),
        mention('m', 'aria'),
        msg('d', 'kofi'),
      ],
      0,
    );
    const card = buildThreadCard(messages, readUpTo, ME);
    assert.deepEqual(ids(card.fresh), ['fold:3', 'm', 'd']);
  });

  it('never counts your own replies, system messages or deleted ones as new', () => {
    const { messages, readUpTo } = thread(
      [
        msg('mine', ME),
        msg('sys', 'bot', { msgType: 'SYSTEM' }),
        msg('gone', 'aria', { isDeleted: true }),
        msg('a', 'aria'),
      ],
      0,
    );
    const card = buildThreadCard(messages, readUpTo, ME);
    assert.deepEqual(ids(card.fresh), ['a']);
    assert.equal(card.newCount, 1);
    // The system message is not a reply at all.
    assert.deepEqual(
      card.older.map(m => m.messageId),
      ['gone'],
    );
    assert.equal(card.earlierCount, 1);
  });

  it('reads as read when every new reply was deleted', () => {
    const { messages, readUpTo } = thread(
      [msg('a', 'aria'), msg('gone', 'kofi', { isDeleted: true })],
      1,
    );
    const card = buildThreadCard(messages, readUpTo, ME);
    assert.deepEqual(card.fresh, []);
    assert.equal(card.newCount, 0);
    assert.deepEqual(
      card.older.map(m => m.messageId),
      ['a', 'gone'],
    );
  });

  it('marks nothing new when the last read is unknown', () => {
    const { messages } = thread([msg('a', 'aria'), msg('b', 'kofi')], 0);
    const card = buildThreadCard(messages, null, ME);
    assert.equal(card.newCount, 0);
    assert.deepEqual(
      card.older.map(m => m.messageId),
      ['a', 'b'],
    );
  });

  it('copes with a thread that has no messages yet', () => {
    const card = buildThreadCard([], 0, ME);
    assert.equal(card.root, null);
    assert.equal(card.earlierCount, 0);
    assert.deepEqual(card.fresh, []);
  });
});

describe('containsMention', () => {
  it('finds a mention by id, with either quote', () => {
    assert.equal(containsMention('<span data-user-id="me">@me</span>', ME), true);
    assert.equal(containsMention("<span data-user-id='me'>@me</span>", ME), true);
    assert.equal(containsMention('<span data-user-id="meg">@meg</span>', ME), false);
    assert.equal(containsMention('<span data-mention-type="here">@here</span>', ME), false);
  });
});

describe('labels', () => {
  it('counts new replies', () => {
    assert.equal(newRepliesLabel(1, false), '1 new reply');
    assert.equal(newRepliesLabel(3, false), '3 new replies');
    assert.equal(newRepliesLabel(1, true), '1 new reply on your thread');
  });

  it('names the people in a thread', () => {
    assert.equal(peopleLabel(['Aria'], true), 'Aria and you');
    assert.equal(peopleLabel(['Diego', 'Aria', 'Kofi'], true), 'Diego, Aria, Kofi and you');
    assert.equal(
      peopleLabel(['Diego', 'Aria', 'Kofi', 'Ravi'], true),
      'Diego, Aria, Kofi and 1 other',
    );
    assert.equal(
      peopleLabel(['Diego', 'Aria', 'Kofi', 'Ravi', 'Mei'], false),
      'Diego, Aria, Kofi and 2 others',
    );
    assert.equal(peopleLabel(['Diego'], false), 'Diego');
    assert.equal(peopleLabel([], true), 'Only you');
  });

  it('writes a message time by how long ago it was', () => {
    const now = new Date(2026, 11, 21, 15, 0).getTime();
    assert.equal(messageTimeLabel(new Date(2026, 11, 21, 9, 5).getTime(), now), '9:05 am');
    assert.equal(
      messageTimeLabel(new Date(2026, 11, 20, 18, 19).getTime(), now),
      'Yesterday at 6:19 pm',
    );
    assert.equal(
      messageTimeLabel(new Date(2026, 11, 18, 20, 25).getTime(), now),
      '18 Dec at 8:25 pm',
    );
    assert.equal(
      messageTimeLabel(new Date(2025, 11, 18, 20, 25).getTime(), now),
      '18 Dec 2025 at 8:25 pm',
    );
  });
});
