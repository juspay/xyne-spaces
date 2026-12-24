import { hydrateHitsFromDb } from './hydrateHits';
import { displayFieldLoader } from './displayFields';

jest.mock('@/config/env', () => ({ config: { vespa: { hydrateResultsFromDb: true } } }));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('./displayFields', () => ({ displayFieldLoader: jest.fn(), resolvedChannelNames: jest.fn(async () => new Map()) }));

const hydrated = async (fromDb: string[], fromVespa: string[], options: Parameters<typeof hydrateHitsFromDb>[1] = {}) => {
  jest.mocked(displayFieldLoader).mockReturnValue(async () => new Map([['m1', { ticketFormFieldValues: fromDb }]]));
  const fields: Record<string, unknown> = { docId: 'm1', ticketFormFieldValues: fromVespa };
  await hydrateHitsFromDb({ root: { children: [{ id: 'id:my_content:mail::m1', fields }] } }, { query: 'Chennai', ...options });
  return fields.ticketFormFieldValues;
};

describe('hydrateHitsFromDb list highlights', () => {
  it('marks the value Vespa marked', async () => {
    expect(await hydrated(['Chennai', 'High'], ['<hi>h1</hi>', 'h2'])).toEqual(['<hi>Chennai</hi>', 'High']);
  });

  it('does not move the mark of a left-out sealed field onto another field', async () => {
    expect(await hydrated(['High'], ['<hi>h1</hi>', 'h2'])).toEqual(['High']);
  });

  it('keeps the marks of an encrypted query, and leaves a text they do not fit unmarked', async () => {
    const encrypted = { query: 'ENC:v1|k|x', readable: false };
    expect(await hydrated(['Chennai', 'High'], ['<hi>h1</hi>', 'h2'], encrypted)).toEqual(['<hi>Chennai</hi>', 'High']);
    expect(await hydrated(['Chennai office', 'High'], ['<hi>h1</hi>', 'h2'], encrypted)).toEqual(['Chennai office', 'High']);
  });
});
