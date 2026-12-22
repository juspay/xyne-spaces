// Run with: npx tsx --test src/services/dlp/revealRules.nodetest.ts
// node:test, not jest: this module is pure, and the backend's jest setup needs a database.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decideTokens,
  originKey,
  revealableTypesIn,
  type RevealChannel,
  type RevealEntity,
  type RevealFacts,
  type RevealGrant,
  type RevealTicket,
  type RevealUser,
} from './revealRules';
import { DLP_DEFAULT_REVEAL_ROLES, type DlpDefaultRevealRole } from './types';

const WS = 'ws_1';
const RAND = 'Zr8Wq2LmT5vNx0AeQ4tL9w';
const MAC = 'k8Jd3fA9Lq2XwP0s7Hn4Bv6Cm1Zy5Rt8Ue2Io3Qa4Ws';
/** A token created in the row `message:<originId>`. */
const token = (originId = 'msg_1', type = 'PAN'): string => `dlp1.${type}.message.${originId}.${RAND}.${MAC}`;

const user = (over: Partial<RevealUser> = {}): RevealUser => ({ id: 'u_me', workspaceId: WS, status: 'ACTIVE', leftAt: null, role: 'MEMBER', userType: 'USER', groupIds: [], ...over });
const channel = (over: Partial<RevealChannel> = {}): RevealChannel => ({ id: 'ch_1', workspaceId: WS, scopeType: 'DEFAULT', visibility: 'PUBLIC', projectId: 'p_1', userRole: 'MEMBER', ...over });
const ticket = (over: Partial<RevealTicket> = {}): RevealTicket => ({ id: 't_1', channelId: 'ch_1', projectId: 'p_1', boardId: 'b_1', createdBy: 'u_other', assignedTo: null, userGroupId: null, ...over });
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

/**
 * `entity` is the row the token is seen in. The token names `message:msg_1` as its origin; that
 * row is `origin`, or the entity itself (the usual case: a token is read where it was created).
 */
