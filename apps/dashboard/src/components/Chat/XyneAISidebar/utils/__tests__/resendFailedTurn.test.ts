import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../XyneAITypes';
import { resendFailedTurn } from '../resendFailedTurn';
import { getAskAIErrorInfo } from '../../../../../utils/askAIErrorMapping';

const msg = (m: Partial<Message> & Pick<Message, 'id' | 'type'>): Message =>
  ({ content: '', timestamp: new Date(0), ...m }) as Message;

/** A setMessages that applies updaters to `state`, as React would in order. */
const stateOf = (
  initial: Message[],
): { setMessages: ReturnType<typeof vi.fn>; get: () => Message[] } => {
  let state = initial;
  const setMessages = vi.fn((next: Message[] | ((prev: Message[]) => Message[])): void => {
    state = typeof next === 'function' ? next(state) : next;
  });
  return { setMessages, get: () => state };
};

describe('resendFailedTurn', () => {
  const earlier = [
    msg({ id: 'u1', type: 'user', content: 'first' }),
    msg({ id: 'b1', type: 'bot', content: 'answer', parentId: 'u1' }),
  ];
  const failedUser = msg({
    id: 'u2',
    type: 'user',
    content: 'what changed?',
    parentId: 'b1',
    attachments: [{ mimeType: 'text/plain', filename: 'a.txt', data: 'YQ==' }],
  });
  const failedBot = msg({ id: 'b2', type: 'bot', parentId: 'u2', agentSlug: 'helper' });

  it('drops the failed turn and sends the same message from the same place', async () => {
    const { setMessages, get } = stateOf([...earlier, failedUser, failedBot]);
    const submitQuery = vi.fn((): Promise<void> => {
      expect(get().map(m => m.id)).toEqual(['u1', 'b1']);
      return Promise.resolve();
    });
    await resendFailedTurn(get(), setMessages, submitQuery, 'b2');
    expect(submitQuery).toHaveBeenCalledOnce();
    const args = submitQuery.mock.calls[0] as unknown[];
    expect(args[0]).toBe('what changed?');
    expect(args[1]).toEqual(failedUser.attachments);
    expect(args[5]).toBe('b1');
    expect(args[6]).toBeUndefined();
    expect(args[10]).toEqual({ agentSlug: 'helper' });
  });

  it('finds the user message by order when the turn has no parent (a first turn)', async () => {
    const user = msg({ id: 'u1', type: 'user', content: 'hello' });
    const bot = msg({ id: 'b1', type: 'bot' });
    const { setMessages, get } = stateOf([user, bot]);
    const submitQuery = vi.fn((): Promise<void> => Promise.resolve());
    await resendFailedTurn(get(), setMessages, submitQuery, 'b1');
    expect(get()).toEqual([]);
    expect((submitQuery.mock.calls[0] as unknown[])[5]).toBeUndefined();
  });

  it('does nothing for an unknown message', async () => {
    const { setMessages, get } = stateOf([...earlier]);
    const submitQuery = vi.fn((): Promise<void> => Promise.resolve());
    await resendFailedTurn(get(), setMessages, submitQuery, 'nope');
    expect(submitQuery).not.toHaveBeenCalled();
    expect(setMessages).not.toHaveBeenCalled();
  });
});

describe('the device-required error', () => {
  it('maps to CLAW_DEVICE_REQUIRED, which the turn card offers to fix', () => {
    const info = getAskAIErrorInfo(
      "claw-device-required: This browser isn't approved to use Claw yet.",
    );
    expect(info.code).toBe('CLAW_DEVICE_REQUIRED');
    expect(info.retryable).toBe(false);
  });
});
