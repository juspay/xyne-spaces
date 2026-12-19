jest.mock('@/config/env', () => ({ config: { formFieldTextHashKey: 'ab'.repeat(32) } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/database/repositories/formEntityValueRepository', () => ({ findFormEntityValues: jest.fn() }));
jest.mock('@/services/tickets/kanbanQueryBuilder', () => ({ buildKanbanTicketWhere: jest.fn() }));

import { FormFieldType } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { formEntityValueTextHash, initTextHashKey } from '@/utils/formEntityValueHash';
import {
  type FormEntityValueRow,
  filterTicketsByDynamicFields,
  getFormEntityValuesByTicketId,
  getFormFieldGroupKeys,
} from '../kanbanCountsService';

const TEXTS = { t1: 'Refund', t2: 'refund', t3: 'Delay' };
const groupBy = { type: 'formField' as const, fieldId: 'reason', fieldName: 'Reason', fieldType: FormFieldType.STRING };

beforeAll(() => initTextHashKey());

describe.each([
  ['plain', (text: string) => text],
  ['sealed', (text: string) => UnreadableString.make(`ENC:v1|dek|${text}`)],
])('kanban counts over %s text', (_mode, hold) => {
  const rows = (): FormEntityValueRow[] =>
    Object.entries(TEXTS).map(([entityId, text]) => ({
      entityId,
      fieldId: 'reason',
      value: hold(text),
      textHash: formEntityValueTextHash(text),
    }));
  const tickets = Object.keys(TEXTS).map(id => ({ id }));

  it('puts spellings that differ only by case in one group', () => {
    const byTicket = getFormEntityValuesByTicketId(rows());
    const key = (id: string) => getFormFieldGroupKeys(id, groupBy, byTicket)[0].groupKey;
    expect(key('t1')).toBe(key('t2'));
    expect(key('t3')).not.toBe(key('t1'));
  });

  it('names the group with the value as it is held', () => {
    const value = hold('Refund');
    const byTicket = getFormEntityValuesByTicketId([
      { entityId: 't1', fieldId: 'reason', value, textHash: formEntityValueTextHash('Refund') },
    ]);
    expect(getFormFieldGroupKeys('t1', groupBy, byTicket)[0].displayName).toBe(value);
  });

  it('filters by the whole value, ignoring case', () => {
    const matches = (filter: string[]) =>
      filterTicketsByDynamicFields(tickets, { reason: filter }, getFormEntityValuesByTicketId(rows())).map(t => t.id);
    expect(matches(['REFUND'])).toEqual(['t1', 't2']);
    expect(matches(['ref'])).toEqual([]);
  });

  it('groups a ticket without the field under No Value', () => {
    expect(getFormFieldGroupKeys('t9', groupBy, new Map())[0].displayName).toBe('No Value');
  });
});
