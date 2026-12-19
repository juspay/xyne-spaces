import { ActivityType, FormFieldType } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';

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

const change = { ticketId: 't1', fieldName: 'Notes', fieldType: FormFieldType.STRING, updatedBy: 'u1' };

describe('custom field activity', () => {
  beforeEach(() => create.mockClear());

  it('logs a text change without its text, and other types with their values, in order', () => {
    const rows = customFieldActivityRows([
      { fieldName: 'Team', fieldType: FormFieldType.SINGLE_SELECT, oldValue: null, newValue: 'opt1' },
      { fieldName: 'Notes', fieldType: FormFieldType.STRING, oldValue: 'a', newValue: 'b', isAutomation: true },
    ]);
    expect(rows[0]).toEqual({
      activityType: ActivityType.METADATA,
      value: { field: 'customField', fieldName: 'Team', oldValue: null, newValue: 'opt1' },
    });
    expect(rows[1]).toEqual({
      activityType: ActivityType.CUSTOM_FIELD,
      value: { field: 'customField', fieldName: 'Notes', isAutomation: true, change: 'updated' },
    });
  });

  it('logs a change between UnreadableString values as updated, with no text', async () => {
    await createTicketCustomFieldActivity({ ...change, oldValue: UnreadableString.make('a'), newValue: UnreadableString.make('b') });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data.value).toEqual({ field: 'customField', fieldName: 'Notes', change: 'updated' });
  });

  it('logs a set and a cleared text', async () => {
    await createTicketCustomFieldActivity({ ...change, oldValue: null, newValue: 'b' });
    await createTicketCustomFieldActivity({ ...change, oldValue: 'a', newValue: null });
    expect(create.mock.calls.map((call) => call[0].data.value.change)).toEqual(['set', 'cleared']);
  });

  it('skips a text that did not change, sealed or not', async () => {
    await createTicketCustomFieldActivity({ ...change, oldValue: UnreadableString.make('a'), newValue: 'a' });
    await createTicketCustomFieldActivity({ ...change, oldValue: 'a ', newValue: 'a' });
    expect(create).not.toHaveBeenCalled();
  });
});
