import { describe, expect, it, vi } from 'vitest';
import {
  asksForTitle,
  canSealTurn,
  resendAsRegenerate,
  sealFailureCode,
  TASK_INTAKE_TTL_MS,
  TaskIntakeCache,
} from '../sealedTaskSend';

describe('canSealTurn', () => {
  it('seals a turn with text that runs on the server', () => {
    expect(canSealTurn({ query: 'what changed?' })).toBe(true);
    expect(canSealTurn({ query: 'hi', sandboxMode: 'remote', modelProvider: 'spaces' })).toBe(true);
    expect(canSealTurn({ query: 'hi', attachedContext: [{ type: 'channel' }] })).toBe(true);
  });

  it('leaves a blank task in plain', () => {
    expect(canSealTurn({ query: '' })).toBe(false);
    expect(canSealTurn({ query: ' \n\t' })).toBe(false);
  });

  it('leaves a turn that runs on the user’s own machine in plain', () => {
    expect(canSealTurn({ query: 'hi', sandboxMode: 'local' })).toBe(false);
    expect(canSealTurn({ query: 'hi', sandboxMode: 'container' })).toBe(false);
    expect(canSealTurn({ query: 'hi', modelProvider: 'local-harness' })).toBe(false);
    expect(
      canSealTurn({ query: 'hi', attachedContext: [{ type: 'file' }, { type: 'local-folder' }] }),
    ).toBe(false);
  });
});

describe('sealFailureCode', () => {
  it('reads the code off a failed frame', () => {
    expect(sealFailureCode({ type: 'error', errorCode: 'intake-key-changed' })).toBe(
      'intake-key-changed',
    );
    expect(sealFailureCode({ type: 'complete', errorCode: 'plain-task-required' })).toBe(
      'plain-task-required',
    );
    expect(sealFailureCode({ type: 'done', errorCode: 'task-seal-refused' })).toBe(
      'task-seal-refused',
    );
  });

  it('ignores other codes and other frames', () => {
    expect(sealFailureCode({ type: 'error', errorCode: 'approval-required' })).toBeUndefined();
    expect(sealFailureCode({ type: 'complete' })).toBeUndefined();
    expect(sealFailureCode({ type: 'delta', errorCode: 'intake-key-changed' })).toBeUndefined();
  });
});

describe('resendAsRegenerate', () => {
  it('regenerates the user message the first try made', () => {
    const body = { query: 'q', parentMessageId: 'a1', sessionId: 's' };
    expect(resendAsRegenerate(body, 'u2')).toEqual({
      query: 'q',
      sessionId: 's',
      parentMessageId: 'u2',
      isRegenerate: true,
    });
  });

  it('drops the edit placement: the edited message already has its new row', () => {
    const body = {
      query: 'q',
      parentMessageId: 'a1',
      isEditUserMessage: true,
      editedUserMessageId: 'u1',
      parentAssistantMessageId: 'a1',
    };
    expect(resendAsRegenerate(body, 'u2')).toEqual({
      query: 'q',
      parentMessageId: 'u2',
      isRegenerate: true,
    });
  });

  it('sends the same request when no user message was named', () => {
    const body = { query: 'q', parentMessageId: 'a1' };
    expect(resendAsRegenerate(body, undefined)).toBe(body);
  });
});

describe('asksForTitle', () => {
  const user = { id: 'user-1', type: 'user' };
  const reply = { id: 'bot-1', type: 'bot', isStreaming: true };
  const earlier = [
    { id: 'u0', type: 'user' },
    { id: 'b0', type: 'bot' },
  ];
  const turn = { conversationId: 'chat-1', localUserMessageId: 'user-1' };

  it('asks on a first turn: no conversation yet, or nothing before this turn', () => {
    expect(asksForTitle({ ...turn, conversationId: '' }, [...earlier, user, reply])).toBe(true);
    expect(asksForTitle(turn, [user, reply])).toBe(true);
  });

  it('does not ask on a later turn', () => {
    expect(asksForTitle(turn, [...earlier, user, reply])).toBe(false);
  });

  it('does not ask for a regenerate, an edit, a draft or a cmd+K answer', () => {
    const first = [user, reply];
    expect(asksForTitle({ ...turn, isRegenerate: true }, first)).toBe(false);
    expect(asksForTitle({ ...turn, isEditUserMessage: true }, first)).toBe(false);
    expect(asksForTitle({ ...turn, draftMode: true }, first)).toBe(false);
    expect(asksForTitle({ ...turn, agentSlug: 'cmdk-answer' }, first)).toBe(false);
    expect(asksForTitle({ ...turn, agentSlug: 'helper' }, first)).toBe(true);
  });
});

describe('TaskIntakeCache', () => {
  const intake = { keyId: 'k1', publicKey: 'pk', org: 'o', user: 'u', agent: 'a' };

  it('asks once per agent within the time it keeps a reply', async () => {
    let now = 0;
    const fetchIntake = vi.fn((slug: string) => Promise.resolve({ ...intake, agent: slug }));
    const cache = new TaskIntakeCache(fetchIntake, () => now);
    expect((await cache.get('helper'))?.agent).toBe('helper');
    now = TASK_INTAKE_TTL_MS - 1;
    await cache.get('helper');
    await cache.get('other');
    expect(fetchIntake.mock.calls.map(c => c[0])).toEqual(['helper', 'other']);
    now = TASK_INTAKE_TTL_MS;
    await cache.get('helper');
    expect(fetchIntake).toHaveBeenCalledTimes(3);
  });

  it('keeps "none" too, and a failed fetch reads as none', async () => {
    const fetchIntake = vi
      .fn<(slug: string) => Promise<typeof intake | null>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(intake);
    const cache = new TaskIntakeCache(fetchIntake, () => 0);
    expect(await cache.get('helper')).toBeNull();
    expect(await cache.get('helper')).toBeNull();
    expect(fetchIntake).toHaveBeenCalledTimes(1);
  });

  it('asks again after a drop', async () => {
    const fetchIntake = vi
      .fn<(slug: string) => Promise<typeof intake>>()
      .mockResolvedValueOnce(intake)
      .mockResolvedValueOnce({ ...intake, keyId: 'k2' });
    const cache = new TaskIntakeCache(fetchIntake, () => 0);
    expect((await cache.get('helper'))?.keyId).toBe('k1');
    cache.drop('helper');
    expect((await cache.get('helper'))?.keyId).toBe('k2');
  });
});
