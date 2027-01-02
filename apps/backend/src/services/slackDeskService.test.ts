const findByIds = jest.fn();
const slack = jest.fn();
jest.mock('@prisma/client', () => ({ Prisma: {} }));
jest.mock('@xyne/shared', () => ({ EmailType: {}, ActivityType: {}, AttachmentEntityType: {} }));
jest.mock('@xyne/spec', () => ({}));
jest.mock('@/services/encryption/egress', () => ({ sendExternal: slack, uploadSlackFile: slack, isEgressGatewayOn: () => true }));
jest.mock('@/services/storage', () => ({}));
jest.mock('@/database/repositories', () => ({ repositories: { messageAttachments: { findByIds } } }));
jest.mock('@/services/encryption/unreadableBuilder', () => ({}));
jest.mock('@/services/callAi/gatewayLlm', () => ({}));
jest.mock('@/database/client', () => ({ DatabaseClient: { getInstance: () => ({}) } }));
jest.mock('@/framework/api', () => ({
  ContractError: class extends Error {
    constructor(readonly status: number, readonly body: { error: string }) { super(body.error); }
  },
}));
jest.mock('@/database/repositories/conversationRepository', () => ({
  ConversationRepository: class { findById = async () => ({ channelId: 'desk', workspaceId: 'ws' }); },
}));
// No emails: a reply that passes the attachment check stops at the next step.
jest.mock('@/database/repositories/emailRepository', () => ({
  EmailRepository: class { findByConversationId = async () => []; },
}));
jest.mock('@/services/encryptionService', () => ({}));
jest.mock('@/database/syncTicketEmailCount', () => ({}));
jest.mock('@/integrations/core/deskSources', () => ({}));
jest.mock('@/apps/core/emailUtils', () => ({}));
jest.mock('@/utils/logger', () => ({ logger: {} }));
jest.mock('@/bypassAcl/transactions/slackDeskService', () => ({}));

import { slackDeskService } from './slackDeskService';

const mine = { id: 'a', uploadedByUserId: 'me', entityId: 'pending-email:conv' };
const reply = (attachmentIds: string[]) =>
  slackDeskService.sendSlackReply({ conversationId: 'conv', body: undefined, userId: 'me', attachmentIds });

it.each([
  ["another user's file", [{ ...mine, uploadedByUserId: 'other' }]],
  ['a file pending for another conversation', [{ ...mine, entityId: 'pending-email:other' }]],
  ['a file already on a message', [{ ...mine, entityId: 'message' }]],
  ['a missing file', []],
])('refuses %s and sends nothing', async (_name, rows) => {
  findByIds.mockResolvedValue(rows);
  await expect(reply(['a'])).rejects.toMatchObject({ status: 403 });
  expect(slack).not.toHaveBeenCalled();
});

it("accepts the sender's own pending file, even when listed twice", async () => {
  findByIds.mockResolvedValue([mine]);
  await expect(reply(['a', 'a'])).rejects.toThrow('No emails in conversation');
});
