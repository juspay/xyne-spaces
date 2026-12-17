import { ActivityType, FormFieldType } from '@xyne/shared';
import { UnreadableString, openForEncryptionService } from '@xyne/spec';

jest.mock('@/config/env', () => ({ config: { enc: { apiClientEncryptionEnabled: false }, otel: { serviceName: 'test' } } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: jest.fn() }));
const create = jest.fn();
jest.mock('@/database/client', () => ({
  DatabaseClient: {
    getInstance: () => ({
      ticket: { findUnique: async () => ({ workspaceId: 'w1' }) },
      ticketActivity: { create: (args: unknown) => create(args) },
    }),
  },
}));

import { createTicketCustomFieldActivity } from '@/services/ticketCustomFieldActivityService';
import { customFieldActivityRows } from '../customFieldActivity';

const open = (value: unknown) => JSON.parse(openForEncryptionService(value as UnreadableString));
const change = { ticketId: 't1', fieldName: 'Notes', fieldType: FormFieldType.STRING, updatedBy: 'u1' };

describe('custom field activity', () => {
  beforeEach(() => create.mockClear());

  it('seals text changes and leaves other types plain, in order', async () => {
    const rows = await customFieldActivityRows(
      [
        { fieldName: 'Team', fieldType: FormFieldType.SINGLE_SELECT, oldValue: null, newValue: 'opt1' },
        { fieldName: 'Notes', fieldType: FormFieldType.STRING, oldValue: 'a', newValue: 'b', isAutomation: true },
      ],
      'w1',
    );
    expect(rows[0]).toEqual({
      activityType: ActivityType.METADATA,
      value: { field: 'customField', fieldName: 'Team', oldValue: null, newValue: 'opt1' },
    });
    expect(rows[1].activityType).toBe(ActivityType.CUSTOM_FIELD);
    expect(rows[1].value).toBeInstanceOf(UnreadableString);
    expect(open(rows[1].value)).toEqual({ field: 'customField', fieldName: 'Notes', oldValue: 'a', newValue: 'b', isAutomation: true });
  });

  it('logs a change between sealed values', async () => {
    await createTicketCustomFieldActivity({ ...change, oldValue: UnreadableString.make('a'), newValue: UnreadableString.make('b') });
    expect(create).toHaveBeenCalledTimes(1);
    expect(open(create.mock.calls[0][0].data.value)).toMatchObject({ oldValue: 'a', newValue: 'b' });
  });

  it('logs a cleared text', async () => {
    await createTicketCustomFieldActivity({ ...change, oldValue: 'a', newValue: null });
    expect(open(create.mock.calls[0][0].data.value)).toMatchObject({ oldValue: 'a', newValue: null });
  });

  it('skips a text that did not change, sealed or not', async () => {
    await createTicketCustomFieldActivity({ ...change, oldValue: UnreadableString.make('a'), newValue: 'a' });
    await createTicketCustomFieldActivity({ ...change, oldValue: 'a ', newValue: 'a' });
    expect(create).not.toHaveBeenCalled();
  });
});
