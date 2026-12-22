const findMessage = jest.fn();
const updateMessage = jest.fn();
const findChannel = jest.fn();
const findParticipant = jest.fn();
const ptx = {
  delayedMessage: { findUnique: findMessage, update: updateMessage },
  channel: { findUnique: findChannel },
  channelParticipant: { findUnique: findParticipant },
};

jest.mock('../base', () => ({
  transaction: jest.fn((_tables: unknown, _reason: unknown, _prisma: unknown, fn: (tx: unknown) => unknown) => fn(ptx)),
}));

import { DELAYED_MESSAGE_EARLY_TOLERANCE_MS, processJobTx } from './delayedMessageWorker';

const message = (scheduledFor: number) => ({
  id: 'dm-1',
  status: 'PENDING',
  channelId: 'ch-1',
  senderId: 'u-1',
  conversationId: null,
  content: 'hello',
  hasAttachment: false,
  scheduledFor,
});

beforeEach(() => {
  jest.clearAllMocks();
  findChannel.mockResolvedValue({ id: 'ch-1', isArchived: false });
  findParticipant.mockResolvedValue({ channelId: 'ch-1', userId: 'u-1' });
});

describe('delayed message claim', () => {
  it('leaves a message whose scheduled time has not come unclaimed', async () => {
    const scheduledFor = Date.now() + 60 * 60 * 1000;
    findMessage.mockResolvedValue(message(scheduledFor));

    expect(await processJobTx({}, 'dm-1')).toEqual({ kind: 'not_due', scheduledFor });
    expect(updateMessage).not.toHaveBeenCalled();
  });

  it('claims a message whose scheduled time has passed', async () => {
    findMessage.mockResolvedValue(message(Date.now() - 1000));

    expect((await processJobTx({}, 'dm-1')).kind).toBe('ready');
    expect(updateMessage).toHaveBeenCalledWith({ where: { id: 'dm-1' }, data: { status: 'SENDING' } });
  });

  it('claims a message a little ahead of the clock', async () => {
    findMessage.mockResolvedValue(message(Date.now() + DELAYED_MESSAGE_EARLY_TOLERANCE_MS / 2));

    expect((await processJobTx({}, 'dm-1')).kind).toBe('ready');
  });

  it('still skips a message that was already sent', async () => {
    findMessage.mockResolvedValue({ ...message(Date.now() + 60 * 60 * 1000), status: 'SENT' });

    expect(await processJobTx({}, 'dm-1')).toEqual({ kind: 'terminal', status: 'SENT' });
  });
});
