// Run with: npx tsx --test src/services/dlp/revealRules.nodetest.ts
// node:test, not jest: this module is pure, and the backend's jest setup needs a database.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decideTokens, type RevealChannel, type RevealEntity, type RevealFacts, type RevealGrant, type RevealTicket, type RevealUser } from './revealRules';
import { DLP_DEFAULT_REVEAL_ROLES, type DlpDefaultRevealRole } from './types';

const WS = 'ws_1';
const RAND = 'Zr8Wq2LmT5vNx0AeQ4tL9w';
const MAC = 'k8Jd3fA9Lq2XwP0s7Hn4Bv6Cm1Zy5Rt8Ue2Io3Qa4Ws';
const token = (channelId = 'ch_1', type = 'PAN'): string => `dlp1.${type}.CHANNEL.${channelId}.${RAND}.${MAC}`;
const workspaceToken = (workspaceId = WS): string => `dlp1.PAN.WORKSPACE.${workspaceId}.${RAND}.${MAC}`;

const user = (over: Partial<RevealUser> = {}): RevealUser => ({ id: 'u_me', workspaceId: WS, status: 'ACTIVE', leftAt: null, role: 'MEMBER', userType: 'USER', groupIds: [], ...over });
const channel = (over: Partial<RevealChannel> = {}): RevealChannel => ({ id: 'ch_1', workspaceId: WS, scopeType: 'DEFAULT', visibility: 'PUBLIC', projectId: 'p_1', userRole: 'MEMBER', ...over });
const ticket = (over: Partial<RevealTicket> = {}): RevealTicket => ({ id: 't_1', channelId: 'ch_1', boardId: 'b_1', createdBy: 'u_other', assignedTo: null, userGroupId: null, ...over });
const entity = (over: Partial<RevealEntity> = {}): RevealEntity => ({
  entityType: 'message',
  channel: channel(),
  ticket: null,
  conversationId: 'conv_1',
  conversationCreatedBy: 'u_other',
  senderId: 'u_other',
  visibleTo: null,
  ...over,
});
const grant = (over: Partial<RevealGrant> = {}): RevealGrant => ({ id: 'g_1', subjectType: 'USER', userId: 'u_me', userGroupId: null, scopeType: 'CHANNEL', scopeId: 'ch_1', piiType: 'ALL', ...over });

const facts = (over: Partial<RevealFacts> = {}): RevealFacts => {
  const e = over.entity === undefined ? entity() : over.entity;
  return {
    user: user(),
    entity: e,
    originChannels: new Map(e?.channel ? [[e.channel.id, e.channel]] : []),
    grants: [],
    enabledRoles: DLP_DEFAULT_REVEAL_ROLES,
    ...over,
  };
};
const one = (f: RevealFacts, t = token()) => decideTokens(f, [t])[0];
const expect = (actual: unknown) => ({
  toBe: (expected: unknown) => assert.equal(actual, expected),
  toEqual: (expected: unknown) => assert.deepEqual(actual, expected),
  toBeUndefined: () => assert.equal(actual, undefined),
  toMatchObject: (expected: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual((actual as Record<string, unknown>)[key], value, key);
    }
  },
  not: { toContain: (part: string) => assert.equal(String(actual).includes(part), false) },
});
const allowedBy = (f: RevealFacts, t = token()) => {
  const d = one(f, t);
  return d.allowed ? d.basis : `denied:${d.denyReason}`;
};

