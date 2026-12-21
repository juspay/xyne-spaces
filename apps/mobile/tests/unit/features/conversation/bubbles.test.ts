import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  BUBBLE_BEHIND_STEP,
  BUBBLE_CLEAR_ALL_HEIGHT,
  BUBBLE_CLOSE_REACH_ABOVE,
  BUBBLE_CLOSE_SLOP,
  BUBBLE_EDGE_INSET,
  BUBBLE_KEYBOARD_CLEARANCE,
  BUBBLE_LIST_GAP,
  BUBBLE_LIST_ROW_HEIGHT,
  BUBBLE_PARKED_MAX,
  BUBBLE_SIZE,
  BUBBLE_TUCK_DISTANCE,
} from '@/src/features/conversation/constants/bubbles';
import {
  bubblesFor,
  resetBubblesForTests,
  clearParked,
  dismissBubbleToast,
  getBubbles,
  markBubbleSeen,
  parkThread,
  reportBubbleAgents,
  reportBubbleLook,
  subscribeBubbles,
  unparkThread,
} from '@/src/features/conversation/model/bubble-store';
import {
  RESTING,
  behindDirection,
  bubbleFaceIds,
  bubbleKeyboardLift,
  bubbleListPlacement,
  bubbleListRowsMaxHeight,
  bubbleRestX,
  bubbleSettleSide,
  bubbleTuckSide,
  bubbleTuckedX,
  bubblesShowOver,
  clampBubbleY,
  faceMosaic,
  frameFollow,
  isOverCloseTarget,
  nextAgentState,
  parkedThreadGone,
  sameLook,
  stepTrail,
  trailSettled,
  withParked,
  withoutParked,
  type ParkedThread,
} from '@/src/features/conversation/model/bubbles';

const thread = (threadId: string): ParkedThread => ({ channelId: 'c1', threadId });

const look = (title: string, faceIds: readonly string[] = ['u1']) => ({
  title,
  channelName: '#payments-core',
  faceIds,
});

describe('withParked / withoutParked', () => {
  it('puts the newest in front, each thread once', () => {
    const parked = withParked(withParked(withParked([], thread('a')), thread('b')), thread('a'));
    assert.deepEqual(
      parked.map(entry => entry.threadId),
      ['a', 'b'],
    );
  });

  it('lets one go and keeps the list when it was not there', () => {
    const parked = [thread('a'), thread('b')];
    assert.deepEqual(
      withoutParked(parked, 'a').map(entry => entry.threadId),
      ['b'],
    );
    assert.equal(withoutParked(parked, 'z'), parked);
  });

  it('keeps at most six, letting the least recently parked go', () => {
    let parked: readonly ParkedThread[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) parked = withParked(parked, thread(id));
    assert.deepEqual(
      parked.map(entry => entry.threadId),
      ['g', 'f', 'e', 'd', 'c', 'b'],
    );
  });

  it('brings a re-parked thread to the front instead of dropping one', () => {
    let parked: readonly ParkedThread[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) parked = withParked(parked, thread(id));
    parked = withParked(parked, thread('a'));
    assert.deepEqual(
      parked.map(entry => entry.threadId),
      ['a', 'f', 'e', 'd', 'c', 'b'],
    );
  });
});

describe('parkedThreadGone', () => {
  it('waits while the conversation or your memberships are still loading', () => {
    assert.equal(
      parkedThreadGone({ conversation: 'loading', membership: 'loading', wasMember: false }),
      false,
    );
    assert.equal(
      parkedThreadGone({ conversation: 'loading', membership: 'loading', wasMember: true }),
      false,
    );
  });

  it('lets go once the conversation is gone', () => {
    assert.equal(
      parkedThreadGone({ conversation: 'missing', membership: 'member', wasMember: true }),
      true,
    );
  });

  it('lets go once you have left its parent conversation', () => {
    assert.equal(
      parkedThreadGone({ conversation: 'present', membership: 'not-member', wasMember: true }),
      true,
    );
  });

  it('keeps a thread in a public channel you never joined', () => {
    assert.equal(
      parkedThreadGone({ conversation: 'present', membership: 'not-member', wasMember: false }),
      false,
    );
  });

  it('keeps a thread that is there in a conversation you are in', () => {
    assert.equal(
      parkedThreadGone({ conversation: 'present', membership: 'member', wasMember: true }),
      false,
    );
  });
});

