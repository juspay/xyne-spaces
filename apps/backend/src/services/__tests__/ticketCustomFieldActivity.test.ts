const create = jest.fn();
const customFieldActivityRows = jest.fn();
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
jest.mock('@/utils/logger', () => ({ logger }));
jest.mock('@/utils/customFieldActivity', () => ({ customFieldActivityRows }));
jest.mock('@/utils/descriptionActivity', () => ({ asUnreadable: (value: unknown) => value, sameUnreadableText: async () => false }));
jest.mock('@/database/client', () => ({
  DatabaseClient: {
    getInstance: () => ({
      ticket: { findUnique: async () => ({ workspaceId: 'w1' }) },
      ticketActivity: { create: (args: unknown) => create(args) },
    }),
  },
}));

import { FormFieldType } from '@xyne/shared';
import { createTicketCustomFieldActivity } from '../ticketCustomFieldActivityService';

const change = {
  ticketId: 't1',
  fieldName: 'Notes',
  fieldType: FormFieldType.STRING,
  oldValue: 'old secret',
  newValue: 'new secret',
  updatedBy: 'u1',
};

it('records a change', async () => {
  customFieldActivityRows.mockResolvedValue([{ activityType: 'CUSTOM_FIELD', value: 'sealed' }]);
  await createTicketCustomFieldActivity(change);
  expect(create).toHaveBeenCalledTimes(1);
  expect(logger.error).not.toHaveBeenCalled();
});

it('logs a failure without the text and does not throw', async () => {
  customFieldActivityRows.mockRejectedValue(new Error('encryption service down'));
  await expect(createTicketCustomFieldActivity(change)).resolves.toBeUndefined();
  expect(logger.error).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain('secret');
});