describe('step 0: the user may reveal at all', () => {
  const never: Array<[string, Partial<RevealUser>]> = [
    ['inactive', { status: 'INACTIVE' }],
    ['left the workspace', { leftAt: new Date() }],
    ['guest', { role: 'GUEST' }],
    ['community member', { role: 'COMMUNITY_MEMBER' }],
    ['bot', { userType: 'BOT' }],
    ['app', { userType: 'APP' }],
    ['agent', { userType: 'AGENT' }],
  ];
  for (const [name, over] of never) {
    it(`${name} never reveals, even with a workspace grant and as the sender`, () => {
      const f = facts({ user: user(over), entity: entity({ senderId: 'u_me' }), grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] });
      expect(allowedBy(f)).toBe('denied:not_eligible');
    });
  }

  it('a workspace owner or admin gets no default role as such', () => {
    expect(allowedBy(facts({ user: user({ role: 'OWNER' }) }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ user: user({ role: 'ADMIN' }) }))).toBe('denied:no_grant');
  });
});

describe('step 1: entity access', () => {
  it('a private channel the user is not in: denied even with a workspace grant', () => {
    const ch = channel({ visibility: 'PRIVATE', userRole: null });
    const f = facts({ entity: entity({ channel: ch }), grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] });
    expect(allowedBy(f)).toBe('denied:no_entity_access');
  });
  it('a public channel the user never joined: access passes, and a channel grant works', () => {
    const ch = channel({ userRole: null });
    expect(allowedBy(facts({ entity: entity({ channel: ch }), grants: [grant()] }))).toBe('GRANT');
  });
  it('a DM is never open through its visibility, only to its participants', () => {
    const dm = channel({ scopeType: 'DM', visibility: 'PUBLIC', userRole: null });
    expect(allowedBy(facts({ entity: entity({ channel: dm }), grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] }))).toBe('denied:no_entity_access');
  });
  it('a message visible to another user only', () => {
    expect(allowedBy(facts({ entity: entity({ visibleTo: 'u_other', senderId: 'u_me' }) }))).toBe('denied:no_entity_access');
    expect(allowedBy(facts({ entity: entity({ visibleTo: 'u_me', senderId: 'u_me' }) }))).toBe('SENDER');
  });
  it('a row that does not exist, or a channel of another workspace', () => {
    expect(allowedBy(facts({ entity: null }))).toBe('denied:no_entity_access');
    expect(allowedBy(facts({ entity: entity({ channel: channel({ workspaceId: 'ws_2' }) }) }))).toBe('denied:no_entity_access');
  });
});

describe('steps 2 and 3: the token and its origin scope', () => {
  it('a malformed token', () => {
    const d = one(facts({ entity: entity({ senderId: 'u_me' }) }), 'dlp1.PAN.nope');
    expect(d).toMatchObject({ allowed: false, denyReason: 'malformed_token', tokenId: '' });
  });
  it('an origin channel that is not in this workspace (a token from another workspace)', () => {
    expect(allowedBy(facts({ entity: entity({ senderId: 'u_me' }) }), token('ch_elsewhere'))).toBe('denied:scope_not_in_workspace');
    const foreign = channel({ id: 'ch_x', workspaceId: 'ws_2' });
    const f = facts({ entity: entity({ senderId: 'u_me' }), originChannels: new Map([['ch_x', foreign]]) });
    expect(allowedBy(f, token('ch_x'))).toBe('denied:scope_not_in_workspace');
  });
  it('a WORKSPACE scope must be the user\'s workspace; it gets no default role, only a workspace grant', () => {
    const f = facts({ entity: entity({ senderId: 'u_me' }) });
    expect(allowedBy(f, workspaceToken('ws_2'))).toBe('denied:scope_not_in_workspace');
    expect(allowedBy(f, workspaceToken())).toBe('denied:no_grant');
    expect(allowedBy({ ...f, grants: [grant()] }, workspaceToken())).toBe('denied:no_grant');
    expect(allowedBy({ ...f, grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] }, workspaceToken())).toBe('GRANT');
  });
  it('the audit fields carry the token id, type and origin, never the token\'s random part', () => {
    const d = one(facts());
    expect(d).toMatchObject({ tokenId: MAC, piiType: 'PAN', originScopeType: 'CHANNEL', originScopeId: 'ch_1' });
    expect(JSON.stringify({ ...d, token: undefined })).not.toContain(RAND);
  });
});

