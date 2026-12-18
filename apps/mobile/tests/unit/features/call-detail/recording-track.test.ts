import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  firstMarkIndex,
  recordedSeconds,
  recordingIndexAt,
  trackFraction,
  trackMarks,
  trackSegments,
} from '../../../../src/features/call-detail/model/recording-track';
import type {
  MarkedItem,
  RecordedSpan,
} from '../../../../src/features/call-detail/utils/call-detail-format';

const span = (recordingId: string, startSeconds: number, endSeconds: number): RecordedSpan => ({
  recordingId,
  startSeconds,
  endSeconds,
  name: null,
  kind: 'audio',
  recordingType: 'AUDIO_ONLY',
});

const mark = (type: MarkedItem['type'], timestampSeconds: number): MarkedItem => ({
  type,
  text: '',
  timestampSeconds,
});

describe('trackFraction', () => {
  it('places a moment along the call', () => {
    assert.equal(trackFraction(630, 2520), 0.25);
  });

  it('keeps a moment on the track', () => {
    assert.equal(trackFraction(-5, 100), 0);
    assert.equal(trackFraction(150, 100), 1);
  });

  it('is the start for a call with no length', () => {
    assert.equal(trackFraction(10, 0), 0);
  });
});

describe('trackSegments', () => {
  it('turns each part into a start and a width', () => {
    assert.deepEqual(trackSegments([span('a', 0, 50), span('b', 75, 100)], 100), [
      { recordingId: 'a', start: 0, width: 0.5 },
      { recordingId: 'b', start: 0.75, width: 0.25 },
    ]);
  });

  it('cuts a part that runs past the call', () => {
    const [cut] = trackSegments([span('a', 80, 140)], 100);
    assert.equal(cut?.start, 0.8);
    assert.ok(Math.abs((cut?.width ?? 0) - 0.2) < 1e-9);
  });
});

describe('trackMarks', () => {
  it('keeps each mark and adds its place', () => {
    assert.deepEqual(trackMarks([mark('decision', 25)], 100), [
      { type: 'decision', text: '', timestampSeconds: 25, at: 0.25 },
    ]);
  });
});

describe('recordedSeconds', () => {
  it('adds the parts up', () => {
    assert.equal(recordedSeconds([span('a', 0, 60), span('b', 100, 130)]), 90);
  });
});

describe('recordingIndexAt', () => {
  const parts = [span('a', 10, 20), span('b', 40, 60)];

  it('plays the part that holds the moment', () => {
    assert.equal(recordingIndexAt(parts, 45), 1);
  });

  it('plays the next part for a moment between them', () => {
    assert.equal(recordingIndexAt(parts, 30), 1);
  });

  it('plays the last part for a moment after them all', () => {
    assert.equal(recordingIndexAt(parts, 90), 1);
  });

  it('has nothing to play without a recording', () => {
    assert.equal(recordingIndexAt([], 10), null);
  });
});

describe('firstMarkIndex', () => {
  it('starts on the first decision', () => {
    assert.equal(firstMarkIndex([mark('moment', 5), mark('decision', 9)]), 1);
  });

  it('starts on the first mark when there is no decision', () => {
    assert.equal(firstMarkIndex([mark('action', 5), mark('moment', 9)]), 0);
  });

  it('has none to show without marks', () => {
    assert.equal(firstMarkIndex([]), null);
  });
});
