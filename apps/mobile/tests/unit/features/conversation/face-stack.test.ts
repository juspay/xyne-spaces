import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { cornerDotLayout, stackFaceHoles } from '@/src/features/conversation/model/face-stack';

describe('stackFaceHoles', () => {
  // The call card's 20 faces, 14 apart, corners 7, cut by avatarGap(20) = 1.
  const hole = { x: 13, y: -1, width: 22, height: 22, radius: 8 };

  it('cuts every face but the last under the next one, grown by the gap', () => {
    assert.deepEqual(stackFaceHoles(3, 20, 6, 1, 7, false), [[hole], [hole], []]);
  });

  it('cuts the last face under the "+N" tile, which itself lies under nothing', () => {
    assert.deepEqual(stackFaceHoles(2, 20, 6, 1, 7, true), [[hole], [hole], []]);
  });

  it('cuts nothing out of a lone face', () => {
    assert.deepEqual(stackFaceHoles(1, 20, 6, 1, 7, false), [[]]);
    assert.deepEqual(stackFaceHoles(0, 20, 6, 1, 7, false), []);
  });
});

describe('cornerDotLayout', () => {
  it("hangs the live dot 3 past the tile's corner, its hole the gap wider all round", () => {
    // Figma: the 10 dot at left 25, top -3 on the 32 tile, cut by avatarGap(32) = 2.
    assert.deepEqual(cornerDotLayout(32, 10, -3, 2), {
      dot: { x: 25, y: -3, width: 10, height: 10, radius: 5 },
      hole: { x: 23, y: -5, width: 14, height: 14, radius: 7 },
    });
  });
});
