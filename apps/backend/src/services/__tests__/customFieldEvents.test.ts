const emitted: Array<{ payload: Record<string, unknown> }> = [];
const ticketUpdates: Array<Record<string, unknown>> = [];

const ticket = { id: 't1', boardId: 'b1', channelId: 'c1', projectId: 'p1', conversationId: null, workspaceId: 'w1', createdBy: 'u1' };
const client = {
  ticket: { findUnique: async () => ticket },
  board: { findUnique: async () => ({ name: 'Board' }) },
  globalField: { findUnique: async () => ({ fieldName: 'Reason', fieldType: 'STRING' }) },
  formFields: { findUnique: async () => null },
};
const stored: { row: Record<string, unknown> } = { row: {} };

jest.mock('@/database/client', () => ({ db: client, DatabaseClient: { getInstance: () => client } }));
jest.mock('@/config/env', () => ({ config: { formFieldTextHashKey: 'ab'.repeat(32) } }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/queues/vespaQueue', () => ({ vespaQueue: { addJob: jest.fn() } }));
jest.mock('@/vespa/src/types', () => ({ mailSchema: 'mail', ticketSchema: 'ticket' }));
jest.mock('@/zero/queries', () => ({ zql: {} }));
jest.mock('@/services/websocketService', () => ({ websocketService: {} }));
jest.mock('@/services/tickets/kanbanCountsSnapshotService', () => ({ buildKanbanCountsSnapshot: async () => null }));
jest.mock('@/services/ticketCustomFieldActivityService', () => ({ createTicketCustomFieldActivity: jest.fn() }));
jest.mock('@/database/tenant/workspace-utils', () => ({ resolveWorkspaceIdFromModel: jest.fn() }));
jest.mock('@/utils/fieldDefinition', () => ({ resolveFieldDefinitionById: async () => null }));
jest.mock('@/apps/controllers/ticketController.helpers', () => ({}));
jest.mock('@/apps/types', () => ({ AppEventType: { ADDITIONAL_FORM_FIELD_UPDATED: 'ADDITIONAL_FORM_FIELD_UPDATED' } }));
jest.mock('@/zero/side-effects/base-handler', () => ({
  BaseSideEffectHandler: class {
    ctx = { userID: 'u1', workspaceId: 'w1' };
  },
}));
jest.mock('@/zero/side-effects/tables/form-entity-value-activity-context', () => ({}));
jest.mock('@/database/repositories/formEntityValueRepository', () => ({
  findFormEntityValue: async () => stored.row,
  findFormEntityValueKeys: async () => [],
}));
jest.mock('@/apps/core/eventSubscriptionUtils', () => ({
  emitEventToChannelApps: async (_channelId: string, event: { payload: Record<string, unknown> }) => void emitted.push(event),
}));
jest.mock('@/automations/triggers/ticket-updated.trigger', () => ({
  emitTicketUpdated: async (params: { formFieldChanges: Record<string, unknown> }) => void ticketUpdates.push(params.formFieldChanges),
}));

import { FormFieldType } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { emitCustomFieldWriteSideEffects } from '@/services/ticketCustomFieldService';
import { formEntityValueTextHash, initTextHashKey } from '@/utils/formEntityValueHash';
import { sealedFieldText } from '@/utils/formEntityValueText';
import { FormEntityValuesSideEffectHandler } from '@/zero/side-effects/tables/form-entity-values-handler';

const sealed = (text: string) => ({ value: UnreadableString.make(`ENC:v1|dek|${text}`), textHash: formEntityValueTextHash(text) });
const plain = (text: string) => ({ value: text, textHash: formEntityValueTextHash(text) });

beforeAll(() => initTextHashKey());
beforeEach(() => {
  emitted.length = 0;
  ticketUpdates.length = 0;
});

const edit = async (previous: { value: unknown; textHash: string | null }, next: { value: unknown; textHash: string | null }) => {
  stored.row = { entityId: 't1', entityType: 'TICKET', fieldId: 'f1', ...next };
  const handler = new FormEntityValuesSideEffectHandler({} as never);
  await handler.onUpdate({
    entityId: 'v1',
    previousValue: { entityId: 't1', entityType: 'TICKET', fieldId: 'f1', ...previous },
  } as never);
};

describe('a form field edited on the ticket screen', () => {
  it('sends plain text as it did before', async () => {
    await edit(plain('Refund'), plain('Chargeback'));
    expect(emitted[0].payload).toMatchObject({ fieldValue: 'Chargeback', previousValue: 'Refund' });
    expect(ticketUpdates[0].f1).toEqual({ previousValue: null, newValue: null, text: UnreadableString.make('Chargeback') });
  });

  it('keeps sealed text sealed for apps and automations', async () => {
    const [before, after] = [sealed('Refund'), sealed('Chargeback')];
    await edit(before, after);
    expect(emitted[0].payload.fieldValue).toBe(after.value);
    expect(emitted[0].payload.previousValue).toBe(before.value);
    expect((ticketUpdates[0].f1 as { text: unknown }).text).toBe(after.value);
  });

  it('does not fire automations when the text is saved again', async () => {
    await edit(plain('Refund'), plain('Refund'));
    await edit(sealed('Refund'), { ...sealed('Refund'), value: UnreadableString.make('ENC:v1|dek|other-nonce') });
    expect(ticketUpdates).toHaveLength(0);
  });
});

describe('a form field written by the backend', () => {
  const change = { fieldId: 'f1', fieldName: 'Reason', fieldType: FormFieldType.STRING, newActualValue: 'Chargeback', newFieldValue: 'Chargeback', hadPreviousValue: true };

  it('sends the sealed previous text as it is', async () => {
    const previousValue = sealed('Refund').value;
    await emitCustomFieldWriteSideEffects('t1', [{ ...change, previousValue, valueChanged: true }], 'u1');
    expect(emitted[0].payload.previousValue).toBe(previousValue);
    expect(ticketUpdates[0].f1).toEqual({ previousValue: null, newValue: null, text: UnreadableString.make('Chargeback') });
  });

  it('keeps a number readable for automations', async () => {
    const amount = { ...change, fieldType: FormFieldType.NUMBER, previousValue: 1, newActualValue: 2, valueChanged: true };
    await emitCustomFieldWriteSideEffects('t1', [amount], 'u1');
    expect(ticketUpdates[0].f1).toEqual({ previousValue: 1, newValue: 2 });
  });

  it('does not fire automations for an unchanged value', async () => {
    await emitCustomFieldWriteSideEffects('t1', [{ ...change, previousValue: 'Chargeback', valueChanged: false }], 'u1');
    expect(emitted).toHaveLength(1);
    expect(ticketUpdates).toHaveLength(0);
  });
});

describe('sealedFieldText', () => {
  it('gives every type as sealed text, and null for no value', () => {
    for (const value of ['Refund', 500, false, ['Auto', 'Cab']]) expect(sealedFieldText(value)).toBeInstanceOf(UnreadableString);
    expect(sealedFieldText(null)).toBeNull();
  });
});