describe('sameLook', () => {
  it('compares title, conversation and faces by value', () => {
    assert.equal(sameLook(look('a', ['u1', 'u2']), look('a', ['u1', 'u2'])), true);
    assert.equal(sameLook(look('a', ['u1']), look('a', ['u1', 'u2'])), false);
    assert.equal(sameLook(look('a'), look('b')), false);
  });
});

describe('bubbleFaceIds', () => {
  it('starts with whoever started it, then first repliers first, each once', () => {
    assert.deepEqual(
      bubbleFaceIds('root', ['b', 'root', 'c', 'b'], () => false),
      ['root', 'b', 'c'],
    );
  });

  it('moves agents to the front', () => {
    assert.deepEqual(
      bubbleFaceIds('root', ['agent', 'b'], id => id === 'agent'),
      ['agent', 'root', 'b'],
    );
  });

  it('works without a root sender', () => {
    assert.deepEqual(
      bubbleFaceIds(undefined, ['a'], () => false),
      ['a'],
    );
  });
});

describe('faceMosaic', () => {
  it('draws one 32, two 24s or a 28 and two 20s on the bubble', () => {
    assert.deepEqual(
      faceMosaic(['a'], 'bubble').faces.map(face => face.slot.size),
      [32],
    );
    assert.deepEqual(
      faceMosaic(['a', 'b'], 'bubble').faces.map(face => face.slot.size),
      [24, 24],
    );
    assert.deepEqual(
      faceMosaic(['a', 'b', 'c'], 'bubble').faces.map(face => face.slot.size),
      [28, 20, 20],
    );
    assert.equal(faceMosaic(['a', 'b', 'c'], 'bubble').more, null);
  });

  it('turns the last slot into +N past three', () => {
    const mosaic = faceMosaic(['a', 'b', 'c', 'd', 'e'], 'bubble');
    assert.deepEqual(
      mosaic.faces.map(face => face.userId),
      ['a', 'b'],
    );
    assert.equal(mosaic.more?.count, 3);
    assert.equal(mosaic.more?.slot.size, 20);
  });

  it('uses the row tile sizes', () => {
    assert.deepEqual(
      faceMosaic(['a'], 'row').faces.map(face => face.slot.size),
      [24],
    );
    assert.deepEqual(
      faceMosaic(['a', 'b', 'c'], 'row').faces.map(face => face.slot.size),
      [20, 16, 16],
    );
  });

  it('draws nothing without faces', () => {
    assert.deepEqual(faceMosaic([], 'bubble'), { faces: [], more: null });
  });
});

describe('nextAgentState', () => {
  const working = { agentIds: ['claw'], agentName: 'Xyne Claw' };

  it('works while an agent runs', () => {
    assert.deepEqual(nextAgentState(RESTING, working), {
      state: { kind: 'working', ...working },
      answeredNow: false,
    });
  });

  it('answers once the agents finish, only from working', () => {
    const answered = nextAgentState({ kind: 'working', ...working }, null);
    assert.equal(answered.answeredNow, true);
    assert.deepEqual(answered.state, { kind: 'answered', ...working });
    assert.deepEqual(nextAgentState(RESTING, null), { state: RESTING, answeredNow: false });
    assert.equal(nextAgentState(answered.state, null).answeredNow, false);
  });
});

