// Run with: npx tsx --test src/services/dlp/grantKeys.nodetest.ts
// The pure parts of the grant changes: the unique key of an active grant, the columns a
// revocation writes, an end date, and which user updates end the right to reveal.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { grantCovers, updateEndsReveal, NEVER_REVEAL_ROLES, type RevealEntity, type RevealGrant, type RevealUser } from './revealRules';
import { grantActiveKey, revokedNow } from './types';

const user: RevealUser = { id: 'u_1', workspaceId: 'ws_1', status: 'ACTIVE', leftAt: null, role: 'MEMBER', userType: 'USER', groupIds: ['grp_1'] };
const origin: RevealEntity = {
  entityType: 'message',
  channel: { id: 'ch_1', workspaceId: 'ws_1', scopeType: 'CHANNEL', visibility: 'PUBLIC', projectId: null, userRole: 'MEMBER' },
  ticket: null,
  conversationId: 'conv_1',
  conversationCreatedBy: null,
  senderId: null,
  visibleTo: null,
};
const grant = (over: Partial<RevealGrant> = {}): RevealGrant => ({ id: 'g_1', subjectType: 'USER', userId: 'u_1', userGroupId: null, scopeType: 'CHANNEL', scopeId: 'ch_1', piiType: 'ALL', ...over });

describe('one active grant per subject, place and type', () => {
  const identity = { workspaceId: 'ws_1', userId: 'u_1', userGroupId: null, scopeType: 'CHANNEL', scopeId: 'ch_1', piiType: 'PHONE' };
  it('identical grants share a key; any difference gives another key', () => {
    assert.equal(grantActiveKey(identity), grantActiveKey({ ...identity }));
    const others = [
      { ...identity, piiType: 'ALL' },
      { ...identity, scopeId: 'ch_2' },
      { ...identity, scopeType: 'BOARD' },
      { ...identity, userId: 'u_2' },
      { ...identity, workspaceId: 'ws_2' },
      // a group whose id equals a user's id is still another subject
      { ...identity, userId: null, userGroupId: 'u_1' },
    ];
    assert.equal(new Set([identity, ...others].map(grantActiveKey)).size, others.length + 1);
  });
  it('a revocation frees the key', () => {
    const at = new Date('2027-01-01T00:00:00Z');
    assert.deepEqual(revokedNow('system', 'EXPIRED', at), { revokedAt: at, revokedBy: 'system', revokeReason: 'EXPIRED', activeKey: null });
  });
});

describe('a grant with an end date', () => {
  const now = new Date('2027-01-10T12:00:00Z');
  it('counts until its end date and gives nothing from that moment, swept or not', () => {
    assert.equal(grantCovers(grant({ expiresAt: new Date('2027-01-10T12:00:01Z') }), user, origin, 'PHONE', now), true);
    assert.equal(grantCovers(grant({ expiresAt: now }), user, origin, 'PHONE', now), false);
    assert.equal(grantCovers(grant({ expiresAt: new Date('2027-01-01T00:00:00Z') }), user, origin, 'PHONE', now), false);
  });
  it('no end date: until revoked', () => {
    assert.equal(grantCovers(grant({ expiresAt: null }), user, origin, 'PHONE', now), true);
    assert.equal(grantCovers(grant(), user, origin, 'PHONE', now), true);
  });
});

describe('a user update that ends the right to reveal', () => {
  it('leaving, being deactivated, or a role that never reveals', () => {
    assert.equal(updateEndsReveal({ leftAt: 1700000000000 }), true);
    assert.equal(updateEndsReveal({ status: 'INACTIVE' }), true);
    for (const role of NEVER_REVEAL_ROLES) {
      assert.equal(updateEndsReveal({ role }), true);
    }
    assert.deepEqual([...NEVER_REVEAL_ROLES].sort(), ['COMMUNITY_MEMBER', 'GUEST']);
  });
  it('any other update does not', () => {
    assert.equal(updateEndsReveal({}), false);
    assert.equal(updateEndsReveal({ role: 'ADMIN' }), false);
    assert.equal(updateEndsReveal({ status: 'ACTIVE', leftAt: null }), false);
  });
});
