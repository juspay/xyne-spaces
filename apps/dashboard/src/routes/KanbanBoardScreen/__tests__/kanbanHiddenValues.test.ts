import { describe, expect, it } from 'vitest';
import { FormFieldType } from '@xyne/shared';
import {
  HIDDEN_VALUE_GROUP,
  canSeedGroupValue,
  countsNeedRefetchForHiddenValues,
  hiddenValueGroupKey,
  hiddenValueGroupName,
  holdsTokenText,
  isTextHashGroupKey,
} from '../kanbanHiddenValues';

const token = (fill: string): string =>
  `⟦dlp1.PHONE.form_value.fev_${fill}.${fill.repeat(22)}.${fill.repeat(43)}⟧`;
const HASH = 'ab'.repeat(32);

describe('hidden values on a board', () => {
  it('keys a hidden value on its fingerprint, so two tokens of one value are one group', () => {
    expect(hiddenValueGroupKey(token('a'), HASH)).toBe(HASH);
    expect(hiddenValueGroupKey(token('b'), HASH)).toBe(HASH);
  });

  it('puts a hidden value with no fingerprint yet in one plain group, never under its token', () => {
    expect(hiddenValueGroupKey(token('a'), null)).toBe(HIDDEN_VALUE_GROUP);
    expect(hiddenValueGroupKey(token('a'), 'dlp:keep')).toBe(HIDDEN_VALUE_GROUP);
  });

  it('leaves ordinary text to the usual grouping', () => {
    expect(hiddenValueGroupKey('MID 1', HASH)).toBeNull();
    expect(hiddenValueGroupKey(null, HASH)).toBeNull();
  });

  it('names a group by the chip or a plain label, never by a key or a folded token', () => {
    expect(hiddenValueGroupName(HASH, token('a'))).toBe(token('a'));
    expect(hiddenValueGroupName(HASH, HASH)).toBe(HIDDEN_VALUE_GROUP);
    expect(hiddenValueGroupName(HIDDEN_VALUE_GROUP, HIDDEN_VALUE_GROUP)).toBe(HIDDEN_VALUE_GROUP);
    const folded = token('a').toLowerCase();
    expect(hiddenValueGroupName(folded, folded)).toBe(HIDDEN_VALUE_GROUP);
    expect(hiddenValueGroupName('mid 1', 'MID 1')).toBeNull();
  });

  it('sees a token in any letter case', () => {
    expect(holdsTokenText(token('a').toLowerCase())).toBe(true);
    expect(holdsTokenText('⟦dlp1-redacted.CARD.1234⟧')).toBe(true);
    expect(holdsTokenText('refund for order 12')).toBe(false);
    expect(isTextHashGroupKey(HASH)).toBe(true);
    expect(isTextHashGroupKey('mid 1')).toBe(false);
  });

  it('never seeds a new ticket from a hidden-value group', () => {
    expect(canSeedGroupValue(HASH, token('a'))).toBe(false);
    expect(canSeedGroupValue(HIDDEN_VALUE_GROUP, HIDDEN_VALUE_GROUP)).toBe(false);
    expect(canSeedGroupValue('x', token('a').toLowerCase())).toBe(false);
    expect(canSeedGroupValue('mid 1', 'MID 1')).toBe(true);
  });
});

describe('live counts and hidden values', () => {
  const event = (
    value: unknown,
    previous?: unknown,
  ): Parameters<typeof countsNeedRefetchForHiddenValues>[1] => ({
    ticket: { formFieldValues: { f1: value } },
    ...(previous !== undefined && { previousTicket: { formFieldValues: { f1: previous } } }),
  });
  const groupBy = { type: 'formField', fieldId: 'f1', fieldType: FormFieldType.STRING };

  it('refetches under a filter on a hidden value: the event has no fingerprint to match on', () => {
    const request = { filters: { dynamicFields: { f1: [`fp${HASH}`] } } };
    expect(countsNeedRefetchForHiddenValues(request, event('anything'))).toBe(true);
  });

  it('refetches when the grouped field holds a hidden value, now or before', () => {
    expect(countsNeedRefetchForHiddenValues({ groupBy }, event(token('a')))).toBe(true);
    expect(countsNeedRefetchForHiddenValues({ groupBy }, event('MID 1', token('a')))).toBe(true);
  });

  it('applies the delta as before for ordinary values and filters', () => {
    expect(countsNeedRefetchForHiddenValues({ groupBy }, event('MID 1', 'MID 2'))).toBe(false);
    expect(
      countsNeedRefetchForHiddenValues(
        { filters: { dynamicFields: { f1: ['MID 1'] } } },
        event('MID 1'),
      ),
    ).toBe(false);
    expect(countsNeedRefetchForHiddenValues({ groupBy: 'assignee' }, event(token('a')))).toBe(
      false,
    );
  });
});
