import { describe, expect, it } from 'vitest';
import { toAgentThreadRow } from './ChannelAgentThreads.utils';
import type { AgentThreadSource } from './ChannelAgentThreads.types';

const source = (title: string | null): AgentThreadSource => ({
  conversationId: 'c1',
  createdBy: 'u1',
  lastActivityAt: 1,
  title,
  initial_message_md: null,
  replies_md: null,
  participants: [],
});

describe('toAgentThreadRow', () => {
  it('keeps a custom name to start a rename from', () => {
    expect(toAgentThreadRow(source('  Launch plan  '))).toMatchObject({
      text: 'Launch plan',
      customTitle: 'Launch plan',
    });
  });

  it('starts a rename empty when the thread has no custom name', () => {
    const row = toAgentThreadRow(source(null));
    expect(row?.customTitle).toBe('');
    expect(row?.text).not.toBe('');
  });
});
