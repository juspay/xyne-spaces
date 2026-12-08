import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ChannelScopeType } from '@xyne/shared';

import {
  alsoSendLabel,
  composerPlaceholder,
  roomKindOf,
  roomTitle,
  threadPlaceLabel,
} from '@/src/features/conversation/model/room-title';

describe('roomTitle', () => {
  it('prefixes a channel with #', () => {
    assert.equal(roomTitle('design', 'channel'), '#design');
  });

  it('leaves people and group chats as their name', () => {
    assert.equal(roomTitle('Ravi Shah', 'dm'), 'Ravi Shah');
    assert.equal(roomTitle('Ravi, Asha', 'group'), 'Ravi, Asha');
  });
});

describe('roomKindOf', () => {
  it('maps channel scope types to a room kind', () => {
    assert.equal(roomKindOf(ChannelScopeType.DM), 'dm');
    assert.equal(roomKindOf(ChannelScopeType.GROUP_DM), 'group');
    assert.equal(roomKindOf(ChannelScopeType.DEFAULT), 'channel');
    assert.equal(roomKindOf(undefined), 'channel');
  });
});

describe('composerPlaceholder', () => {
  it('names the room being written to', () => {
    assert.equal(composerPlaceholder('design', 'channel'), 'Message #design');
    assert.equal(composerPlaceholder('Ravi Shah', 'dm'), 'Message Ravi');
    assert.equal(composerPlaceholder('Ravi Shah, Priya', 'group'), 'Message Ravi Shah, Priya');
    assert.equal(composerPlaceholder('', 'dm'), 'Message ');
  });

  it('drops the "#" for a private channel, whose lock stands in for it', () => {
    assert.equal(roomTitle('payroll', 'channel', true), 'payroll');
    assert.equal(composerPlaceholder('payroll', 'channel', { isPrivate: true }), 'Message payroll');
  });

  it('does not address you by name in your own DM', () => {
    assert.equal(
      composerPlaceholder('Tom Alvarez', 'dm', { isSelfDm: true }),
      'Jot something down',
    );
  });
});

describe('threadPlaceLabel', () => {
  it('puts a channel thread in its channel', () => {
    assert.equal(threadPlaceLabel('payments-core', 'channel'), 'in #payments-core');
    assert.equal(threadPlaceLabel('leads', 'channel', { isPrivate: true }), 'in leads');
  });
  it('puts a DM or group thread with its people, not in them', () => {
    assert.equal(threadPlaceLabel('Lucas Moreau', 'dm'), 'with Lucas Moreau');
    assert.equal(
      threadPlaceLabel('Mei Tanaka, Priya Nair', 'group'),
      'with Mei Tanaka, Priya Nair',
    );
  });
  it('puts your own DM thread in your notes', () => {
    assert.equal(threadPlaceLabel('Arjun Rao', 'dm', { isSelfDm: true }), 'in your notes');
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
