// Access requests (DLP spec section 7.8): the two decisions that need no database.
//   npx tsx --env-file=.env.local --test --test-force-exit src/services/dlp/accessRequest.nodetest.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isRequestable, pendingKeyOf } from './accessRequestService';
import { contextOfShape } from './grantService';
import { grantCovers, type RevealEntity, type RevealGrant, type RevealUser, type TokenDecision } from './revealRules';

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

describe('pendingKeyOf (one pending request per requester, place and PII type)', () => {
  const slot = { requesterId: 'u1', contextType: 'CHANNEL', contextId: 'ch_1', piiType: 'PHONE' };
  it('is the same for the same slot and differs when any part differs', () => {
    assert.equal(pendingKeyOf(slot), pendingKeyOf({ ...slot }));
    for (const other of [{ requesterId: 'u2' }, { contextType: 'BOARD' }, { contextId: 'ch_2' }, { piiType: 'PAN' }]) {
      assert.notEqual(pendingKeyOf(slot), pendingKeyOf({ ...slot, ...other }));
    }
  });
});

// Approve refuses a scope and type that would not open the requested value (SCOPE_DOES_NOT_COVER).
// The check is grantCovers on a grant that does not exist yet; these are the cases an admin can hit.
describe('the approval scope must cover the requested value', () => {
  const user = { id: 'u1', workspaceId: 'ws', groupIds: [] } as unknown as RevealUser;
  const channel = { id: 'ch_1', projectId: 'p1' } as unknown as RevealEntity['channel'];
  const ticket = { id: 't1', boardId: 'b1', projectId: 'p1' } as unknown as RevealEntity['ticket'];
  const title = { entityType: 'ticket_title', channel, ticket, conversationId: null } as unknown as RevealEntity;
  const message = { entityType: 'message', channel, ticket: null, conversationId: 'conv_1' } as unknown as RevealEntity;
  const grant = (scopeType: string, scopeId: string, piiType = 'PHONE'): RevealGrant =>
    ({ id: '', subjectType: 'USER', userId: 'u1', userGroupId: null, scopeType, scopeId, piiType }) as unknown as RevealGrant;

  it('a thread scope opens a message of that thread, not a ticket title', () => {
    assert.equal(grantCovers(grant('CONVERSATION', 'conv_1'), user, message, 'PHONE'), true);
    assert.equal(grantCovers(grant('CONVERSATION', 'conv_1'), user, title, 'PHONE'), false);
  });
  it('a wider scope opens it; another channel, board or PII type does not', () => {
    assert.equal(grantCovers(grant('CHANNEL', 'ch_1'), user, title, 'PHONE'), true);
    assert.equal(grantCovers(grant('BOARD', 'b1'), user, title, 'PHONE'), true);
    assert.equal(grantCovers(grant('WORKSPACE', 'ws', 'ALL'), user, message, 'PHONE'), true);
    assert.equal(grantCovers(grant('CHANNEL', 'ch_2'), user, title, 'PHONE'), false);
    assert.equal(grantCovers(grant('BOARD', 'b2'), user, title, 'PHONE'), false);
    assert.equal(grantCovers(grant('CHANNEL', 'ch_1', 'PAN'), user, title, 'PHONE'), false);
  });
});
