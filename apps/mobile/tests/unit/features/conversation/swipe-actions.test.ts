import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  SWIPE_ASK_AI_THRESHOLD,
  SWIPE_CENTRE_MAX_HEIGHT,
  SWIPE_REPLY_THRESHOLD,
  SWIPE_RUBBER_BAND_FACTOR,
  SWIPE_RUBBER_BAND_MAX,
} from '@/src/features/conversation/constants/message-rows';
import {
  rubberBand,
  swipeAffordanceTop,
  swipeCommitAction,
  swipeDirections,
  swipeOffset,
  swipeReveal,
  swipeRubberBand,
  type SwipeRowFacts,
} from '@/src/features/conversation/model/swipe-actions';

const BOTH = { reply: true, askAI: true } as const;
const SENT: SwipeRowFacts = {
  canAct: true,
  isPending: false,
  isDeleted: false,
  isShownInChannel: false,
};

describe('swipeDirections', () => {
  it('opens both ways on a sent message in a room the user can act in', () => {
    assert.deepEqual(swipeDirections(SENT), BOTH);
  });

  it('closes both ways where the user cannot act, or the message is unsent', () => {
    const closed = { reply: false, askAI: false };
    assert.deepEqual(swipeDirections({ ...SENT, canAct: false }), closed);
    assert.deepEqual(swipeDirections({ ...SENT, isPending: true }), closed);
  });

  it('drops reply on a thread reply sent to the room and Ask AI on a deleted message, as the hold menu does', () => {
    assert.deepEqual(swipeDirections({ ...SENT, isShownInChannel: true }), {
      reply: false,
      askAI: true,
    });
    assert.deepEqual(swipeDirections({ ...SENT, isDeleted: true }), { reply: true, askAI: false });
  });
});

describe('swipeRubberBand', () => {
  it('follows the finger up to the threshold', () => {
    assert.equal(swipeRubberBand(0, 64), 0);
    assert.equal(swipeRubberBand(40, 64), 40);
    assert.equal(swipeRubberBand(64, 64), 64);
  });

  it('resists past it, starting at the band factor and never gaining the cap', () => {
    const justPast = swipeRubberBand(65, 64) - 64;
    assert.ok(justPast < 1 && justPast > SWIPE_RUBBER_BAND_FACTOR * 0.9);
    const far = swipeRubberBand(10_000, 64);
    assert.ok(far < 64 + SWIPE_RUBBER_BAND_MAX);
    assert.ok(far > 64 + SWIPE_RUBBER_BAND_MAX * 0.9);
  });

  it('keeps moving the same way as the finger', () => {
    let previous = swipeRubberBand(64, 64);
    for (let distance = 70; distance <= 400; distance += 30) {
      const next = swipeRubberBand(distance, 64);
      assert.ok(next > previous);
      previous = next;
    }
  });
});

describe('swipeOffset', () => {
  it('moves right for reply and left for Ask AI, each with its own band', () => {
    assert.equal(swipeOffset(30, BOTH), 30);
    assert.equal(swipeOffset(-30, BOTH), -30);
    assert.equal(swipeOffset(200, BOTH), swipeRubberBand(200, SWIPE_REPLY_THRESHOLD));
    assert.equal(swipeOffset(-200, BOTH), -swipeRubberBand(200, SWIPE_ASK_AI_THRESHOLD));
  });

  it('stays put in a closed direction', () => {
    assert.equal(swipeOffset(80, { reply: false, askAI: true }), 0);
    assert.equal(swipeOffset(-80, { reply: true, askAI: false }), 0);
  });
});

describe('swipeReveal', () => {
  it('runs from 0 at rest to 1 at the threshold, for the side being uncovered only', () => {
    assert.equal(swipeReveal(0, 'reply-in-thread'), 0);
    assert.equal(swipeReveal(SWIPE_REPLY_THRESHOLD / 2, 'reply-in-thread'), 0.5);
    assert.equal(swipeReveal(SWIPE_REPLY_THRESHOLD * 2, 'reply-in-thread'), 1);
    assert.equal(swipeReveal(-SWIPE_ASK_AI_THRESHOLD / 4, 'ask-ai'), 0.25);
    assert.equal(swipeReveal(-40, 'reply-in-thread'), 0);
    assert.equal(swipeReveal(40, 'ask-ai'), 0);
  });
});

describe('swipeCommitAction', () => {
  it('commits only at or past a threshold', () => {
    assert.equal(swipeCommitAction(0), null);
    assert.equal(swipeCommitAction(SWIPE_REPLY_THRESHOLD - 1), null);
    assert.equal(swipeCommitAction(SWIPE_REPLY_THRESHOLD), 'reply-in-thread');
    assert.equal(swipeCommitAction(-(SWIPE_ASK_AI_THRESHOLD - 1)), null);
    assert.equal(swipeCommitAction(-SWIPE_ASK_AI_THRESHOLD), 'ask-ai');
  });

  it('agrees with the banded offset: a finger past the threshold always commits', () => {
    assert.equal(swipeCommitAction(swipeOffset(500, BOTH)), 'reply-in-thread');
    assert.equal(swipeCommitAction(swipeOffset(-500, BOTH)), 'ask-ai');
    assert.equal(swipeCommitAction(swipeOffset(SWIPE_REPLY_THRESHOLD - 1, BOTH)), null);
  });

  it('does not ask AI at Figma 12’s 104, which only reveals the pill', () => {
    assert.equal(swipeCommitAction(-104), null);
  });
});

describe('swipeAffordanceTop', () => {
  it('centres on the row, as Figma draws a one-line and a two-paragraph row', () => {
    // Figma 11: the reply circle sits 18 down a 68 row; Figma 12: the pill 42 down a 119 row.
    assert.equal(swipeAffordanceTop(68, 32), 18);
    assert.equal(swipeAffordanceTop(119, 36), 41.5);
  });

  it('centres on the top of a tall row, so it stays by the words', () => {
    assert.equal(swipeAffordanceTop(600, 32), (SWIPE_CENTRE_MAX_HEIGHT - 32) / 2);
  });
});

describe('rubberBand', () => {
  it('gives nothing at or before the edge', () => {
    assert.equal(rubberBand(0, 24, 0.55), 0);
    assert.equal(rubberBand(-10, 24, 0.55), 0);
  });

  it('grows less the further it goes and never passes the limit', () => {
    const near = rubberBand(20, 24, 0.55);
    const far = rubberBand(400, 24, 0.55);
    assert.ok(near > 0 && near < 20);
    assert.ok(far > near && far < 24);
  });
});
