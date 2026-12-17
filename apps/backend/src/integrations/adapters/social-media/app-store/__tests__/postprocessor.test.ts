import { UnreadableString } from '@xyne/spec';

const findFormEntityValues = jest.fn();
const sync = jest.fn();
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/database/client', () => ({ db: { ticket: { findFirst: async () => ({ id: 't1' }) } } }));
jest.mock('@/database/repositories/formEntityValueRepository', () => ({ findFormEntityValues: (...args: unknown[]) => findFormEntityValues(...args) }));
jest.mock('@/utils/fieldDefinition', () => ({
  resolveFieldDefinitionsByIds: async () => new Map([['f1', { fieldName: 'App Store Response State' }], ['f2', { fieldName: 'App Store App' }]]),
}));
jest.mock('@/utils/formEntityValueHash', () => ({ textHashOrNull: (text: string) => `h:${text.trim().toLowerCase()}` }));
jest.mock('@/integrations/core/basePostprocessor', () => ({ BasePostprocessor: class {} }));
jest.mock('../../ticketCustomFields', () => ({ syncSocialMediaTicketCustomFields: (context: unknown) => sync(context) }));

import { AppStoreReviewsPostprocessor } from '../postprocessor';
import { APP_STORE_RESPONSE_STATE_STALE } from '../constants';

const syncedFields = async (stored: string | null, sealed: boolean) => {
  findFormEntityValues.mockResolvedValue([
    ...(stored === null
      ? []
      : [{ fieldId: 'f1', value: sealed ? UnreadableString.make(stored) : stored, textHash: `h:${stored.toLowerCase()}` }]),
    { fieldId: 'f2', value: 'My app', textHash: 'h:my app' },
  ]);
  sync.mockClear();
  await new AppStoreReviewsPostprocessor().process({
    conversationId: 'c1',
    normalizedData: { metadata: {}, ticketCustomFields: [{ fieldName: 'App Store Response State', value: 'PENDING_PUBLISH' }, { fieldName: 'App Store App', value: 'My app' }] },
  } as never);
  return sync.mock.calls[0][0].normalizedData.ticketCustomFields.map((field: { fieldName: string }) => field.fieldName);
};

describe.each([['plain', false], ['sealed', true]])('App Store stale reply marker, %s text', (_, sealed) => {
  it('keeps the marker when it is stored', async () => {
    expect(await syncedFields(APP_STORE_RESPONSE_STATE_STALE, sealed)).toEqual(['App Store App']);
  });

  it('writes the new state over any other state', async () => {
    expect(await syncedFields('PUBLISHED', sealed)).toEqual(['App Store Response State', 'App Store App']);
    expect(await syncedFields(null, sealed)).toEqual(['App Store Response State', 'App Store App']);
  });
});