describe('bubble geometry', () => {
  const width = 393;

  it('rests 14 from either side', () => {
    assert.equal(bubbleRestX('left', width), BUBBLE_EDGE_INSET);
    assert.equal(bubbleRestX('right', width), width - BUBBLE_EDGE_INSET - BUBBLE_SIZE);
  });

  it('snaps to the nearer side, projecting a fling', () => {
    assert.equal(bubbleSettleSide(40, 0, width), 'left');
    assert.equal(bubbleSettleSide(300, 0, width), 'right');
    assert.equal(bubbleSettleSide(100, 2000, width), 'right');
  });

  it('tucks only when pushed past an edge by more than the tuck distance', () => {
    assert.equal(bubbleTuckSide(-BUBBLE_TUCK_DISTANCE, width), null);
    assert.equal(bubbleTuckSide(-BUBBLE_TUCK_DISTANCE - 1, width), 'left');
    assert.equal(bubbleTuckSide(width - BUBBLE_SIZE + BUBBLE_TUCK_DISTANCE + 1, width), 'right');
  });

  it('clamps y, keeping the top when the range is empty', () => {
    assert.equal(clampBubbleY(10, 60, 600), 60);
    assert.equal(clampBubbleY(700, 60, 600), 600);
    assert.equal(clampBubbleY(300, 60, 40), 60);
  });

  it('trails below in the top half and above in the bottom half', () => {
    assert.equal(behindDirection(100, 852), 1);
    assert.equal(behindDirection(600, 852), -1);
  });

  it('counts the close target within its slop', () => {
    const target = { x: 150, y: 760, width: 96, height: 40 };
    assert.equal(isOverCloseTarget(170, 750, target), true);
    assert.equal(isOverCloseTarget(20, 120, target), false);
  });

  it('reaches further above the close target, so a drop just over the tab bar closes', () => {
    const target = { x: 150, y: 760, width: 96, height: 40 };
    const half = BUBBLE_SIZE / 2;
    // A centre past the side slop but inside the reach above still counts.
    const pastSlop = target.y - BUBBLE_CLOSE_SLOP - 1 - half;
    const pastReach = target.y - BUBBLE_CLOSE_REACH_ABOVE - 1 - half;
    assert.equal(isOverCloseTarget(target.x, pastSlop, target), true);
    assert.equal(isOverCloseTarget(target.x, pastReach, target), false);
  });
});

describe('bubbleTuckedX', () => {
  it('parks the bubble just past the edge it tucked into', () => {
    const width = 393;
    assert.equal(bubbleTuckedX('left', width) + BUBBLE_SIZE, -BUBBLE_EDGE_INSET);
    assert.equal(bubbleTuckedX('right', width), width + BUBBLE_EDGE_INSET);
  });
});

describe('bubbleKeyboardLift', () => {
  const screenHeight = 852;
  const keyboardHeight = 300;
  const highest = screenHeight - keyboardHeight - BUBBLE_KEYBOARD_CLEARANCE - BUBBLE_SIZE;

  it('stays put without a keyboard', () => {
    assert.equal(bubbleKeyboardLift(700, screenHeight, 0), 0);
  });

  it('lifts a low bubble to sit clear above the composer', () => {
    assert.equal(700 + bubbleKeyboardLift(700, screenHeight, keyboardHeight), highest);
  });

  it('leaves a bubble already clear of the keyboard where it is', () => {
    assert.equal(bubbleKeyboardLift(highest, screenHeight, keyboardHeight), 0);
    assert.equal(bubbleKeyboardLift(100, screenHeight, keyboardHeight), 0);
  });
});

describe('the trail', () => {
  it('folds every card one step past the bubble', () => {
    const trail = stepTrail([0, 0, 0, 0], 100, 200, 1, false, 1);
    assert.deepEqual(trail, [100, 200 + BUBBLE_BEHIND_STEP, 100, 200 + BUBBLE_BEHIND_STEP]);
    assert.equal(trailSettled(trail, trail), true);
  });

  it('spreads each card a step past the one ahead', () => {
    const trail = stepTrail([0, 0, 0, 0], 100, 200, -1, true, 1);
    assert.deepEqual(trail, [100, 200 - BUBBLE_BEHIND_STEP, 100, 200 - BUBBLE_BEHIND_STEP * 2]);
  });

  it('closes part of the gap per frame', () => {
    const [x] = stepTrail([0, 0], 100, 0, 1, false, 0.5);
    assert.equal(x, 50);
    assert.equal(frameFollow(0.5, 1000 / 60), 0.5);
    assert.equal(frameFollow(1, 5), 1);
    assert.ok(frameFollow(0.5, 2000 / 60) > 0.5);
  });
});

