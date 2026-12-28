import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AI_DATA_TOPIC } from '@xyne/shared';

import { aiControlEventFromData } from '@/src/machines/aiControlMessages';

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
});