const facts = (over: Partial<RevealFacts> & { origin?: RevealEntity | null } = {}): RevealFacts => {
  const { origin, ...rest } = over;
  const e = rest.entity === undefined ? entity() : rest.entity;
  const o = origin === undefined ? e : origin;
  return {
    user: user(),
    entity: e,
    origins: new Map(o ? [[originKey('message', 'msg_1'), o]] : []),
    grants: [],
    enabledRoles: DLP_DEFAULT_REVEAL_ROLES,
    ...rest,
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

describe('step 1: access to the row the token is seen in', () => {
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

describe('steps 2 to 4: the token and its origin row', () => {
  it('a malformed token', () => {
    const d = one(facts({ entity: entity({ senderId: 'u_me' }) }), 'dlp1.PAN.nope');
    expect(d).toMatchObject({ allowed: false, denyReason: 'malformed_token', tokenId: '' });
  });
  it('an origin row that is not in this workspace, or was deleted: the value can no longer be revealed', () => {
    const f = facts({ entity: entity({ senderId: 'u_me' }), grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] });
    expect(allowedBy(f, token('msg_gone'))).toBe('denied:origin_not_found');
  });
  it('the user must be able to open the origin row too', () => {
    const elsewhere = entity({ channel: channel({ id: 'ch_private', visibility: 'PRIVATE', userRole: null }) });
    const f = facts({ entity: entity(), origin: elsewhere, grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] });
    expect(allowedBy(f)).toBe('denied:no_origin_access');
    // an origin message shown to another user only
    expect(allowedBy(facts({ entity: entity(), origin: entity({ visibleTo: 'u_other' }) }))).toBe('denied:no_origin_access');
  });
  it('the audit fields carry the token id, type and origin row, never the token\'s random part', () => {
    const d = one(facts());
    expect(d).toMatchObject({ tokenId: MAC, piiType: 'PAN', originType: 'message', originId: 'msg_1' });
    expect(JSON.stringify({ ...d, token: undefined })).not.toContain(RAND);
  });
});

describe('step 5: default reveal roles', () => {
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
    expect(allowedBy(facts({ entity: entity({ channel: dm }) }))).toBe('DM_PARTICIPANT');
    const group = channel({ id: 'dm_2', scopeType: 'GROUP_DM', visibility: 'PRIVATE', userRole: 'MEMBER' });
    expect(allowedBy(facts({ entity: entity({ channel: group }) }))).toBe('DM_PARTICIPANT');
    expect(allowedBy(facts({ entity: entity({ channel: dm }), enabledRoles: ['CHANNEL_ADMIN'] }))).toBe('denied:no_grant');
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
  it('a token copied into another place is decided on its origin row, not on where it is read', () => {
    // Pasted into a DM with yourself, where you are the sender and the thread's creator.
    const dmWithSelf = channel({ id: 'dm_self', scopeType: 'DM', visibility: 'PRIVATE', userRole: 'ADMIN' });
    const here = entity({ channel: dmWithSelf, senderId: 'u_me', conversationCreatedBy: 'u_me' });
    const origin = entity({ channel: channel({ id: 'ch_origin' }) });
    const f = facts({ entity: here, origin });
    expect(allowedBy(f)).toBe('denied:no_grant');
    // a grant on the origin's channel reveals the copy; a grant on the place it was pasted into does not
    expect(allowedBy({ ...f, grants: [grant({ scopeId: 'ch_origin' })] })).toBe('GRANT');
    expect(allowedBy({ ...f, grants: [grant({ scopeId: 'dm_self' })] })).toBe('denied:no_grant');
    // the origin row's own roles apply wherever the copy is read
    expect(allowedBy(facts({ entity: here, origin: entity({ channel: channel({ id: 'ch_origin' }), senderId: 'u_me' }) }))).toBe('SENDER');
  });
  it('rights follow the origin row: after its ticket moves to another channel, the new channel decides', () => {
    const moved = entity({ entityType: 'ticket', channel: channel({ id: 'ch_new', userRole: 'ADMIN' }), ticket: ticket({ channelId: 'ch_new' }) });
    expect(allowedBy(facts({ entity: moved }))).toBe('CHANNEL_ADMIN');
    expect(allowedBy(facts({ entity: moved, enabledRoles: [], grants: [grant({ scopeId: 'ch_1' })] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: moved, enabledRoles: [], grants: [grant({ scopeId: 'ch_new' })] }))).toBe('GRANT');
  });
  it('a ticket linked to a board only (no channel): opened by its project rule, ticket roles and board grants apply', () => {
    const boardOnly = (over: Partial<RevealEntity> = {}) => entity({ entityType: 'ticket', channel: null, ticket: ticket({ channelId: '', assignedTo: 'u_me' }), ...over });
    expect(allowedBy(facts({ entity: boardOnly() }))).toBe('denied:no_entity_access');
    expect(allowedBy(facts({ entity: boardOnly({ inTicketProject: false }) }))).toBe('denied:no_entity_access');
    expect(allowedBy(facts({ entity: boardOnly({ inTicketProject: true }) }))).toBe('ASSIGNEE');
    const unassigned = boardOnly({ inTicketProject: true, ticket: ticket({ channelId: '' }) });
    expect(allowedBy(facts({ entity: unassigned }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: unassigned, grants: [grant({ scopeType: 'BOARD', scopeId: 'b_1' })] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: unassigned, grants: [grant({ scopeType: 'PROJECT', scopeId: 'p_1' })] }))).toBe('GRANT');
    // a row with neither a channel nor a ticket is never open
    expect(allowedBy(facts({ entity: entity({ channel: null, inTicketProject: true }) }))).toBe('denied:no_entity_access');
  });
});

describe('step 5: grants', () => {
  const e = entity({ entityType: 'ticket', ticket: ticket() });
  it('piiType must match, or be ALL', () => {
    expect(allowedBy(facts({ entity: e, grants: [grant({ piiType: 'PHONE' })] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: e, grants: [grant({ piiType: 'PAN' })] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, grants: [grant({ piiType: 'PAN' })] }), token('msg_1', 'PHONE'))).toBe('denied:no_grant');
  });
  it('a grant of another user is not mine; a group grant covers the group\'s members as of now', () => {
    expect(allowedBy(facts({ entity: e, grants: [grant({ userId: 'u_other' })] }))).toBe('denied:no_grant');
    const groupGrant = grant({ subjectType: 'GROUP', userId: null, userGroupId: 'grp_1' });
    expect(allowedBy(facts({ entity: e, user: user({ groupIds: ['grp_1'] }), grants: [groupGrant] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, user: user({ groupIds: [] }), grants: [groupGrant] }))).toBe('denied:no_grant');
  });
  it('scope WORKSPACE covers every token; PROJECT and CHANNEL go by the channel of the origin row', () => {
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'WORKSPACE', scopeId: WS })] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'WORKSPACE', scopeId: 'ws_2' })] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'PROJECT', scopeId: 'p_1' })] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'PROJECT', scopeId: 'p_2' })] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: e, grants: [grant({ scopeType: 'CHANNEL', scopeId: 'ch_2' })] }))).toBe('denied:no_grant');
  });
  it('BOARD: the origin row is a ticket (or belongs to one) that is on that board now', () => {
    const board = grant({ scopeType: 'BOARD', scopeId: 'b_1' });
    expect(allowedBy(facts({ entity: e, grants: [board] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: entity({ entityType: 'form_value', ticket: ticket() }), grants: [board] }))).toBe('GRANT');
    expect(allowedBy(facts({ entity: entity({ entityType: 'ticket', ticket: ticket({ boardId: 'b_2' }) }), grants: [board] }))).toBe('denied:no_grant');
    expect(allowedBy(facts({ entity: entity({ ticket: null }), grants: [board] }))).toBe('denied:no_grant');
    // read on a ticket of that board, but created in a row that is not on it
    expect(allowedBy(facts({ entity: e, origin: entity({ ticket: null }), grants: [board] }))).toBe('denied:no_grant');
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
    // a token copied into the shared thread from another thread stays hidden
    expect(allowedBy(facts({ entity: entity(), origin: entity({ conversationId: 'conv_2' }), grants: [share] }))).toBe('denied:no_grant');
  });
  it('the grant id is recorded', () => {
    expect(one(facts({ entity: e, grants: [grant({ id: 'g_42' })] }))).toMatchObject({ allowed: true, basis: 'GRANT', grantId: 'g_42' });
  });
});

