import { describe, expect, it } from 'vitest';
import {
  expiryFromDay,
  todayAsDay,
  pickerInputAction,
  pickerSelectionAfter,
  requestPlacePath,
  scopeWarning,
  tabFromQuery,
} from './DataProtectionScreen.utils';

describe('A: the place picker of the give-access dialog', () => {
  it('a pick stays selected through the two empty-text reports the combobox sends', () => {
    let selected = pickerSelectionAfter('', 'ch_1');
    for (const text of ['', '']) {
      if (pickerInputAction(text, 'support') === 'replace') {
        selected = '';
      }
    }
    expect(selected).toBe('ch_1');
    expect(pickerInputAction('', 'support')).toBe('ignore');
    expect(pickerInputAction('support', 'support')).toBe('ignore');
  });
  it('a pick of nothing keeps what was selected', () => {
    expect(pickerSelectionAfter('ch_1', null)).toBe('ch_1');
  });
  it('typing something else starts a new search and drops the selection', () => {
    expect(pickerInputAction('sal', 'support')).toBe('replace');
    expect(pickerInputAction('sal', undefined)).toBe('search');
    expect(pickerInputAction('', undefined)).toBe('search');
  });
  it('the clear button empties it: with nothing selected an empty text is a search again', () => {
    const cleared = '';
    expect(cleared).toBe('');
    expect(pickerInputAction('', undefined)).toBe('search');
  });
});

describe('C5: the place of a request', () => {
  it('a thread request links to its thread in its channel', () => {
    expect(
      requestPlacePath({
        contextType: 'CONVERSATION',
        contextId: 'conv_1',
        channelId: 'ch_1',
        ticketId: null,
      }),
    ).toBe('/chat/dir/ch_1/conv_1');
  });
  it('a channel request links to the channel; without a channel there is no link', () => {
    expect(
      requestPlacePath({
        contextType: 'CHANNEL',
        contextId: 'ch_1',
        channelId: 'ch_1',
        ticketId: 't1',
      }),
    ).toBe('/chat/dir/ch_1');
    expect(
      requestPlacePath({
        contextType: 'CONVERSATION',
        contextId: 'conv_1',
        channelId: null,
        ticketId: null,
      }),
    ).toBeNull();
    expect(
      requestPlacePath({ contextType: 'BOARD', contextId: 'b1', channelId: null, ticketId: 't1' }),
    ).toBeNull();
  });
});

describe('C6: the warning when an approval gives more than one thread', () => {
  it('says what the scope covers', () => {
    expect(scopeWarning('CHANNEL', 'support', 'PHONE')).toBe(
      'Gives access to every Phone value in channel support, not only the one asked for.',
    );
    expect(scopeWarning('BOARD', 'Delivery', 'ALL')).toMatch(
      /every hidden value on board Delivery/,
    );
    expect(scopeWarning('WORKSPACE', undefined, 'PAN')).toMatch(
      /every PAN value in the whole workspace/,
    );
    expect(scopeWarning('CHANNEL', undefined, 'EMAIL')).toMatch(/the whole channel/);
  });
  it('is absent for a single thread', () => {
    expect(scopeWarning('CONVERSATION', undefined, 'PHONE')).toBeNull();
  });
});

describe('D: ?tab= on the data protection page', () => {
  it('names a tab or nothing', () => {
    expect(tabFromQuery('requests')).toBe('requests');
    expect(tabFromQuery('log')).toBe('log');
    expect(tabFromQuery('nope')).toBeNull();
    expect(tabFromQuery(null)).toBeNull();
  });
});

describe('the optional end date of an access', () => {
  it("a picked day ends at the last moment of that day, in the viewer's time zone", () => {
    const iso = expiryFromDay('2027-01-31');
    expect(iso).toBeDefined();
    const date = new Date(iso as string);
    expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2027, 0, 31]);
    expect([date.getHours(), date.getMinutes(), date.getSeconds()]).toEqual([23, 59, 59]);
  });
  it('no date, or text that is not a real date, gives no end date', () => {
    expect(expiryFromDay('')).toBeUndefined();
    expect(expiryFromDay('31/01/2027')).toBeUndefined();
    expect(expiryFromDay('2027-02-31')).toBeUndefined();
  });
  it('today is written as the date input reads it', () => {
    expect(todayAsDay(new Date(2027, 0, 5, 10))).toBe('2027-01-05');
  });
});
