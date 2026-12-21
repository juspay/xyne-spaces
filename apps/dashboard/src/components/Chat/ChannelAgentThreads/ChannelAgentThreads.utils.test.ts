import { describe, expect, it } from 'vitest';
import { MessageType, serializeInitialMessageMd, serializeTicketMd } from '@xyne/shared';
import { toAgentThreadRow, toAgentThreadRows } from './ChannelAgentThreads.utils';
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

const thread = (index: number, isDeleted = false): AgentThreadSource => ({
  ...source(`Thread ${index}`),
  conversationId: `c${index}`,
  initial_message_md: serializeInitialMessageMd({
    messageId: `m${index}`,
    conversationId: `c${index}`,
    senderId: 'u1',
    content: 'hi',
    msgType: MessageType.USER,
    hasAttachment: false,
    edited: false,
    isDeleted,
    showInChannel: true,
    createdAt: index,
  }),
});

describe('toAgentThreadRows', () => {
  it('lists at most seven threads', () => {
    const rows = toAgentThreadRows(Array.from({ length: 12 }, (_, index) => thread(index)));
    expect(rows.map(row => row.conversationId)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
  });

  it('fills the seven from later threads when one was deleted', () => {
    const rows = toAgentThreadRows(
      Array.from({ length: 9 }, (_, index) => thread(index, index === 1)),
    );
    expect(rows).toHaveLength(7);
    expect(rows.map(row => row.conversationId)).not.toContain('c1');
  });

  it('keeps a short list whole', () => {
    expect(toAgentThreadRows([thread(0), thread(1)])).toHaveLength(2);
  });
});

describe('ticket threads', () => {
  const ticketMd = serializeTicketMd({
    id: 't1',
    title: 'Fix login',
    description: null,
    statusV2: 'OPEN' as never,
    priority: 'MEDIUM' as never,
    assignedTo: null,
    createdBy: 'u1',
    createdAt: 1,
    eta: null,
    xyneId: 'XYNE-1',
    stageName: null,
    ticketType: null,
    channelId: 'ch1',
    conversationId: 'c1',
  });

  it('shows the ticket title and cannot be renamed', () => {
    const row = toAgentThreadRow({
      ...source('Old custom name'),
      ticketId: 't1',
      ticket_md: ticketMd,
    });
    expect(row).toMatchObject({ text: 'Fix login', customTitle: '', isTicket: true });
  });

  it('keeps a plain thread renamable', () => {
    expect(toAgentThreadRow(source('Launch plan'))?.isTicket).toBe(false);
  });
});