describe('several tokens', () => {
  it('each token is decided on its own', () => {
    const f = facts({ entity: entity({ senderId: 'u_me' }) });
    const out = decideTokens(f, [token(), 'junk', token('msg_nowhere')]);
    expect(out.map(d => (d.allowed ? d.basis : d.denyReason))).toEqual(['SENDER', 'malformed_token', 'origin_not_found']);
  });
});

describe('what a reply may carry: the types a sender may see in a conversation', () => {
  const conversation = (over: Partial<RevealEntity> = {}) => entity({ senderId: null, ...over });
  const types = (u: RevealUser, c: RevealEntity | null, grants: RevealGrant[] = [], roles: readonly DlpDefaultRevealRole[] = DLP_DEFAULT_REVEAL_ROLES) => revealableTypesIn(u, c, grants, roles);
  it('a role on the conversation gives every type', () => {
    expect(types(user(), conversation({ ticket: ticket({ assignedTo: 'u_me' }) }))).toBe('ALL');
    expect(types(user(), conversation({ channel: channel({ userRole: 'ADMIN' }) }))).toBe('ALL');
  });
  it('no role and no grant: nothing, so the reply goes out with placeholders', () => {
    expect(types(user(), conversation())).toEqual([]);
    expect(types(user(), null)).toEqual([]);
    expect(types(user({ role: 'GUEST' }), conversation({ ticket: ticket({ assignedTo: 'u_me' }) }))).toEqual([]);
    expect(types(user(), conversation({ channel: channel({ visibility: 'PRIVATE', userRole: null }), ticket: ticket({ assignedTo: 'u_me' }) }))).toEqual([]);
  });
  it('grants give their own types; having sent a message in the thread gives nothing', () => {
    expect(types(user(), conversation(), [grant({ piiType: 'PHONE' }), grant({ id: 'g_2', piiType: 'EMAIL' })])).toEqual(['PHONE', 'EMAIL']);
    expect(types(user(), conversation(), [grant({ piiType: 'PHONE' }), grant({ id: 'g_2', scopeType: 'CONVERSATION', scopeId: 'conv_1' })])).toBe('ALL');
    expect(types(user(), conversation(), [grant({ scopeId: 'ch_2' })])).toEqual([]);
    expect(types(user(), entity({ senderId: 'u_me' }))).toEqual([]);
  });
});
