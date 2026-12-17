jest.mock('@/config/env', () => ({ config: { formFieldTextHashKey: 'ab'.repeat(32) } }));

import { FormFieldType } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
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

  it('compares sealed text by its hash, without reading it', () => {
    const text = { value: UnreadableString.make('ENC:v1|dek|x'), textHash: formEntityValueTextHash('Refund') };
    expect(sameStoredValue(text, 'REFUND')).toBe(true);
    expect(sameStoredValue(text, 'Delay')).toBe(false);
    expect(sameStoredValue(text, null)).toBe(false);
  });

  it('sees a change of case only while the text is readable', () => {
    const text = { value: 'Refund', textHash: formEntityValueTextHash('Refund') };
    expect(sameStoredValue(text, 'Refund')).toBe(true);
    expect(sameStoredValue(text, 'REFUND')).toBe(false);
    expect(sameStoredValue({ value: 5, textHash: null }, 5)).toBe(true);
  });
});
