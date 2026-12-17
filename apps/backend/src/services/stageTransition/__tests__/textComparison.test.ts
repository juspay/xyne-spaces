jest.mock('@/config/env', () => ({ config: { formFieldTextHashKey: 'ab'.repeat(32) } }));

import { FormFieldType } from '@xyne/shared';
import { formEntityValueTextHash, initTextHashKey, sameStoredValue } from '@/utils/formEntityValueHash';
import { formValuesEqual, hashSubmittedText } from '../visitVersioning';

beforeAll(() => initTextHashKey());

describe('comparing a submitted form with what is stored', () => {
  const types = new Map([
    ['Reason', FormFieldType.STRING],
    ['Amount', FormFieldType.NUMBER],
  ]);
  const stored = () => ({ Reason: formEntityValueTextHash('Refund'), Amount: 5 });

  it.each([
    [{ Reason: ' refund ', Amount: 5 }, true],
    [{ Reason: 'Delay', Amount: 5 }, false],
    [{ Reason: 'Refund', Amount: 6 }, false],
    [{ Reason: '', Amount: 5 }, false],
  ])('%j is unchanged: %s', (submitted, unchanged) => {
    expect(formValuesEqual(hashSubmittedText(submitted, types), stored())).toBe(unchanged);
  });

  it('treats blank text like a field never filled', () => {
    expect(formValuesEqual(hashSubmittedText({ Reason: '  ' }, types), {})).toBe(true);
  });

  it('never reads stored text', () => {
    const text = { value: 'not read', textHash: formEntityValueTextHash('Refund') };
    expect(sameStoredValue(text, FormFieldType.STRING, 'REFUND')).toBe(true);
    expect(sameStoredValue(text, FormFieldType.STRING, 'Delay')).toBe(false);
    expect(sameStoredValue(text, FormFieldType.STRING, null)).toBe(false);
    expect(sameStoredValue({ value: 5, textHash: null }, FormFieldType.NUMBER, 5)).toBe(true);
  });
});
