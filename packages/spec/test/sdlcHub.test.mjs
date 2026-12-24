import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../dist/index.js';

const { hubKnowledge, hubSkill } = api.internal.sdlc.agent;
for (const [route, body] of [
  [hubKnowledge, { channelId: 'hub' }],
  [hubSkill, { channelId: 'hub', skillId: 'skill' }],
]) {
  test(`${route.path} accepts only hub resource identifiers`, () => {
    assert.deepEqual(route.body.parse(body), body);
    assert.equal(route.body.safeParse({ ...body, actorUserId: 'other' }).success, false);
  });
}
