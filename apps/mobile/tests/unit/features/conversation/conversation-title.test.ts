import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ChannelScopeType } from '@xyne/shared';

import {
  alsoSendLabel,
  clipToWidth,
  composerPlaceholder,
  conversationKindOf,
  conversationTitle,
  nameTextWidth,
  splitHeaderName,
} from '@/src/features/conversation/model/conversation-title';

describe('conversationTitle', () => {
  it('prefixes a channel with #', () => {
    assert.equal(conversationTitle('design', 'channel'), '#design');
  });

  it('leaves people and group chats as their name', () => {
    assert.equal(conversationTitle('Ravi Shah', 'dm'), 'Ravi Shah');
    assert.equal(conversationTitle('Ravi, Asha', 'group'), 'Ravi, Asha');
  });
});

describe('conversationKindOf', () => {
  it('maps channel scope types to a conversation kind', () => {
    assert.equal(conversationKindOf(ChannelScopeType.DM), 'dm');
    assert.equal(conversationKindOf(ChannelScopeType.GROUP_DM), 'group');
    assert.equal(conversationKindOf(ChannelScopeType.DEFAULT), 'channel');
    assert.equal(conversationKindOf(undefined), 'channel');
  });
});

describe('composerPlaceholder', () => {
  it('names the conversation being written to', () => {
    assert.equal(composerPlaceholder('design', 'channel'), 'Message #design');
    assert.equal(composerPlaceholder('Ravi Shah', 'dm'), 'Message Ravi');
    assert.equal(composerPlaceholder('Ravi Shah, Priya', 'group'), 'Message Ravi Shah, Priya');
    assert.equal(composerPlaceholder('', 'dm'), 'Message ');
  });

  it('drops the "#" for a private channel, whose lock stands in for it', () => {
    assert.equal(conversationTitle('payroll', 'channel', true), 'payroll');
    assert.equal(composerPlaceholder('payroll', 'channel', { isPrivate: true }), 'Message payroll');
  });

  it('does not address you by name in your own DM', () => {
    assert.equal(
      composerPlaceholder('Tom Alvarez', 'dm', { isSelfDm: true }),
      'Jot something down',
    );
  });
});

describe('alsoSendLabel', () => {
  it('names the channel', () => {
    assert.equal(alsoSendLabel('design', 'channel'), 'Also send to #design');
  });

  it('falls back while the channel name is unknown', () => {
    assert.equal(alsoSendLabel('', 'channel'), 'Also send to channel');
    assert.equal(alsoSendLabel('  ', 'channel'), 'Also send to channel');
  });

  it('calls a person or group chat the conversation', () => {
    assert.equal(alsoSendLabel('Priya Rao', 'dm'), 'Also send to conversation');
    assert.equal(alsoSendLabel('Launch crew', 'group'), 'Also send to conversation');
  });
});

describe('clipToWidth', () => {
  it('keeps text that fits', () => {
    assert.equal(clipToWidth('Priya Nair', 200), 'Priya Nair');
  });
  it('cuts with an ellipsis, never leaving a space before it', () => {
    const clipped = clipToWidth('Ananya Venkataraman', nameTextWidth('Ananya V'));
    assert.match(clipped, /^Ananya…$|^Ananya V?…$/);
    assert.ok(!clipped.includes(' …'));
  });
  it('keeps an emoji whole', () => {
    assert.equal(clipToWidth('🦊🦊🦊🦊', nameTextWidth('🦊🦊🦊')), '🦊🦊…');
  });
});

describe('splitHeaderName', () => {
  const room = { firstRoom: 200, restRoom: 300, tagsWidth: 0 };

  it('keeps a short name and its tags on the first line', () => {
    assert.deepEqual(splitHeaderName({ ...room, name: 'Priya Nair', tagsWidth: 56 }), {
      first: 'Priya Nair',
      rest: '',
      tagsOnSecondLine: false,
    });
  });
  it('moves the tags under a name that only just fits', () => {
    const name = 'Maria Gonzalez-Silva';
    const lines = splitHeaderName({
      ...room,
      name,
      firstRoom: nameTextWidth(name) + 4,
      tagsWidth: 56,
    });
    assert.deepEqual(lines, { first: name, rest: '', tagsOnSecondLine: true });
  });
  it('splits a long name at a word, the rest under it', () => {
    const lines = splitHeaderName({ ...room, name: 'Ananya Venkataraman Krishnamurthy' });
    assert.equal(lines.first, 'Ananya Venkataraman');
    assert.equal(lines.rest, 'Krishnamurthy');
    assert.ok(nameTextWidth(lines.first) <= room.firstRoom);
  });
  it('cuts what runs past the second line, leaving room for the tags', () => {
    const name = 'Ananya Venkataraman Krishnamurthy Iyer Ramachandran Balasubramanian Natarajan';
    const lines = splitHeaderName({ ...room, name, tagsWidth: 56 });
    assert.ok(lines.rest.endsWith('…'));
    assert.ok(nameTextWidth(lines.rest) <= room.restRoom - 56);
  });
  it('breaks after a hyphen, as wrapping does', () => {
    const name = 'Ananya Venkataraman-Subramaniam Krishnamurthy';
    const lines = splitHeaderName({
      ...room,
      name,
      firstRoom: nameTextWidth('Ananya Venkataraman-') + 2,
    });
    assert.equal(lines.first, 'Ananya Venkataraman-');
    assert.equal(lines.rest, 'Subramaniam Krishnamurthy');
  });
  it('breaks a single word too long for the first line', () => {
    const lines = splitHeaderName({ ...room, name: 'Venkataramanasubramaniamkrishnamurthy' });
    assert.ok(lines.first.length > 0 && lines.rest.length > 0);
    assert.ok(nameTextWidth(lines.first) <= room.firstRoom);
  });
  it('fits fewer letters at a larger font scale', () => {
    const name = 'Ananya Venkataraman Krishnamurthy';
    const scaled = splitHeaderName({ ...room, name, fontScale: 1.4 });
    assert.ok(scaled.first.length < splitHeaderName({ ...room, name }).first.length);
  });
});
