import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { conversationRefFor, surfaceRemountKey } from '../data/conversationRef';
import { deriveDataFacts, isSameDataFacts } from '../data/deriveDataFacts';
import { EMPTY_WINDOW } from '../data/conversationWindow';
import { windowContainsTarget } from '../data/windowContainsTarget';
import type { OpenIntent } from '../intent/openIntent.types';
import { parseOpenIntent } from '../intent/parseOpenIntent';

const mustParse = (raw: Record<string, unknown>): OpenIntent => {
  const result = parseOpenIntent(raw);
  assert.equal(result.ok, true, result.ok ? '' : result.error.reason);
  if (!result.ok) {
    throw new Error('parse failed');
  }
  return result.value;
};

describe('conversationRefFor', (): void => {
  it('maps a channel surface to a ChannelRef', (): void => {
    const intent = mustParse({ channelId: 'ch-1', source: 'tap' });
    assert.deepEqual(conversationRefFor(intent), {
      kind: 'channel',
      channelId: 'ch-1',
      isMember: true,
    });
  });

  it('maps a thread surface to a ThreadRef keyed by threadId', (): void => {
    const intent = mustParse({
      channelId: 'ch-1',
      threadId: 'thread-9',
      source: 'tap',
    });
    assert.deepEqual(conversationRefFor(intent), {
      kind: 'thread',
      channelId: 'ch-1',
      conversationId: 'thread-9',
      isMember: true,
    });
  });

  it('maps a ticket-thread surface to the same ThreadRef as a plain thread', (): void => {
    const intent = mustParse({
      channelId: 'ch-1',
      threadId: 'thread-9',
      ticketId: 'ticket-1',
      source: 'tap',
    });
    assert.equal(intent.surface.kind, 'ticket-thread');
    assert.deepEqual(conversationRefFor(intent), {
      kind: 'thread',
      channelId: 'ch-1',
      conversationId: 'thread-9',
      isMember: true,
    });
  });
});

describe('surfaceRemountKey (C5)', (): void => {
  it('equals intentKey so screens remount with key=, not an Effect', (): void => {
    const intent = mustParse({ channelId: 'ch-1', source: 'tap' });
    assert.equal(surfaceRemountKey(intent), intent.intentKey);
    assert.equal(surfaceRemountKey(intent), 'channel:ch-1');
  });

  it('does not change when only the landing message changes', (): void => {
    const tail = mustParse({ channelId: 'ch-1', source: 'tap' });
    const anchored = mustParse({
      channelId: 'ch-1',
      origin: 'conversation-99',
      createdAt: 50,
      source: 'deeplink',
    });
    assert.equal(surfaceRemountKey(tail), surfaceRemountKey(anchored));
  });

  it('changes when the surface identity changes', (): void => {
    const channel = mustParse({ channelId: 'ch-1', source: 'tap' });
    const other = mustParse({ channelId: 'ch-2', source: 'tap' });
    const thread = mustParse({ channelId: 'ch-1', threadId: 'th-1', source: 'tap' });
    assert.notEqual(surfaceRemountKey(channel), surfaceRemountKey(other));
    assert.notEqual(surfaceRemountKey(channel), surfaceRemountKey(thread));
  });
});

