import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseOpenIntent } from '../intent/parseOpenIntent';
import {
  LATE_REANCHOR_MS,
  resolveLocation,
  type ResolveLocationDeps,
} from '../intent/resolveLocation';
import type { OpenIntent } from '../intent/openIntent.types';
import { landingTargetFrom } from '../machine/revealPolicy';
import { resolveFor } from '../screens/resolveRetry';

const mustParse = (raw: Record<string, unknown>): OpenIntent => {
  const result = parseOpenIntent(raw);
  assert.equal(result.ok, true, JSON.stringify(raw));
  if (!result.ok) {
    throw new Error('parse failed');
  }
  return result.value;
};

const deps = (over: Partial<ResolveLocationDeps> = {}): ResolveLocationDeps => ({
  snapshotRows: [],
  readCachedTicketId: () => null,
  runMessage: async () => undefined,
  runConversation: async () => undefined,
  readChannelStatus: () => null,
  now: () => 0,
  budgetMs: 4_000,
  ...over,
});

describe('resolveLocation', (): void => {
  it('lands a channel message from the message query, never hint.createdAt', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      origin: 'parent-1',
      messageId: 'reply-1',
      createdAt: '1',
      source: 'notification',
    });
    const result = await resolveLocation(
      intent,
      deps({
        runMessage: async () => ({
          messageId: 'reply-1',
          createdAt: 90,
          isDeleted: false,
          conversation: {
            channelId: 'channel-1',
            conversationId: 'thread-1',
            createdAt: 10,
            parentMessageId: 'parent-1',
            initialMessageId: 'root-1',
          },
        }),
      }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) {
      return;
    }
    assert.deepEqual(result.value.anchor, {
      conversationId: 'thread-1',
      messageId: 'reply-1',
      createdAt: 90,
    });
    assert.equal(landingTargetFrom(result.value).kind, 'anchor');
  });

  it('uses the channel snapshot cursor and skips the query on a hit', async (): Promise<void> => {
    let queried = false;
    const intent = mustParse({
      channelId: 'channel-1',
      messageId: 'm-1',
      source: 'notification',
    });
    const result = await resolveLocation(
      intent,
      deps({
        snapshotRows: [{ messageId: 'm-1', createdAt: 40 }],
        runMessage: async () => {
          queried = true;
          return undefined;
        },
      }),
    );
    assert.equal(queried, false);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.anchor?.createdAt, 40);
      assert.equal(result.value.anchor?.messageId, 'm-1');
    }
  });

  it('lands a reply known in its thread without the query', async (): Promise<void> => {
    let queried = false;
    const intent = mustParse({
      channelId: 'channel-1',
      threadId: 'thread-1',
      messageId: 'reply-1',
      source: 'notification',
    });
    const result = await resolveLocation(
      intent,
      deps({
        snapshotRows: [{ messageId: 'reply-1', createdAt: 70 }],
        readCachedTicketId: () => 'ticket-1',
        runMessage: async () => {
          queried = true;
          return undefined;
        },
      }),
    );
    assert.equal(queried, false);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.value.anchor, {
        conversationId: 'thread-1',
        messageId: 'reply-1',
        createdAt: 70,
      });
      assert.equal(result.value.surface.kind, 'ticket-thread');
    }
  });

  it('resolves a conversation-only deeplink via getConversationById', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      conversationId: 'c-1',
      createdAt: '123',
      source: 'deeplink',
    });
    const result = await resolveLocation(
      intent,
      deps({
        runConversation: async () => ({
          channelId: 'channel-1',
          conversationId: 'c-1',
          createdAt: 50,
          initialMessageId: 'm-root',
        }),
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.value.anchor, {
        conversationId: 'c-1',
        messageId: 'm-root',
        createdAt: 50,
      });
    }
  });

  it('finalises a ticket-thread from conversation.ticketId with a cold cache', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      threadId: 'thread-1',
      messageId: 'reply-1',
      createdAt: '5',
      source: 'notification',
    });
    const result = await resolveLocation(
      intent,
      deps({
        runMessage: async () => ({
          messageId: 'reply-1',
          createdAt: 80,
          conversation: {
            channelId: 'channel-1',
            conversationId: 'thread-1',
            createdAt: 5,
            parentMessageId: 'root-1',
            ticketId: 'ticket-9',
          },
        }),
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.surface.kind, 'ticket-thread');
      if (result.value.surface.kind === 'ticket-thread') {
        assert.equal(result.value.surface.ticketId, 'ticket-9');
      }
    }
  });

  it('returns not-found for a deleted message', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      messageId: 'gone',
      source: 'notification',
    });
    const result = await resolveLocation(
      intent,
      deps({
        runMessage: async () => ({ messageId: 'gone', createdAt: 1, isDeleted: true }),
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.reason, 'not-found');
    }
  });

  it('keeps an unread-open on the list hint even when live lastViewedAt has moved', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      source: 'tap',
      unreadOpen: '1',
      unreadLastViewedAt: '10',
      unreadCount: '2',
    });
    const result = await resolveLocation(
      intent,
      deps({
        snapshotRows: [{ messageId: 'm-1', createdAt: 50 }],
        readChannelStatus: () => ({ lastViewedAt: 50, lastViewedConversationId: 'm-1' }),
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.value.unreadBoundary, { at: 10, conversationId: 'm-1' });
      assert.deepEqual(landingTargetFrom(result.value), {
        kind: 'unread',
        boundaryAt: 10,
        placement: 'pending',
      });
    }
  });

  it('drops a stale unread hint to tail when every message is at or before it', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      source: 'tap',
      unreadOpen: '1',
      unreadLastViewedAt: '90',
      unreadCount: '0',
    });
    const result = await resolveLocation(
      intent,
      deps({
        snapshotRows: [{ messageId: 'm-1', createdAt: 50 }],
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.unreadBoundary, null);
      assert.equal(landingTargetFrom(result.value).kind, 'tail');
    }
  });

  it('fetches a named message even on a tap (show-in-channel parent preview)', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      threadId: 'thread-1',
      messageId: 'parent-1',
      from: 'channel_thread',
    });
    const result = await resolveLocation(
      intent,
      deps({
        runMessage: async () => ({
          messageId: 'parent-1',
          createdAt: 40,
          conversation: {
            channelId: 'channel-1',
            conversationId: 'thread-1',
            createdAt: 40,
            initialMessageId: 'parent-1',
          },
        }),
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.anchor?.messageId, 'parent-1');
      assert.equal(result.value.anchor?.createdAt, 40);
    }
  });

  it('does not treat a tail tap as unread just because lastViewedAt exists', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      source: 'tap',
    });
    const result = await resolveLocation(
      intent,
      deps({
        snapshotRows: [],
        readChannelStatus: () => ({ lastViewedAt: 40, lastViewedConversationId: 'old-msg' }),
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.unreadBoundary, null);
      assert.equal(landingTargetFrom(result.value).kind, 'tail');
    }
  });

  it('treats a missing source as an other-app deeplink and fetches the named message', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      conversationId: 'conversation-1',
      messageId: 'message-1',
    });
    assert.equal(intent.entry, 'deeplink');
    const result = await resolveLocation(
      intent,
      deps({
        runMessage: async () => ({
          messageId: 'message-1',
          createdAt: 70,
          conversation: {
            channelId: 'channel-1',
            conversationId: 'conversation-1',
            createdAt: 70,
            initialMessageId: 'message-1',
          },
        }),
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.anchor?.messageId, 'message-1');
      assert.equal(result.value.anchor?.createdAt, 70);
    }
  });

  it('times out resolving when the query exceeds the budget', async (): Promise<void> => {
    const intent = mustParse({
      channelId: 'channel-1',
      messageId: 'slow',
      source: 'deeplink',
    });
    const result = await resolveLocation(
      intent,
      deps({
        budgetMs: 5,
        now: (() => {
          let n = 0;
          return (): number => {
            n += 1;
            return n === 1 ? 0 : 10;
          };
        })(),
        runMessage: () => new Promise(() => undefined),
      }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.deepEqual(result.error, { reason: 'timeout', stage: 'resolving' });
    }
  });
});

