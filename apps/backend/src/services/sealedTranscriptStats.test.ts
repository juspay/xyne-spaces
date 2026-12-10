import { boundSealedTranscriptStats, SEALED_MAX_ENTRIES } from './sealedTranscriptStats';

describe('boundSealedTranscriptStats (the metadata is not authenticated)', () => {
  it('passes honest counts through', () => {
    const { stats, clamped } = boundSealedTranscriptStats(
      { entryCount: 40, segmentCount: 12, speakerCount: 3, charCount: 900, durationSeconds: 600, firstTimestamp: 1, lastTimestamp: 2 },
      10_000,
    );
    expect(clamped).toBe(false);
    expect(stats).toEqual({ entryCount: 40, segmentCount: 12, speakerCount: 3, charCount: 900, durationSeconds: 600, firstTimestamp: 1, lastTimestamp: 2 });
  });

  it('bounds counts by what the object can hold, so a huge one cannot exhaust memory', () => {
    const { stats, clamped } = boundSealedTranscriptStats({ entryCount: 1e9, segmentCount: 1e9 }, 1600);
    expect(clamped).toBe(true);
    expect(stats.entryCount).toBe(100);
    expect(stats.segmentCount).toBe(100);
  });

  it('has a hard ceiling whatever the object size', () => {
    const { stats } = boundSealedTranscriptStats({ entryCount: 1e9, segmentCount: 1e9 }, 1e12);
    expect(stats.entryCount).toBe(SEALED_MAX_ENTRIES);
    expect(stats.segmentCount).toBe(SEALED_MAX_ENTRIES);
  });

  it('makes counts non-negative integers', () => {
    const { stats, clamped } = boundSealedTranscriptStats({ entryCount: -5, segmentCount: 2.7 }, 10_000);
    expect(clamped).toBe(true);
    expect(stats.entryCount).toBe(0);
    expect(stats.segmentCount).toBe(2);
  });

  it('treats a non-number as zero and leaves an absent segmentCount absent', () => {
    const { stats } = boundSealedTranscriptStats({ entryCount: '40' }, 10_000);
    expect(stats.entryCount).toBe(0);
    expect(stats).not.toHaveProperty('segmentCount');
  });
});
