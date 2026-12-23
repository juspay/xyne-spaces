// Access requests (DLP spec section 7.8): the two decisions that need no database.
//   npx tsx --env-file=.env.local --test --test-force-exit src/services/dlp/accessRequest.nodetest.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isRequestable } from './accessRequestService';
import { contextOfShape } from './grantService';
import type { TokenDecision } from './revealRules';

const base = { token: 't', tokenId: 'id', piiType: 'PHONE' } as unknown as TokenDecision;
const denied = (denyReason: string): TokenDecision => ({ ...base, allowed: false, denyReason }) as TokenDecision;

describe('isRequestable (R1, R2)', () => {
  it('only a refusal for want of a role or a grant can become a request', () => {
    assert.equal(isRequestable(denied('no_grant')), true);
  });
  it('every other outcome creates nothing', () => {
    for (const reason of ['not_eligible', 'no_entity_access', 'malformed_token', 'foreign_scope', 'unknown_token', 'not_present', 'rate_limited']) {
      assert.equal(isRequestable(denied(reason)), false, reason);
    }
    assert.equal(isRequestable({ ...base, allowed: true, basis: 'GRANT', grantId: 'g' } as TokenDecision), false);
    assert.equal(isRequestable(undefined), false);
  });
});

describe('contextOfShape (R4)', () => {
  const ticket = { boardId: 'board_1' };
  it('is the thread when the row has one', () => {
    assert.deepEqual(contextOfShape({ conversationId: 'conv_1', channelId: 'ch_1', ticket }, 'ws'), { type: 'CONVERSATION', id: 'conv_1' });
  });
  it('else the channel', () => {
    assert.deepEqual(contextOfShape({ conversationId: null, channelId: 'ch_1', ticket }, 'ws'), { type: 'CHANNEL', id: 'ch_1' });
  });
  it('else the board: a ticket linked to a board only has an empty channel id', () => {
    assert.deepEqual(contextOfShape({ conversationId: null, channelId: '', ticket }, 'ws'), { type: 'BOARD', id: 'board_1' });
  });
  it('else the workspace', () => {
    assert.deepEqual(contextOfShape({ conversationId: null, channelId: null, ticket: null }, 'ws'), { type: 'WORKSPACE', id: 'ws' });
  });
});
