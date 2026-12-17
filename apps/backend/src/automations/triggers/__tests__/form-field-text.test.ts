const matchKeywordsSafe = jest.fn();
jest.mock('@/services/encryption/unreadableBuilder', () => ({ matchKeywordsSafe }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/events/emitDomainEvent', () => ({ emitDomainEvent: jest.fn() }));
jest.mock('../ticket-context', () => ({
  TicketContextSchema: jest.requireActual('zod').z.object({}),
  matchTicketScopeFilters: () => true,
  hydrateTicketBoundPayload: jest.fn(),
}));

import { UnreadableString } from '@xyne/spec';
import { formFieldChangesPayload } from '../form-field-text';
import { ticketCreatedTrigger } from '../ticket-created.trigger';
import { ticketUpdatedTrigger } from '../ticket-updated.trigger';

const text = UnreadableString.make('ENC:v1|dek|refund');
const payload = {
  ...formFieldChangesPayload({
    reason: { previousValue: null, newValue: null, text },
    amount: { previousValue: 1, newValue: 1500 },
  }),
  changes: {},
};
const contains = (fieldId: string, value: string) => ({ formFieldConditions: [{ fieldId, match: 'contains', value }] });

beforeEach(() => jest.resetAllMocks());

describe.each([
  ['ticket updated', ticketUpdatedTrigger],
  ['ticket created', ticketCreatedTrigger],
])('contains on a text field: %s', (_name, trigger) => {
  const run = async (config: Record<string, unknown>) => {
    const stored = JSON.parse(JSON.stringify(await trigger.projectPayload(config, payload, 'w1')));
    return { stored, fired: trigger.matchFilters(config, stored) };
  };

  it.each([true, false])('stores only whether the word matched: %s', async matched => {
    matchKeywordsSafe.mockResolvedValue(new Map(matched ? [['reason', ['refund']]] : []));
    const { stored, fired } = await run(contains('reason', ' refund '));
    expect(matchKeywordsSafe).toHaveBeenCalledWith(text, new Map([['reason', ['refund']]]), { workspaceId: 'w1' });
    expect(stored).toEqual({
      changes: {},
      formFieldChanges: { reason: { previousValue: null, newValue: null }, amount: { previousValue: 1, newValue: 1500 } },
      formFieldTextMatched: matched,
    });
    expect(fired).toBe(matched);
  });

  it('a failed check only makes its own condition not match', async () => {
    matchKeywordsSafe.mockRejectedValue(new Error('service down'));
    expect((await run(contains('reason', 'refund'))).fired).toBe(false);
    const { formFieldConditions } = contains('reason', 'refund');
    const changed = { fieldId: 'amount', match: 'changed' };
    expect((await run({ formFieldConditions: [...formFieldConditions, changed] })).fired).toBe(true);
  });

  it('matches any other field as before, without the encryption service', async () => {
    expect((await run(contains('amount', '50'))).fired).toBe(true);
    expect((await run(contains('amount', '7'))).fired).toBe(false);
    expect(matchKeywordsSafe).not.toHaveBeenCalled();
  });

  it('fires on any change of a text field', async () => {
    expect((await run({ formFieldConditions: [{ fieldId: 'reason', match: 'changed' }] })).fired).toBe(true);
    expect(matchKeywordsSafe).not.toHaveBeenCalled();
  });
});
