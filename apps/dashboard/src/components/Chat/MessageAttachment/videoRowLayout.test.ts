import { describe, expect, it } from 'vitest';
import { getVideoRatio, getVideoRowLayout } from './videoRowLayout';

describe('getVideoRatio', () => {
  it('uses the stored size', () => {
    expect(getVideoRatio({ width: 1280, height: 720 })).toBeCloseTo(16 / 9);
  });

  it('falls back to 16:9 when the size is missing', () => {
    expect(getVideoRatio({})).toBeCloseTo(16 / 9);
    expect(getVideoRatio({ width: 0, height: 720 })).toBeCloseTo(16 / 9);
    expect(getVideoRatio({ width: null, height: null })).toBeCloseTo(16 / 9);
  });

  it('keeps extreme shapes within limits', () => {
    expect(getVideoRatio({ width: 100, height: 1000 })).toBe(0.5);
    expect(getVideoRatio({ width: 4000, height: 100 })).toBe(2.5);
  });
});

describe('getVideoRowLayout', () => {
  it('caps a single wide video at 480px wide', () => {
    expect(getVideoRowLayout([{ width: 1280, height: 720 }]).maxWidth).toBe(480);
  });

  it('lets a single tall video stay 360px tall', () => {
    expect(getVideoRowLayout([{ width: 360, height: 720 }]).maxWidth).toBe(180);
  });

  it('gives each video a width range between 188px and 360px tall', () => {
    expect(
      getVideoRowLayout([
        { width: 1280, height: 640 },
        { width: 360, height: 720 },
      ]),
    ).toMatchObject({
      items: [
        { ratio: 2, minWidth: 376, maxWidth: 720, video: { width: 1280, height: 640 } },
        { ratio: 0.5, minWidth: 94, maxWidth: 180, video: { width: 360, height: 720 } },
      ],
      maxWidth: 908,
    });
  });

  it('returns nothing for no videos', () => {
    expect(getVideoRowLayout([])).toEqual({ items: [], maxWidth: 0 });
  });
});
