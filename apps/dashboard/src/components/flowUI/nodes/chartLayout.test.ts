import { describe, expect, it } from 'vitest';
import { BAR_LABEL_ROOM_PX, barLabelPadding, compactValue, pivotSeries } from './chartLayout';

describe('barLabelPadding', () => {
  it('leaves room above the tallest bar for positive values', () => {
    expect(barLabelPadding([21, 34, 29, 40])).toEqual({ top: BAR_LABEL_ROOM_PX, bottom: 0 });
  });

  it('keeps the same room whatever the size of the max value', () => {
    expect(barLabelPadding([1_999_999, 40_000])).toEqual(barLabelPadding([1, 2]));
  });

  it('leaves room below the lowest bar for negative values', () => {
    expect(barLabelPadding([-8, -15])).toEqual({ top: 0, bottom: BAR_LABEL_ROOM_PX });
  });

  it('leaves room on both sides for mixed values', () => {
    expect(barLabelPadding([12, -8, 0])).toEqual({
      top: BAR_LABEL_ROOM_PX,
      bottom: BAR_LABEL_ROOM_PX,
    });
  });

  it('treats zero as a bar that needs a label above it', () => {
    expect(barLabelPadding([0])).toEqual({ top: BAR_LABEL_ROOM_PX, bottom: 0 });
  });
});

describe('pivotSeries', () => {
  it('names a single unnamed series value', () => {
    expect(pivotSeries([{ x: 'Mon', y: 1 }])).toEqual({
      data: [{ x: 'Mon', value: 1 }],
      names: ['value'],
    });
  });

  it('groups named series by x in first-seen order', () => {
    expect(
      pivotSeries([
        { x: 'Wk 1', y: 10, series: 'Opened' },
        { x: 'Wk 1', y: 8, series: 'Closed' },
        { x: 'Wk 2', y: 14, series: 'Opened' },
      ]),
    ).toEqual({
      data: [
        { x: 'Wk 1', Opened: 10, Closed: 8 },
        { x: 'Wk 2', Opened: 14 },
      ],
      names: ['Opened', 'Closed'],
    });
  });
});

describe('compactValue', () => {
  it('shortens thousands and millions', () => {
    expect(compactValue(40)).toBe('40');
    expect(compactValue(40_000)).toBe('40k');
    expect(compactValue(1_250_000)).toBe('1.3m');
    expect(compactValue(-15_500)).toBe('-15.5k');
  });
});
