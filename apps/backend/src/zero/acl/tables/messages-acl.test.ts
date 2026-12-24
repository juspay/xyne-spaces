jest.mock('@xyne/shared', () => ({
  ChannelVisibility: { PUBLIC: 'PUBLIC' },
  MessageType: { SYSTEM: 'SYSTEM' },
  schema: { tables: {} },
}));

jest.mock('../../queries', () => ({
  zql: {
    messages: {
      where: jest.fn(() => ({ one: jest.fn() })),
    },
    conversations: {
      where: jest.fn(() => ({
        related: jest.fn(() => ({ one: jest.fn() })),
      })),
    },
    channel_participants: {
      where: jest.fn(() => ({
        where: jest.fn(() => ({ one: jest.fn() })),
      })),
    },
  },
}));

import type { Transaction } from '@rocicorp/zero';
import type { Schema } from '@xyne/shared';
import type { QueryContext } from '../core/types';
import { MessagesACL } from './messages-acl';

const context: QueryContext = {
  userID: 'user-1',
  workspaceId: 'workspace-1',
  role: 'MEMBER',
  orgRole: 'MEMBER',
  memberId: 'member-1',
};

function transactionReturning(...rows: unknown[]): Transaction<Schema> {
  return {
    run: jest.fn().mockImplementation(() => Promise.resolve(rows.shift())),
  } as unknown as Transaction<Schema>;
}

function nonParticipantBanner(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    messageId: 'message-1',
    conversationId: 'conversation-1',
    msgType: 'SYSTEM',
    visibleTo: context.userID,
    metadata: { messageSubtype: 'user_not_in_channel' },
    ...overrides,
  };
}

describe('MessagesACL.canDelete', () => {
  const acl = new MessagesACL(context);

  it('allows a user to delete their own non-participant banner', async () => {
    const tx = transactionReturning(
      nonParticipantBanner(),
      { channel: { workspaceId: context.workspaceId } },
    );

    await expect(acl.canDelete({ messageId: 'message-1' }, tx)).resolves.toBeUndefined();
  });

  it('rejects a non-participant banner from another workspace', async () => {
    const tx = transactionReturning(
      nonParticipantBanner(),
      { channel: { workspaceId: 'workspace-2' } },
    );

    await expect(acl.canDelete({ messageId: 'message-1' }, tx)).rejects.toThrow(
      'Message not found in this workspace',
    );
  });
});

jest.mock('@xyne/spec', () => ({ api: { attachments: { claw: {} } } }));
jest.mock('@/framework/api', () => ({
  controller: (_route: unknown, _options: unknown, handler: unknown) => handler,
}));
jest.mock('@/api/clawReader', () => ({
  clawReader: jest.fn(),
  readEach: (rows: unknown[], read: (row: unknown) => unknown) => Promise.all(rows.map(read)),
}));
jest.mock('@/services/attachmentAccessService', () => ({ assertAttachmentAccess: jest.fn() }));

describe('Claw message attachment visibility', () => {
  const { clawAttachments } = jest.requireActual('@/api/attachments/claw/claw.controller');
  const { clawReader } = jest.requireMock('@/api/clawReader');
  const { assertAttachmentAccess } = jest.requireMock('@/services/attachmentAccessService');

  async function page(role: string, owners: object[] = [], selector: object = { ids: ['file'] }, messages: object[] = []) {
    const groupBy = jest.fn().mockResolvedValue(owners);
    const findMany = jest.fn().mockResolvedValue([]);
    const count = jest.fn().mockResolvedValue(4);
    const scope = role === 'GUEST' ? { conversation: { channelId: { in: ['shared'] } } } : {};
    const message = { findMany: jest.fn().mockResolvedValue(messages) };
    clawReader.mockReturnValue({ db: { message, messageAttachment: { groupBy, findMany, count } }, scope: async () => scope });
    const result = await clawAttachments({
      user: { id: context.userID, workspaceId: context.workspaceId, role },
      query: { ...selector, sort: 'desc', limit: 2, offset: 4 },
    });
    expect(groupBy).toHaveBeenCalledWith(expect.objectContaining({ by: ['entityType', 'entityId'] }));
    expect(result).toEqual({ attachments: [], total: 4 });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 2, skip: 4 }));
    const { where } = findMany.mock.calls[0][0];
    expect(count).toHaveBeenCalledWith({ where });
    expect(where).toMatchObject({ workspaceId: context.workspaceId, isDeleted: false });
    const [own, scoped] = where.AND[0].OR;
    expect(own).toEqual({ entityType: 'CHAT', createdBy: context.userID });
    expect(scoped.AND[0]).toEqual(scope);
    return scoped.AND[1].OR;
  }

  it('includes public and joined channels for members', async () => {
    const rules = await page('MEMBER');
    expect(rules).toContainEqual({ entityType: 'CHAT', conversation: { channel: {
      workspaceId: context.workspaceId,
      OR: [
        { visibility: 'PUBLIC', NOT: { scopeType: { in: ['DM', 'GROUP_DM'] } } },
        { participants: { some: { userId: context.userID } } },
      ],
    } } });
    expect(assertAttachmentAccess).not.toHaveBeenCalled();
  });

  it('includes files without a conversation on messages the caller can read', async () => {
    const rules = await page('MEMBER', [], { entityId: ['read', 'other'] }, [{ messageId: 'read' }]);
    expect(rules).toContainEqual({ entityType: 'CHAT', conversationId: null, entityId: { in: ['read'] } });
  });

  it('requires membership for conversation-linked ticket and email files', async () => {
    const rules = await page('MEMBER');
    const linked = rules.find((rule: { entityType: { notIn?: string[] } }) => rule.entityType.notIn);
    expect(linked.entityType.notIn).not.toContain('TICKET');
    expect(linked.entityType.notIn).not.toContain('EMAIL');
    expect(linked.OR).toEqual([
      { conversationId: null },
      { conversation: { channel: { participants: { some: { userId: context.userID } } } } },
    ]);
  });

  it('uses the guest channel scope for chat files by others', async () => {
    const rules = await page('GUEST');
    expect(rules).toContainEqual({ entityType: 'CHAT', conversation: { channel: { workspaceId: context.workspaceId } } });
  });

  it('includes only approved canvas owners', async () => {
    assertAttachmentAccess.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
    const rules = await page('MEMBER', ['first', 'second'].map(entityId => ({
      entityType: 'CANVAS', entityId, _min: { id: 'file', createdBy: 'author' },
    })));
    expect(rules).toContainEqual({ entityType: 'CANVAS', entityId: 'first' });
    expect(rules).not.toContainEqual({ entityType: 'CANVAS', entityId: 'second' });
  });
});