describe('step 4: default reveal roles', () => {
  it('SENDER: a message\'s sender, and the user who sent an outbound email', () => {
    expect(allowedBy(facts({ entity: entity({ senderId: 'u_me' }) }))).toBe('SENDER');
    expect(allowedBy(facts({ entity: entity({ entityType: 'email', senderId: 'u_me' }) }))).toBe('SENDER');
    expect(allowedBy(facts({ entity: entity({ entityType: 'email_subject', senderId: 'u_me' }) }))).toBe('SENDER');
    // an inbound customer email has no internal sender
    expect(allowedBy(facts({ entity: entity({ entityType: 'email', senderId: null }) }))).toBe('denied:no_grant');
    // system senders are stored as 'user' or 'system': never a user id
    expect(allowedBy(facts({ entity: entity({ senderId: 'system' }) }))).toBe('denied:no_grant');
  });
  it('CONVERSATION_CREATOR: a plain channel thread, not a ticket\'s conversation', () => {
    expect(allowedBy(facts({ entity: entity({ conversationCreatedBy: 'u_me' }) }))).toBe('CONVERSATION_CREATOR');
    expect(allowedBy(facts({ entity: entity({ conversationCreatedBy: 'u_me', ticket: ticket() }) }))).toBe('denied:no_grant');
  });
  it('DM_PARTICIPANT: everyone in the origin DM; the admin role is skipped for DMs', () => {
    const dm = channel({ id: 'dm_1', scopeType: 'DM', visibility: 'PRIVATE', userRole: 'ADMIN' });
    expect(allowedBy(facts({ entity: entity({ channel: dm }) }), token('dm_1'))).toBe('DM_PARTICIPANT');
    const group = channel({ id: 'dm_2', scopeType: 'GROUP_DM', visibility: 'PRIVATE', userRole: 'MEMBER' });
    expect(allowedBy(facts({ entity: entity({ channel: group }) }), token('dm_2'))).toBe('DM_PARTICIPANT');
    const f = facts({ entity: entity({ channel: dm }), enabledRoles: ['CHANNEL_ADMIN'] });
    expect(allowedBy(f, token('dm_1'))).toBe('denied:no_grant');
  });
  it('CHANNEL_ADMIN: messages and all ticket data in a channel that is not a DM', () => {
    const admin = channel({ userRole: 'ADMIN' });
    for (const entityType of ['message', 'ticket', 'ticket_title', 'email', 'email_subject', 'form_value', 'ticket_activity'] as const) {
      expect(allowedBy(facts({ entity: entity({ entityType, channel: admin, ticket: entityType === 'message' ? null : ticket() }) }))).toBe('CHANNEL_ADMIN');
    }
    expect(allowedBy(facts({ entity: entity({ channel: channel({ userRole: 'MEMBER' }) }) }))).toBe('denied:no_grant');
  });
  it('ticket roles apply to everything linked to the ticket', () => {
    const cases: Array<[Partial<RevealTicket>, Partial<RevealUser>, string]> = [
      [{ createdBy: 'u_me' }, {}, 'TICKET_CREATOR'],
      [{ assignedTo: 'u_me' }, {}, 'ASSIGNEE'],
      [{ userGroupId: 'grp_1' }, { groupIds: ['grp_1'] }, 'ASSIGNED_GROUP'],
      [{ userGroupId: 'grp_1' }, { groupIds: ['grp_2'] }, 'denied:no_grant'],
      [{ userGroupId: null }, { groupIds: ['grp_1'] }, 'denied:no_grant'],
    ];
    for (const [t, u, expected] of cases) {
      for (const entityType of ['ticket', 'ticket_title', 'message', 'email', 'email_subject', 'ticket_activity', 'form_value'] as const) {
        expect(allowedBy(facts({ user: user(u), entity: entity({ entityType, ticket: ticket(t) }) }))).toBe(expected);
      }
    }
  });
  it('a form value on a channel has no ticket: CHANNEL_ADMIN only', () => {
    expect(allowedBy(facts({ entity: entity({ entityType: 'form_value', ticket: null, channel: channel({ userRole: 'ADMIN' }) }) }))).toBe('CHANNEL_ADMIN');
    expect(allowedBy(facts({ entity: entity({ entityType: 'form_value', ticket: null }) }))).toBe('denied:no_grant');
  });
  it('the order of the table decides the recorded basis; a default role wins over a grant (D14)', () => {
    const f = facts({ entity: entity({ senderId: 'u_me', channel: channel({ userRole: 'ADMIN' }), ticket: ticket({ createdBy: 'u_me', assignedTo: 'u_me' }) }), grants: [grant()] });
    const d = one(f);
    expect(d).toMatchObject({ allowed: true, basis: 'SENDER' });
    expect(d.allowed && d.grantId).toBeUndefined();
    expect(allowedBy({ ...f, enabledRoles: ['ASSIGNEE', 'TICKET_CREATOR'] })).toBe('TICKET_CREATOR');
  });
  it('a role turned off in dlp.defaultReveal stops applying at once (D13); none on = grants only', () => {
    const e = entity({ senderId: 'u_me', ticket: ticket({ assignedTo: 'u_me' }) });
    const without = (role: DlpDefaultRevealRole) => DLP_DEFAULT_REVEAL_ROLES.filter(r => r !== role);
    expect(allowedBy(facts({ entity: e, enabledRoles: without('SENDER') }))).toBe('ASSIGNEE');
    expect(allowedBy(facts({ entity: e, enabledRoles: [] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: e, enabledRoles: [], grants: [grant()] }))).toBe('GRANT');
  });
  it('D1: a token copied into another channel gets no default role there', () => {
    const origin = channel({ id: 'ch_origin', userRole: null, visibility: 'PRIVATE' });
    const dmWithSelf = channel({ id: 'dm_self', scopeType: 'DM', visibility: 'PRIVATE', userRole: 'ADMIN' });
    const f = facts({
      entity: entity({ channel: dmWithSelf, senderId: 'u_me', conversationCreatedBy: 'u_me' }),
      originChannels: new Map([['ch_origin', origin], ['dm_self', dmWithSelf]]),
    });
    expect(allowedBy(f, token('ch_origin'))).toBe('denied:no_grant');
    // the same user with a grant on the origin channel can reveal the copy
    expect(allowedBy({ ...f, grants: [grant({ scopeId: 'ch_origin' })] }, token('ch_origin'))).toBe('GRANT');
    // and a grant on the channel it was pasted into does not help
    expect(allowedBy({ ...f, grants: [grant({ scopeId: 'dm_self' })] }, token('ch_origin'))).toBe('denied:no_grant');
  });
  it('D4: values of an old DM stay revealable to its participants after the history moved to a group DM', () => {
    const oldDm = channel({ id: 'dm_old', scopeType: 'DM', visibility: 'PRIVATE', userRole: 'MEMBER' });
    const newGroup = channel({ id: 'gdm_new', scopeType: 'GROUP_DM', visibility: 'PRIVATE', userRole: 'MEMBER' });
    const original = facts({ entity: entity({ channel: newGroup }), originChannels: new Map([['dm_old', oldDm], ['gdm_new', newGroup]]) });
    expect(allowedBy(original, token('dm_old'))).toBe('DM_PARTICIPANT');
    const added = { ...original, originChannels: new Map([['dm_old', { ...oldDm, userRole: null }], ['gdm_new', newGroup]]) };
    expect(allowedBy(added, token('dm_old'))).toBe('denied:no_grant');
    expect(allowedBy(added, token('gdm_new'))).toBe('DM_PARTICIPANT');
  });
});

