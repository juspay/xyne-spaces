import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  PHOTO_GRID_GAP as GAP,
  PHOTO_GRID_MAX_CELLS,
  PHOTO_GRID_MAX_WIDTH as MAX,
  PHOTO_MAX_ASPECT,
  PHOTO_MIN_ASPECT,
  PHOTO_UNKNOWN_ASPECT,
} from '@/src/features/conversation/constants/message-rows';
import {
  knownAspectRatio,
  mediaMetadata,
  photoGridLayout,
} from '@/src/features/conversation/model/photo-grid';

/** A body wider than the grid, so the grid stops at its own maximum. */
const BODY = MAX + 17;
const HALF = (MAX - GAP) / 2;

describe('photoGridLayout for one photo', () => {
  it('keeps a wide photo its shape across the full width', () => {
    const layout = photoGridLayout(1, 1.6, BODY);
    assert.deepEqual([layout.width, layout.height], [MAX, MAX / 1.6]);
    assert.equal(layout.cropFromTop, false);
  });

  it('cuts a very wide photo at the widest shape', () => {
    const layout = photoGridLayout(1, PHOTO_MAX_ASPECT * 2, BODY);
    assert.deepEqual([layout.width, layout.height], [MAX, MAX / PHOTO_MAX_ASPECT]);
  });

  it('cuts a tall photo at the tallest shape, full height, from the top', () => {
    const layout = photoGridLayout(1, 9 / 19.5, BODY);
    assert.deepEqual([layout.width, layout.height], [MAX * PHOTO_MIN_ASPECT, MAX]);
    assert.equal(layout.cropFromTop, true);
  });

  it('falls back to the unknown shape when the size is unknown', () => {
    const layout = photoGridLayout(1, null, BODY);
    assert.deepEqual([layout.width, layout.height], [MAX, MAX / PHOTO_UNKNOWN_ASPECT]);
  });

  it('shrinks with a narrow body', () => {
    const narrow = MAX - 100;
    const layout = photoGridLayout(1, 1, narrow);
    assert.deepEqual([layout.width, layout.height], [narrow, narrow]);
  });
});

describe('photoGridLayout for several photos', () => {
  it('puts two squares side by side, a gap apart', () => {
    const layout = photoGridLayout(2, 0.5, BODY);
    assert.equal(layout.height, HALF);
    assert.deepEqual(layout.cells[1], { left: HALF + GAP, top: 0, width: HALF, height: HALF });
  });

  it('puts three as one large and two stacked', () => {
    const layout = photoGridLayout(3, null, BODY);
    const [large, top, bottom] = layout.cells;
    assert.ok(large && top && bottom);
    assert.equal(layout.height, (MAX * 2) / 3);
    assert.equal(large.height, layout.height);
    assert.ok(large.width > top.width);
    assert.equal(large.width + GAP + top.width, MAX);
    assert.equal(top.left, large.width + GAP);
    assert.equal(top.height + GAP + bottom.height, layout.height);
    assert.equal(bottom.top, top.height + GAP);
  });

  it('makes four a 2 × 2 square with no count', () => {
    const layout = photoGridLayout(PHOTO_GRID_MAX_CELLS, null, BODY);
    assert.deepEqual([layout.width, layout.height, layout.overflowCount], [MAX, MAX, 0]);
    const far = HALF + GAP;
    assert.deepEqual(layout.cells[3], { left: far, top: far, width: HALF, height: HALF });
  });

  it('shows four of six and counts the other two', () => {
    const layout = photoGridLayout(PHOTO_GRID_MAX_CELLS + 2, null, BODY);
    assert.equal(layout.cells.length, PHOTO_GRID_MAX_CELLS);
    assert.equal(layout.overflowCount, 2);
  });

  it('draws nothing for no photos', () => {
    assert.deepEqual(photoGridLayout(0, null, BODY).cells, []);
  });
});

describe('knownAspectRatio', () => {
  it('keeps a usable shape', () => {
    assert.equal(knownAspectRatio(1.6), 1.6);
  });

  it('calls a missing, zero, negative or infinite shape unknown', () => {
    assert.equal(knownAspectRatio(null), null);
    assert.equal(knownAspectRatio(0), null);
    assert.equal(knownAspectRatio(-1), null);
    assert.equal(knownAspectRatio(Number.POSITIVE_INFINITY), null);
    assert.equal(knownAspectRatio(Number.NaN), null);
  });
});

describe('mediaMetadata', () => {
  it('reads the size, length and thumbnail', () => {
    assert.deepEqual(
      mediaMetadata({ width: 1600, height: 1000, duration: 42, thumbUri: 'file://t' }),
      {
        aspectRatio: 1.6,
        durationSeconds: 42,
        thumbUri: 'file://t',
      },
    );
  });

  it('ignores missing or unusable fields', () => {
    assert.deepEqual(mediaMetadata(null), {
      aspectRatio: null,
      durationSeconds: null,
      thumbUri: null,
    });
    assert.deepEqual(mediaMetadata({ width: 10, height: 0, duration: 'x', thumbUri: '' }), {
      aspectRatio: null,
      durationSeconds: null,
      thumbUri: null,
    });
  });
});
