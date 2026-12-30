import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AI_DATA_TOPIC } from '@xyne/shared';

import { aiControlEventFromData, canDenyControlRequest } from '@/src/machines/aiControlMessages';

const agent = { identity: 'agent-123', name: 'Xyne' };
const ana = { identity: 'user-ana', name: 'Ana' };
const mallory = { identity: 'user-mallory', name: 'Mallory' };

const controllerChanged = {
  type: 'ai_controller_changed',
  controller: 'user-ana',
  controllerName: 'Ana',
};
const invite = {
  type: 'AI_ACTION',
  action: 'INVITE_USER',
  payload: { users: [{ id: 'u1', name: 'Bo' }], suggestedMessage: 'Join us' },
};

describe('aiControlEventFromData', () => {
  it('takes the AI controller only from the agent', () => {
    assert.deepEqual(aiControlEventFromData(controllerChanged, agent, undefined), {
      type: 'AI_CONTROLLER_CHANGED',
      controller: 'user-ana',
      controllerName: 'Ana',
    });
    assert.equal(aiControlEventFromData(controllerChanged, mallory, undefined), null);
    assert.equal(aiControlEventFromData(controllerChanged, undefined, undefined), null);
  });

  it('ignores people\u2019s commands to the agent, which announces the outcome itself', () => {
    const transfer = { type: 'ai_control_transfer', new_controller_id: 'user-mallory' };
    const toggle = { type: 'ai_voice_toggle', enabled: true, participantId: 'user-mallory' };
    assert.equal(aiControlEventFromData(transfer, mallory, undefined), null);
    assert.equal(aiControlEventFromData(toggle, mallory, undefined), null);
  });

  it('counts a control request only from the person it names, under their call name', () => {
    const own = { type: 'ai_control_request', requester_id: 'user-ana', requester_name: 'The CEO' };
    assert.deepEqual(aiControlEventFromData(own, ana, undefined), {
      type: 'AI_CONTROL_REQUEST',
      requesterId: 'user-ana',
      requesterName: 'Ana',
    });
    // Mallory asking in Ana's name.
    assert.equal(aiControlEventFromData(own, mallory, undefined), null);
  });

  it('takes invite actions only from the agent, on the actions topic', () => {
    const event = aiControlEventFromData(invite, agent, AI_DATA_TOPIC);
    assert.equal(event?.type, 'AI_INVITE_ACTION');
    assert.equal(aiControlEventFromData(invite, mallory, AI_DATA_TOPIC), null);
    assert.equal(aiControlEventFromData(invite, agent, 'other'), null);
  });

  it('marks who sent a denial, and drops one with no sender', () => {
    const denied = { type: 'ai_control_request_denied', requester_id: 'user-bob' } as never;
    assert.deepEqual(aiControlEventFromData(denied, ana, AI_DATA_TOPIC), {
      type: 'AI_CONTROL_REQUEST_DENIED',
      senderId: 'user-ana',
      fromAgent: false,
    });
    assert.equal(
      aiControlEventFromData(denied, agent, AI_DATA_TOPIC)?.type,
      'AI_CONTROL_REQUEST_DENIED',
    );
    assert.equal(aiControlEventFromData(denied, undefined, AI_DATA_TOPIC), null);
  });
});

describe('canDenyControlRequest', () => {
  const controller = { id: 'user-ana' };

  it('takes a denial from the AI controller, who decides on requests', () => {
    assert.equal(
      canDenyControlRequest({ senderId: 'user-ana', fromAgent: false }, controller),
      true,
    );
  });

  it('takes a denial from the agent', () => {
    assert.equal(
      canDenyControlRequest({ senderId: 'agent-123', fromAgent: true }, controller),
      true,
    );
    assert.equal(canDenyControlRequest({ senderId: 'agent-123', fromAgent: true }, null), true);
  });

  it('ignores anyone else, so a false denial cannot clear your request', () => {
    assert.equal(
      canDenyControlRequest({ senderId: 'user-mallory', fromAgent: false }, controller),
      false,
    );
    assert.equal(
      canDenyControlRequest({ senderId: 'user-mallory', fromAgent: false }, null),
      false,
    );
  });
});

describe('room machine', () => {
  it('applies a denial only when canDenyControlRequest allows it', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/machines/roomMachine.ts', 'utf8');
    assert.match(
      source,
      /AI_CONTROL_REQUEST_DENIED: \{\n[^\n]*\n\s*guard: \(\{ context, event \}\): boolean =>\s*canDenyControlRequest\(event, context\.aiController\),/,
    );
  });
});

describe('room machine without the web call mode', () => {
  it('runs calls only through the native bridge, with no listener logging every room event', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync('src/machines/roomMachine.ts', 'utf8');
    assert.match(source, /initial: 'nativeMode',\n\s*states: \{\n\s*nativeMode: \{/);
    assert.doesNotMatch(source, /roomEventListener|webMode|determineMode|LIVEKIT_ROOM_EVENT/);
  });
});