describe('step 4: grants', () => {
  const e = entity({ entityType: 'ticket', ticket: ticket() });
  it('piiType must match, or be ALL', () => {
    expect(allowedBy(facts({ entity: e, grants: [grant({ piiType: 'PHONE' })] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: e, grants: [grant({ piiType: 'PAN' })] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, grants: [grant({ piiType: 'PAN' })] }), token('ch_1', 'PHONE'))).toBe('denied:no_grant');
  });
  it('a grant of another user is not mine; a group grant covers the group\'s members as of now', () => {
    expect(allowedBy(facts({ entity: e, grants: [grant({ userId: 'u_other' })] }))).toBe('denied:no_grant');
    const groupGrant = grant({ subjectType: 'GROUP', userId: null, userGroupId: 'grp_1' });
    expect(allowedBy(facts({ entity: e, user: user({ groupIds: ['grp_1'] }), grants: [groupGrant] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, user: user({ groupIds: [] }), grants: [groupGrant] }))).toBe('denied:no_grant');
  });
  it('scope WORKSPACE covers every token; PROJECT and CHANNEL go by the origin channel', () => {
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'WORKSPACE', scopeId: 'ws_2' })] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'PROJECT', scopeId: 'p_1' })] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'PROJECT', scopeId: 'p_2' })] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'CHANNEL', scopeId: 'ch_2' })] }))).toBe('denied:no_grant');
  });
  it('BOARD: the ticket is on that board now and the token was first written in the ticket\'s channel', () => {
    const board = grant({ scopeType: 'BOARD', scopeId: 'b_1' });
    expect(allowedBy(facts({ entity: e, grants: [board] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: entity({ entityType: 'form_value', ticket: ticket() }), grants: [board] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: entity({ entityType: 'ticket', ticket: ticket({ boardId: 'b_2' }) }), grants: [board] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: entity({ ticket: null }), grants: [board] }))).toBe('denied:no_grant');
    const other = channel({ id: 'ch_2' });
    const f = facts({ entity: e, grants: [board], originChannels: new Map([['ch_1', channel()], ['ch_2', other]]) });
    expect(allowedBy(f, token('ch_2'))).toBe('denied:no_grant');
  });
  it('CONVERSATION: messages, emails and subjects of that thread only, not the ticket\'s own fields', () => {
    const share = grant({ scopeType: 'CONVERSATION', scopeId: 'conv_1' });
    for (const entityType of ['message', 'email', 'email_subject'] as const) {
      expect(allowedBy(facts({ entity: entity({ entityType, ticket: ticket() }), grants: [share] }))).toBe('GRANT');
    }
    for (const entityType of ['ticket', 'ticket_title', 'form_value', 'ticket_activity'] as const) {
      expect(allowedBy(facts({ entity: entity({ entityType, ticket: ticket() }), grants: [share] }))).toBe('denied:no_grant');
    }
    expect(allowedBy(facts({ entity: entity({ conversationId: 'conv_2' }), grants: [share] }))).toBe('denied:no_grant');
    const other = channel({ id: 'ch_2' });
    const f = facts({ entity: entity(), grants: [share], originChannels: new Map([['ch_1', channel()], ['ch_2', other]]) });
    expect(allowedBy(f, token('ch_2'))).toBe('denied:no_grant');
  });
  it('the grant id is recorded', () => {
    expect(one(facts({ entity: e, grants: [grant({ id: 'g_42' })] }))).toMatchObject({ allowed: true, basis: 'GRANT', grantId: 'g_42' });
  });
});

describe('several tokens', () => {
  it('each token is decided on its own', () => {
    const f = facts({ entity: entity({ senderId: 'u_me' }) });
    const out = decideTokens(f, [token(), 'junk', token('ch_nowhere')]);
    expect(out.map(d => (d.allowed ? d.basis : d.denyReason))).toEqual(['SENDER', 'malformed_token', 'scope_not_in_workspace']);
  });
});
