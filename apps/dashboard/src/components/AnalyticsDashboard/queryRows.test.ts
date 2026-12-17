import { describe, expect, it } from 'vitest';
import { withTexts } from './queryRows';

const rows = [{ n: 2, City: null }, { n: 1, City: null }, { n: 5 }];
const texts = [
  { row: 0, field: 'City', value: 'Mumbai' },
  { row: 1, field: 'City', value: 'Chennai' },
];

describe('withTexts', () => {
  it('leaves rows without sealed text as they came', () => {
    expect(withTexts(rows, undefined, [{ field: 'City', direction: 'ASC' }])).toBe(rows);
  });

  it('puts each text back in its row, keeping the order', () => {
    expect(withTexts(rows, texts, undefined)).toEqual([
      { n: 2, City: 'Mumbai' },
      { n: 1, City: 'Chennai' },
      { n: 5 },
    ]);
  });

  it('orders by the text, with empty values last going up and first going down', () => {
    const order = (direction: 'ASC' | 'DESC') =>
      withTexts(rows, texts, [{ field: 'City', direction }]).map(row => row['City']);
    expect(order('ASC')).toEqual(['Chennai', 'Mumbai', undefined]);
    expect(order('DESC')).toEqual([undefined, 'Mumbai', 'Chennai']);
  });
});
