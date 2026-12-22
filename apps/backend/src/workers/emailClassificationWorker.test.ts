const findTicket = jest.fn();
const findEmail = jest.fn();
const findGroup = jest.fn();
const classify = jest.fn();
const storeOnTicket = jest.fn();

jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/queues/emailClassificationQueue', () => ({ emailClassificationQueue: {} }));
jest.mock('@/services/emailClassificationService', () => ({
  EmailClassificationService: jest.fn().mockImplementation(() => ({ classify, storeOnTicket, resolveUserGroup: jest.fn() })),
}));
jest.mock('@/types/classification', () => ({ buildEmailMetadata: jest.fn(() => ({})) }));
jest.mock('@/database/client', () => ({
  DatabaseClient: {
    getInstance: () => ({
      ticket: { findUnique: findTicket },
      email: { findUnique: findEmail },
      userGroup: { findFirst: findGroup },
    }),
  },
}));
jest.mock('@/utils/assignmentEngine', () => ({ evaluateAssignmentRule: jest.fn(), AssignmentType: {} }));
jest.mock('@/services/ticketAssignmentService', () => ({ ticketAssignmentService: {}, primaryUserIdOf: jest.fn() }));
jest.mock('@/utils/workloadUtils', () => ({ handleTicketAssignmentChange: jest.fn(), syncUserWorkload: jest.fn() }));
jest.mock('@/utils/ticketMd', () => ({ syncConversationTicketMdFromPrismaTicket: jest.fn() }));
jest.mock('@/services/assignmentDrainService', () => ({
  boardUsesRoleSlots: jest.fn(),
  queueTicketForAutoAssign: jest.fn(),
  rescoreQueuedTicket: jest.fn(),
}));
jest.mock('@/services/activity/activityService', () => ({ activityService: {} }));
jest.mock('@/automations/triggers/ticket-updated.trigger', () => ({ emitTicketUpdated: jest.fn() }));
jest.mock('@/bypassAcl/emailFetchServices', () => ({ classifyAndAssignTicket: jest.fn() }));
jest.mock('@/automations/steps/automations-bot', () => ({ getAutomationsBotUserId: jest.fn(async () => 'bot-1') }));
jest.mock('@/bypassAcl/tenantUtils', () => ({ resolveWorkspaceIdFromModel: jest.fn() }));
jest.mock('@xyne/shared', () => ({
  ActivityClassification: {},
  ActivityType: {},
  EmailType: {},
  TicketStatusV2: { COMPLETED: 'COMPLETED', CANCELLED: 'CANCELLED', TODO: 'TODO', STARTED: 'STARTED' },
}));

import type Bull from 'bull';
import type { EmailClassificationJobData } from '@/queues/emailClassificationQueue';
import { EmailClassificationWorker } from './emailClassificationWorker';

const job = (data: Partial<EmailClassificationJobData> = {}) =>
  ({
    id: 'job-1',
    data: { ticketId: 't-1', channelId: 'ch-1', emailId: 'e-1', groupId: null, runAssignment: false, ...data },
  }) as Bull.Job<EmailClassificationJobData>;

const email = { subject: 's', body: 'b', from: 'a@example.com', to: [], cc: [], bcc: [], replyTo: [], createdAt: new Date(), type: 'DEFAULT' };

const worker = new EmailClassificationWorker();

beforeEach(() => {
  jest.clearAllMocks();
  classify.mockResolvedValue(null);
});

describe('email classification job', () => {
  it('is skipped when the ticket is not in the job channel', async () => {
    findTicket.mockResolvedValue({ channelId: 'ch-2', conversationId: 'conv-1' });

    await worker.classifyAndAssign(job(), 'ws-1');

    expect(findEmail).not.toHaveBeenCalled();
    expect(classify).not.toHaveBeenCalled();
    expect(storeOnTicket).not.toHaveBeenCalled();
  });

  it('is skipped when the email is not in the ticket conversation', async () => {
    findTicket.mockResolvedValue({ channelId: 'ch-1', conversationId: 'conv-1' });
    findEmail.mockResolvedValue({ ...email, conversationId: 'conv-2' });

    await worker.classifyAndAssign(job(), 'ws-1');

    expect(classify).not.toHaveBeenCalled();
    expect(storeOnTicket).not.toHaveBeenCalled();
  });

  it('is skipped when the ticket is gone', async () => {
    findTicket.mockResolvedValue(null);

    await worker.classifyAndAssign(job(), 'ws-1');

    expect(findEmail).not.toHaveBeenCalled();
    expect(classify).not.toHaveBeenCalled();
  });

  it('classifies when the channel and the email are the ticket own', async () => {
    findTicket.mockResolvedValueOnce({ channelId: 'ch-1', conversationId: 'conv-1' }).mockResolvedValueOnce(null);
    findEmail.mockResolvedValue({ ...email, conversationId: 'conv-1' });

    await worker.classifyAndAssign(job(), 'ws-1');

    expect(classify).toHaveBeenCalledTimes(1);
    expect(classify.mock.calls[0][0]).toBe('ch-1');
    expect(findEmail.mock.calls[0][0].select.conversationId).toBe(true);
  });

  it('still ignores a group that is not in the workspace', async () => {
    findGroup.mockResolvedValue(null);
    findTicket.mockResolvedValueOnce({ channelId: 'ch-1', conversationId: 'conv-1' }).mockResolvedValueOnce(null);
    findEmail.mockResolvedValue({ ...email, conversationId: 'conv-1' });

    await worker.classifyAndAssign(job({ groupId: 'g-other' }), 'ws-1');

    expect(findGroup).toHaveBeenCalledWith({ where: { id: 'g-other', workspaceId: 'ws-1' }, select: { id: true } });
  });
});