describe('bubbleListPlacement', () => {
  it('grows down from a bubble at the top right, lined up with its edge', () => {
    assert.deepEqual(bubbleListPlacement(321, 120, 393, 852), {
      side: 'right',
      sideInset: BUBBLE_EDGE_INSET,
      edgeOffset: 120 + BUBBLE_SIZE + BUBBLE_LIST_GAP,
      growsDown: true,
      maxHeight: 852 - (120 + BUBBLE_SIZE + BUBBLE_LIST_GAP) - BUBBLE_EDGE_INSET,
    });
  });

  it('grows up from a bubble at the bottom left', () => {
    assert.deepEqual(bubbleListPlacement(14, 600, 393, 852), {
      side: 'left',
      sideInset: BUBBLE_EDGE_INSET,
      edgeOffset: 852 - 600 + BUBBLE_LIST_GAP,
      growsDown: false,
      maxHeight: 600 - BUBBLE_LIST_GAP - BUBBLE_EDGE_INSET,
    });
  });

  it('stops short of the safe edge it grows toward', () => {
    const down = bubbleListPlacement(321, 120, 393, 852, 59, 34);
    assert.equal(down.maxHeight, 852 - down.edgeOffset - 34 - BUBBLE_EDGE_INSET);
    const up = bubbleListPlacement(14, 600, 393, 852, 59, 34);
    assert.equal(up.maxHeight, 852 - up.edgeOffset - 59 - BUBBLE_EDGE_INSET);
  });
});

describe('bubbleListRowsMaxHeight', () => {
  it('leaves room for "Clear all" and the gap above it', () => {
    assert.equal(bubbleListRowsMaxHeight(600), 600 - BUBBLE_CLEAR_ALL_HEIGHT - BUBBLE_LIST_GAP);
  });

  it('keeps at least one row when the room is tight', () => {
    assert.equal(bubbleListRowsMaxHeight(20), BUBBLE_LIST_ROW_HEIGHT);
  });
});

describe('bubble store', () => {
  beforeEach(() => resetBubblesForTests());

  it('shows parked threads only to the scope that parked them', () => {
    parkThread('w1:u1', thread('a'));
    assert.equal(bubblesFor(getBubbles(), 'w1:u1').parked.length, 1);
    assert.equal(bubblesFor(getBubbles(), 'w2:u1').parked.length, 0);
    assert.equal(bubblesFor(getBubbles(), null).parked.length, 0);
  });

  it('starts a fresh stack for a new scope', () => {
    parkThread('w1:u1', thread('a'));
    parkThread('w2:u1', thread('b'));
    assert.deepEqual(
      getBubbles().parked.map(entry => entry.threadId),
      ['b'],
    );
  });

  it('drops a toast once an agent answers, and keeps the dot until the thread goes', () => {
    parkThread('s', thread('a'));
    reportBubbleAgents('a', { agentIds: ['claw'], agentName: 'Xyne Claw' });
    assert.equal(getBubbles().agents['a']?.kind, 'working');
    reportBubbleAgents('a', null);
    assert.equal(getBubbles().agents['a']?.kind, 'answered');
    assert.deepEqual(getBubbles().toast, {
      threadId: 'a',
      agentIds: ['claw'],
      agentName: 'Xyne Claw',
    });
    dismissBubbleToast('a');
    assert.equal(getBubbles().toast, null);
    assert.equal(getBubbles().agents['a']?.kind, 'answered');
    unparkThread('a');
    assert.equal(getBubbles().agents['a'], undefined);
  });

  it('rests the bubble again once its thread is opened from it', () => {
    parkThread('s', thread('a'));
    reportBubbleAgents('a', { agentIds: ['claw'], agentName: 'Xyne Claw' });
    reportBubbleAgents('a', null);
    markBubbleSeen('a');
    assert.equal(getBubbles().agents['a'], RESTING);
    assert.equal(getBubbles().toast, null);
    assert.equal(getBubbles().parked.length, 1);
  });

  it('leaves a still-working agent alone when its thread is opened', () => {
    parkThread('s', thread('a'));
    reportBubbleAgents('a', { agentIds: ['claw'], agentName: null });
    const before = getBubbles();
    markBubbleSeen('a');
    assert.equal(getBubbles(), before);
  });

  it('ignores agents of threads that are not parked', () => {
    reportBubbleAgents('z', { agentIds: ['claw'], agentName: null });
    assert.deepEqual(getBubbles().agents, {});
  });

  it("keeps each parked thread's live look, and drops it with the thread", () => {
    parkThread('s', thread('a'));
    reportBubbleLook('a', look('Has this happened before?'));
    assert.equal(getBubbles().looks['a']?.title, 'Has this happened before?');
    const before = getBubbles();
    reportBubbleLook('a', look('Has this happened before?'));
    assert.equal(getBubbles(), before);
    reportBubbleLook('a', look('Edited', ['u1', 'u2']));
    assert.deepEqual(getBubbles().looks['a']?.faceIds, ['u1', 'u2']);
    unparkThread('a');
    assert.equal(getBubbles().looks['a'], undefined);
  });

  it('ignores looks of threads that are not parked', () => {
    reportBubbleLook('z', look('Nope'));
    assert.deepEqual(getBubbles().looks, {});
  });

  it('drops the oldest thread with its agent, look and toast when a seventh is parked', () => {
    parkThread('s', thread('a'));
    reportBubbleLook('a', look('Oldest'));
    reportBubbleAgents('a', { agentIds: ['claw'], agentName: null });
    reportBubbleAgents('a', null);
    assert.equal(getBubbles().toast?.threadId, 'a');
    for (const id of ['b', 'c', 'd', 'e', 'f', 'g']) parkThread('s', thread(id));
    assert.equal(getBubbles().parked.length, BUBBLE_PARKED_MAX);
    assert.equal(
      getBubbles().parked.some(entry => entry.threadId === 'a'),
      false,
    );
    assert.equal(getBubbles().looks['a'], undefined);
    assert.equal(getBubbles().agents['a'], undefined);
    assert.equal(getBubbles().toast, null);
  });

  it('puts everything down but keeps the scope', () => {
    parkThread('s', thread('a'));
    parkThread('s', thread('b'));
    clearParked();
    assert.equal(getBubbles().parked.length, 0);
    assert.equal(getBubbles().scope, 's');
  });

  it('tells subscribers of each change until they unsubscribe', () => {
    let calls = 0;
    const unsubscribe = subscribeBubbles(() => {
      calls += 1;
    });
    parkThread('s', thread('a'));
    assert.equal(calls, 1);
    unparkThread('missing');
    assert.equal(calls, 1);
    unsubscribe();
    parkThread('s', thread('b'));
    assert.equal(calls, 1);
  });

  it('forgets every thread, agent, toast and scope on sign-out', () => {
    parkThread('s', thread('a'));
    reportBubbleAgents('a', { agentIds: ['claw'], agentName: null });
    reportBubbleAgents('a', null);
    resetBubblesForTests();
    assert.deepEqual(getBubbles(), { scope: null, parked: [], agents: {}, looks: {}, toast: null });
  });
});