describe('a notification message that arrives after the tail landing', (): void => {
  const notification = (): OpenIntent =>
    mustParse({ channelId: 'channel-1', messageId: 'm-late', source: 'notification' });
  const message = {
    messageId: 'm-late',
    createdAt: 500,
    isDeleted: false,
    conversation: {
      conversationId: 'c-late',
      channelId: 'channel-1',
      initialMessageId: 'm-late',
      createdAt: 500,
    },
  };
  const lateRun = (
    answer: unknown,
    clock: { t: number },
  ): { deps: ResolveLocationDeps; late: string[]; arrive: () => Promise<void> } => {
    const late: string[] = [];
    let release: (value: unknown) => void = () => undefined;
    const pending = new Promise<unknown>(resolve => {
      release = resolve;
    });
    return {
      late,
      deps: deps({
        tailFallbackMs: 5,
        now: () => clock.t,
        runMessage: () => pending,
        onLateMessage: location => late.push(location.anchor?.messageId ?? 'none'),
      }),
      arrive: async (): Promise<void> => {
        release(answer);
        await pending;
        await Promise.resolve();
      },
    };
  };

  it('is handed over with its anchor while the open is young', async (): Promise<void> => {
    const clock = { t: 0 };
    const run = lateRun(message, clock);
    const result = await resolveLocation(notification(), run.deps);
    assert.equal(result.ok && landingTargetFrom(result.value).kind, 'tail');
    clock.t = LATE_REANCHOR_MS - 1;
    await run.arrive();
    assert.deepEqual(run.late, ['m-late']);
  });

  it('is left alone after LATE_REANCHOR_MS, when deleted, or when not found', async (): Promise<void> => {
    for (const [answer, at] of [
      [message, LATE_REANCHOR_MS + 1],
      [{ ...message, isDeleted: true }, 100],
      [undefined, 100],
    ] as const) {
      const clock = { t: 0 };
      const run = lateRun(answer, clock);
      await resolveLocation(notification(), run.deps);
      clock.t = at;
      await run.arrive();
      assert.deepEqual(run.late, []);
    }
  });

  it('does not wait for it when the message came in time', async (): Promise<void> => {
    const late: string[] = [];
    const result = await resolveLocation(
      notification(),
      deps({ runMessage: async () => message, onLateMessage: () => late.push('late') }),
    );
    assert.equal(result.ok && landingTargetFrom(result.value).kind, 'anchor');
    assert.deepEqual(late, []);
  });

  it('brings no unread boundary: a read chat gets no divider from a notification', async (): Promise<void> => {
    const result = await resolveLocation(notification(), deps({ runMessage: async () => message }));
    assert.equal(result.ok && result.value.unreadBoundary, null);
  });
});

describe('a stored resolve answers its own open only', (): void => {
  const stored = { openKey: 'channel:x', epoch: 0, result: 'x-location' };

  it('is not the answer for another chat reusing the screen', (): void => {
    assert.equal(resolveFor(stored, 'channel:x', 0), 'x-location');
    assert.equal(resolveFor(stored, 'channel:y', 0), null);
    assert.equal(resolveFor(stored, 'channel:x#a2', 0), null);
  });

  it('is not the answer for another attempt, or before any resolve', (): void => {
    assert.equal(resolveFor(stored, 'channel:x', 1), null);
    assert.equal(resolveFor(null, 'channel:x', 0), null);
  });
});