describe('windowContainsTarget', (): void => {
  it('is false for an empty window', (): void => {
    assert.equal(windowContainsTarget([], { kind: 'tail' }), false);
    assert.equal(
      windowContainsTarget([], {
        kind: 'anchor',
        conversationId: 'c1',
        messageId: 'c1',
        createdAt: 1,
      }),
      false,
    );
  });

  it('treats any row as a tail hit', (): void => {
    const rows = [{ conversationId: 'c1' }];
    assert.equal(windowContainsTarget(rows, { kind: 'tail' }), true);
  });

  it('matches an anchor by conversationId, initialMessageId, or messageId', (): void => {
    const target = {
      kind: 'anchor' as const,
      conversationId: 'hit',
      messageId: 'hit',
      createdAt: 1,
    };
    assert.equal(windowContainsTarget([{ conversationId: 'hit' }], target), false);
    assert.equal(windowContainsTarget([{ initialMessageId: 'hit' }], target), true);
    assert.equal(windowContainsTarget([{ messageId: 'hit' }], target), true);
    assert.equal(windowContainsTarget([{ conversationId: 'miss' }], target), false);
  });

  it('requires the exact messageId when one is requested', (): void => {
    const target = {
      kind: 'anchor' as const,
      conversationId: 'thread-root',
      createdAt: 1,
      messageId: 'reply-msg',
    };
    assert.equal(
      windowContainsTarget([{ conversationId: 'thread-root', messageId: 'parent-msg' }], target),
      false,
    );
    assert.equal(windowContainsTarget([{ messageId: 'reply-msg' }], target), true);
  });
});

describe('deriveDataFacts', (): void => {
  it('derives live facts from the window, never stored state', (): void => {
    const empty = deriveDataFacts(EMPTY_WINDOW, { kind: 'tail' });
    assert.equal(empty.hasPaintableRows, false);
    assert.equal(empty.containsTarget, false);
    assert.equal(empty.liveIsAuthoritative, false);
    assert.equal(empty.expansionExhausted, false);

    const loaded = deriveDataFacts(
      {
        conversations: [{ conversationId: 'c1' }],
        isInitialLoadComplete: true,
        hasReachedStart: true,
      },
      { kind: 'tail' },
    );
    assert.equal(loaded.hasPaintableRows, true);
    assert.equal(loaded.containsTarget, true);
    assert.equal(loaded.liveIsAuthoritative, true);
    assert.equal(loaded.expansionExhausted, true);
    assert.equal(isSameDataFacts(empty, deriveDataFacts(EMPTY_WINDOW, { kind: 'tail' })), true);
  });

  it('surfaces a live subscribe failure as liveLoadFailed', (): void => {
    const facts = deriveDataFacts(
      { ...EMPTY_WINDOW, initialLoadError: 'network' },
      { kind: 'tail' },
    );
    assert.equal(facts.liveLoadFailed, true);
  });
});

describe('v3/data ownership rules (C4, B6)', (): void => {
  it('holds no message useState, copying effects, or second pending window', (): void => {
    const dataDir = join(fileURLToPath(new URL('../data', import.meta.url)));
    const files = readdirSync(dataDir).filter(name => name.endsWith('.ts'));
    assert.ok(files.length > 0);
    const forbidden = [
      'useState',
      'useEffect',
      'useLayoutEffect',
      'usePendingForChannel',
      'usePendingForThread',
      'subscribePending',
    ];
    for (const name of files) {
      const source = readFileSync(join(dataDir, name), 'utf8');
      for (const token of forbidden) {
        assert.equal(source.includes(token), false, `${name} must not contain ${token}`);
      }
    }
  });
});

describe('deriveDataFacts anchor reach', (): void => {
  const parentOnly = {
    conversations: [{ messageId: 'parent', createdAt: 10 }],
    isInitialLoadComplete: true,
    hasReachedStart: true,
  };
  const anchor = (createdAt: number) =>
    ({ kind: 'anchor', conversationId: 't', messageId: 'reply', createdAt }) as const;

  it('does not rule out a reply whose position is unknown or newer than the window', (): void => {
    assert.equal(deriveDataFacts(parentOnly, anchor(0)).expansionExhausted, false);
    assert.equal(deriveDataFacts(parentOnly, anchor(20)).expansionExhausted, false);
  });

  it('rules out a target the window already reaches past', (): void => {
    const window = {
      ...parentOnly,
      conversations: [...parentOnly.conversations, { messageId: 'x', createdAt: 30 }],
    };
    assert.equal(deriveDataFacts(window, anchor(20)).expansionExhausted, true);
  });
});