describe('bubblesShowOver', () => {
  it('floats over tabs and conversations', () => {
    assert.equal(bubblesShowOver(['(protected)', '(spaces)', 'activity']), true);
    assert.equal(bubblesShowOver(['(protected)', 'chat', '[channelId]']), true);
  });

  it('hides under a thread, a call and full-screen viewers', () => {
    assert.equal(bubblesShowOver(['(protected)', 'thread', '[channelId]', '[threadId]']), false);
    assert.equal(bubblesShowOver(['(protected)', 'chat', '[channelId]', '[threadId]']), false);
    assert.equal(bubblesShowOver(['(protected)', 'native-call']), false);
    assert.equal(bubblesShowOver(['(protected)', 'attachments-viewer']), false);
  });

  it('hides over call webviews, recordings and canvases', () => {
    assert.equal(bubblesShowOver(['(protected)', 'call', '[callId]']), false);
    assert.equal(bubblesShowOver(['(protected)', 'recording', '[recordingId]']), false);
    assert.equal(bubblesShowOver(['(protected)', 'canvas']), false);
    assert.equal(bubblesShowOver(['(protected)', 'channel-canvas']), false);
  });

  it('hides over a ticket only while it shows a parked thread', () => {
    const ticket = ['(protected)', 'tickets', '[ticketId]'];
    assert.equal(bubblesShowOver(ticket, 't1', ['t1']), false);
    assert.equal(bubblesShowOver(ticket, 't2', ['t1']), true);
    assert.equal(bubblesShowOver(ticket), true);
  });

  it('hides over a thread opened from a notification, not its conversation', () => {
    const deeplink = ['(protected)', 'chat-deeplink'];
    assert.equal(bubblesShowOver(deeplink, 't1'), false);
    assert.equal(bubblesShowOver(deeplink), true);
  });
});
