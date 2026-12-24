import { differenceBetween } from './speechQuality';

describe('how far two transcripts are apart', () => {
  it('is counted in words, whatever their case and punctuation', () => {
    expect(differenceBetween('Ship it on Friday.', 'ship it on friday')).toEqual({ words: 4, share: 0 });
    expect(differenceBetween('ship it on friday', 'ship on monday')).toEqual({ words: 4, share: 0.5 });
    expect(differenceBetween('कल मीटिंग है', 'कल मीटिंग नहीं है')).toEqual({ words: 3, share: 0.333 });
  });

  it('is everything when one is empty, and never more', () => {
    expect(differenceBetween('one two', '')).toEqual({ words: 2, share: 1 });
    expect(differenceBetween('one', 'four other words here')).toEqual({ words: 1, share: 1 });
    expect(differenceBetween('', '')).toEqual({ words: 0, share: 0 });
  });

  it('takes no time for long speech', () => {
    const speech = Array.from({ length: 20_000 }, (_, i) => `word${i % 97}`).join(' ');
    const start = performance.now();
    differenceBetween(speech, `${speech} more`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
