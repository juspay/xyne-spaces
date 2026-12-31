// @xyne/shared ships ESM that jest cannot parse; the ACLs under test read only these enums.
jest.mock('@xyne/shared', () => ({
  GuestEntity: {},
  CanvasVisibility: {},
  ChannelVisibility: {},
  FormContextType: {},
  CanvasRole: {},
  CallType: { HEADLESS: 'HEADLESS' },
  CallVisibility: { PUBLIC: 'PUBLIC' },
  EntityUserAccess: {},
  ShareableEntityType: {},
}));
// Slack Connect reach pulls in flags and telemetry; these tests do not exercise it.
jest.mock('@/database/connectGroup', () => ({ connectReachWhere: jest.fn() }));

import type { Request } from 'express';
import type { Db } from '@/database/db';
import type { AppPrincipal } from '@/database/tenant/context';
import { getContextOrNull, tenantScopeMiddleware } from '@/database/tenant/context';
import { MessagesACL } from './tables/messages-acl';
import { ConversationsACL } from './tables/conversations-acl';
import { CallsACL } from './tables/calls-acl';
import { CallParticipantsACL } from './tables/call-participants-acl';
import { CanvasesACL } from './tables/canvases-acl';
import { ChannelsACL } from './tables/channels-acl';
import { BaseQueryACL } from './base-acl';
import { EitherACL } from './either-acl';
import { SystemScope, hasScope, onBehalfOfContext, subjectCallThreadIds, subjectConversationIds } from './app-principal';

const ws = 'ws-1';
const appUser = 'u-app';

function principal(over: Partial<AppPrincipal> = {}): AppPrincipal {
  return {
    appId: 'app-1',
    installedAppId: 'inst-1',
    permissions: [SystemScope.CALL_THREAD],
    system: true,
    subject: { call: 'room-1' },
    ...over,
  };
}

function lookup(heads: { conversationId: string }[] = [{ conversationId: 'conv-call' }]) {
  return {
    message: { findMany: jest.fn().mockResolvedValue(heads) },
    conversation: { findFirst: jest.fn().mockResolvedValue(null) },
    channelParticipant: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
    channel: { findFirst: jest.fn().mockResolvedValue({ isArchived: false }), findMany: jest.fn().mockResolvedValue([]) },
    userGroupMapping: { findMany: jest.fn().mockResolvedValue([]) },
    entityAccess: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

describe('hasScope', () => {
  it('gives a system scope only to a system app holding it', () => {
    expect(hasScope({ app: principal() }, SystemScope.CALL_THREAD)).toBe(true);
    expect(hasScope({ app: principal({ system: false }) }, SystemScope.CALL_THREAD)).toBe(false);
    expect(hasScope({ app: principal({ permissions: [] }) }, SystemScope.CALL_THREAD)).toBe(false);
    expect(hasScope({}, SystemScope.CALL_THREAD)).toBe(false);
  });

  it('gives an ordinary scope to any app holding it', () => {
    expect(hasScope({ app: principal({ system: false, permissions: ['chat:write'] }) }, 'chat:write')).toBe(true);
  });
});

describe('subjectCallThreadIds', () => {
  it("finds the subject call's thread by its head message, once per run", async () => {
    const db = lookup();
    const ctx = { workspaceId: ws, app: principal() };
    await expect(subjectCallThreadIds(db as unknown as Db, ctx, SystemScope.CALL_THREAD)).resolves.toEqual(['conv-call']);
    await subjectCallThreadIds(db as unknown as Db, ctx, SystemScope.CALL_THREAD);
    expect(db.message.findMany).toHaveBeenCalledTimes(1);
    expect(db.message.findMany.mock.calls[0][0].where).toMatchObject({ workspaceId: ws, msgType: 'SYSTEM' });
  });

  it("takes the call's head message or a recording's thread anchor, only when the system posted it", async () => {
    const db = lookup();
    await subjectCallThreadIds(db as unknown as Db, { workspaceId: ws, app: principal() }, SystemScope.CALL_THREAD);
    const where = db.message.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ senderId: 'system', metadata: { path: ['callId'], equals: 'room-1' } });
    expect(where.OR).toEqual([
      { metadata: { path: ['isCallMessage'], equals: true } },
      { metadata: { path: ['isRecordingMessage'], equals: true } },
    ]);
  });

  it('reaches nothing without a call subject or the scope', async () => {
    const db = lookup();
    const noSubject = { workspaceId: ws, app: principal({ subject: undefined }) };
    const flowSubject = { workspaceId: ws, app: principal({ subject: { flowRun: 't-1' } }) };
    const external = { workspaceId: ws, app: principal({ system: false }) };
    for (const ctx of [noSubject, flowSubject, external, { workspaceId: ws }]) {
      await expect(subjectCallThreadIds(db as unknown as Db, ctx, SystemScope.CALL_THREAD)).resolves.toEqual([]);
    }
    expect(db.message.findMany).not.toHaveBeenCalled();
  });
});

describe('MessagesACL for a system app running for a call', () => {
  it("lets it post in the call's thread as itself, not as someone else", async () => {
    const db = lookup();
    const acl = new MessagesACL({ userId: appUser, workspaceId: ws, app: principal() }, db as unknown as Db);
    await expect(acl.canCreate({ conversationId: 'conv-call', senderId: appUser } as never)).resolves.toBe(true);
    await expect(acl.canCreate({ conversationId: 'conv-call', senderId: 'u-alice' } as never)).resolves.toBe(false);
  });

  it('refuses any other conversation the app has no membership in', async () => {
    const db = lookup();
    db.conversation.findFirst.mockResolvedValue({
      channel: { id: 'ch-private', isArchived: false, visibility: 'PRIVATE', workspaceId: ws, scopeType: 'CHANNEL' },
    });
    const acl = new MessagesACL({ userId: appUser, workspaceId: ws, app: principal() }, db as unknown as Db);
    await expect(acl.canCreate({ conversationId: 'conv-other', senderId: appUser } as never)).resolves.toBe(false);
  });

  it("reads the call's thread on top of its channels", async () => {
    const db = lookup();
    const acl = new MessagesACL({ userId: appUser, workspaceId: ws, app: principal() }, db as unknown as Db);
    const where = JSON.stringify(await acl.getWhereClause());
    expect(where).toContain('"conversationId":{"in":["conv-call"]}');
  });

  it("leaves a person's read unchanged and makes no lookup for it", async () => {
    const db = lookup();
    const acl = new MessagesACL({ userId: 'u-alice', workspaceId: ws }, db as unknown as Db);
    expect(JSON.stringify(await acl.getWhereClause())).not.toContain('conv-call');
    expect(db.message.findMany).not.toHaveBeenCalled();
  });
});

describe('ConversationsACL for a system app running for a call', () => {
  it("reads the call's thread", async () => {
    const db = lookup();
    const acl = new ConversationsACL({ userId: appUser, workspaceId: ws, app: principal() }, db as unknown as Db);
    expect(JSON.stringify(await acl.getWhereClause())).toContain('"conversationId":{"in":["conv-call"]}');
  });
});

/** What `read` sees inside the scope a request opens (tenantScopeMiddleware, as every HTTP request). */
function inRequest<T>(req: Request, read: () => T): T {
  let seen: T | undefined;
  tenantScopeMiddleware(req, {} as never, () => {
    seen = read();
  });
  return seen as T;
}

describe('request context', () => {
  const user = { id: appUser, workspaceId: ws, role: 'MEMBER', orgRole: 'MEMBER', memberId: 'm-1' };

  it('carries the app principal set on req.auth', () => {
    const auth = principal();
    const req = { user, auth, headers: {} } as unknown as Request;
    const app = inRequest(req, () => getContextOrNull()?.app);
    expect(app).toMatchObject({ appId: 'app-1', system: true, subject: { call: 'room-1' } });
    // Same object for every query of the run, so per-run caches hold.
    expect(inRequest(req, () => getContextOrNull()?.app)).toBe(app);
  });

  it('marks an external app (authenticator req.auth, no system flag) as not system', () => {
    const req = { user, auth: { appId: 'a', installedAppId: 'i', permissions: ['chat:write'], permissionsStale: false } } as unknown as Request;
    expect(inRequest(req, () => getContextOrNull()?.app?.system)).toBe(false);
  });

  it("has no app for a person's request", () => {
    const req = { user } as unknown as Request;
    expect(inRequest(req, () => getContextOrNull()?.app)).toBeUndefined();
  });
});

describe('system.call_artifacts:write', () => {
  const artifacts = (over: Partial<AppPrincipal> = {}) =>
    principal({ permissions: [SystemScope.CALL_ARTIFACTS], ...over });

  it("creates the subject call's canvas without channel membership, as its creator only", async () => {
    const db = lookup();
    const acl = new CanvasesACL({ userId: appUser, workspaceId: ws, app: artifacts() }, db as unknown as Db);
    const canvas = { channelId: 'ch-1', createdBy: appUser, workspaceId: ws, metadata: { callId: 'room-1' } };
    await expect(acl.canCreate(canvas as never)).resolves.toBe(true);
    // Another call's canvas, or one credited to someone else, falls back to channel membership.
    await expect(acl.canCreate({ ...canvas, metadata: { callId: 'room-2' } } as never)).resolves.toBe(false);
    await expect(acl.canCreate({ ...canvas, createdBy: 'u-alice' } as never)).resolves.toBe(false);
  });

  it('grants nothing to an external app holding the same scope', async () => {
    const db = lookup();
    const acl = new CanvasesACL({ userId: appUser, workspaceId: ws, app: artifacts({ system: false }) }, db as unknown as Db);
    const canvas = { channelId: 'ch-1', createdBy: appUser, workspaceId: ws, metadata: { callId: 'room-1' } };
    await expect(acl.canCreate(canvas as never)).resolves.toBe(false);
  });

  it('reads and updates the subject call, and reads its participants', async () => {
    const db = lookup();
    const ctx = { userId: appUser, workspaceId: ws, app: artifacts() };
    const calls = new CallsACL(ctx, db as unknown as Db);
    expect(JSON.stringify(await calls.getWhereClause())).toContain('{"externalId":"room-1"}');
    expect(JSON.stringify(await calls.getMutateWhere())).toContain('{"externalId":"room-1"}');
    const participants = new CallParticipantsACL(ctx, db as unknown as Db);
    expect(JSON.stringify(await participants.getWhereClause())).toContain('{"externalId":"room-1"}');
  });

  it("leaves a person's call rules unchanged", async () => {
    const db = lookup();
    const calls = new CallsACL({ userId: 'u-alice', workspaceId: ws }, db as unknown as Db);
    expect(JSON.stringify(await calls.getWhereClause())).not.toContain('externalId');
    expect(JSON.stringify(await calls.getMutateWhere())).not.toContain('externalId');
  });
});

describe('system.meet_summary:write', () => {
  const meet = (over: Partial<AppPrincipal> = {}) =>
    principal({ permissions: [SystemScope.MEET_SUMMARY], subject: { meetConversation: 'conv-ticket' }, ...over });

  it('reaches only the conversation the callback names, without looking anything up', async () => {
    const db = lookup();
    await expect(subjectConversationIds(db as unknown as Db, { workspaceId: ws, app: meet() })).resolves.toEqual(['conv-ticket']);
    await expect(subjectConversationIds(db as unknown as Db, { workspaceId: ws, app: meet({ permissions: [SystemScope.CALL_THREAD] }) })).resolves.toEqual([]);
    await expect(subjectConversationIds(db as unknown as Db, { workspaceId: ws, app: meet({ system: false }) })).resolves.toEqual([]);
    expect(db.message.findMany).not.toHaveBeenCalled();
  });

  it('lets it post there as itself', async () => {
    const db = lookup();
    const acl = new MessagesACL({ userId: appUser, workspaceId: ws, app: meet() }, db as unknown as Db);
    await expect(acl.canCreate({ conversationId: 'conv-ticket', senderId: appUser } as never)).resolves.toBe(true);
    await expect(acl.canCreate({ conversationId: 'conv-ticket', senderId: 'u-alice' } as never)).resolves.toBe(false);
  });
});

describe('system.automation_run:write', () => {
  const author = { userId: 'u-author', role: 'MEMBER', orgRole: 'MEMBER', memberId: 'm-author' };
  const run = (over: Partial<AppPrincipal> = {}) =>
    principal({
      permissions: [SystemScope.AUTOMATION_RUN],
      subject: { automationRun: { automationId: 'auto-1', author } },
      ...over,
    });
  const appCtx = (app = run()) => ({ userId: appUser, workspaceId: ws, app });

  /** The rule the ACL extension builds for the run: the app's own, or the author's. */
  function eitherFor<A extends BaseQueryACL>(Table: new (c: never, p: Db) => A, db: unknown, app = run()) {
    const ctx = appCtx(app);
    const onBehalfOf = onBehalfOfContext(ctx);
    if (!onBehalfOf) throw new Error('no author context');
    return new EitherACL(ctx, db as Db, new Table(ctx as never, db as Db), new Table(onBehalfOf as never, db as Db));
  }

  it("acts within the author's reach, as the author and never as an app", () => {
    expect(onBehalfOfContext(appCtx())).toEqual({ ...author, workspaceId: ws });
    expect(onBehalfOfContext(appCtx())).not.toHaveProperty('app');
  });

  it('reaches no one without the scope, a system app, or an automation subject', () => {
    expect(onBehalfOfContext(appCtx(run({ permissions: [SystemScope.CALL_THREAD] })))).toBeNull();
    expect(onBehalfOfContext(appCtx(run({ system: false })))).toBeNull();
    expect(onBehalfOfContext(appCtx(run({ subject: { call: 'call-1' } })))).toBeNull();
    expect(onBehalfOfContext({ userId: 'u-alice', workspaceId: ws })).toBeNull();
  });

  it("reads what the app can see or what the author can", async () => {
    const where = JSON.stringify(await eitherFor(ChannelsACL, lookup()).getWhereClause());
    expect(where).toContain('"userId":"u-app"');
    expect(where).toContain('"userId":"u-author"');
  });

  it("starts a conversation in a private channel only while the author is in it", async () => {
    const db = lookup();
    db.channel.findFirst.mockResolvedValue({ isArchived: false, visibility: 'PRIVATE' });
    const conversations = eitherFor(ConversationsACL, db);
    await expect(conversations.canCreate({ channelId: 'ch-private' })).resolves.toBe(false);

    db.channelParticipant.findFirst.mockImplementation(async ({ where }: { where: { userId: string } }) =>
      where.userId === 'u-author' ? { id: 'cp-author' } : null,
    );
    await expect(conversations.canCreate({ channelId: 'ch-private' })).resolves.toBe(true);
  });

  it('posts as itself in a conversation the author can post in, never in an archived channel', async () => {
    const db = lookup();
    db.conversation.findFirst.mockResolvedValue({
      channel: { id: 'ch-1', isArchived: false, visibility: 'PRIVATE', workspaceId: ws, scopeType: 'CHANNEL' },
    });
    db.channelParticipant.findFirst.mockImplementation(async ({ where }: { where: { userId: string } }) =>
      where.userId === 'u-author' ? { id: 'cp-author' } : null,
    );
    const messages = eitherFor(MessagesACL, db);
    await expect(messages.canCreate({ conversationId: 'conv-1', senderId: appUser })).resolves.toBe(true);

    db.conversation.findFirst.mockResolvedValue({
      channel: { id: 'ch-1', isArchived: true, visibility: 'PUBLIC', workspaceId: ws, scopeType: 'CHANNEL' },
    });
    await expect(messages.canCreate({ conversationId: 'conv-1', senderId: appUser })).resolves.toBe(false);
  });
});

describe('EitherACL', () => {
  class Fixed extends BaseQueryACL {
    constructor(private readonly where: Record<string, unknown> | null, private readonly create = false) {
      super({ userId: 'u', workspaceId: ws }, {} as Db);
    }
    override async getWhereClause() { return this.where; }
    override async getMutateWhere() { return this.where; }
    override async canCreate() { return this.create; }
  }
  const either = (a: Fixed, b: Fixed) => new EitherACL({ userId: appUser, workspaceId: ws }, {} as Db, a, b);

  it('allows a row when either rule does, and no other', async () => {
    const acl = either(new Fixed({ id: 'a' }), new Fixed({ id: 'b' }, true));
    await expect(acl.getWhereClause()).resolves.toEqual({ OR: [{ id: 'a' }, { id: 'b' }] });
    await expect(acl.getMutateWhere()).resolves.toEqual({ OR: [{ id: 'a' }, { id: 'b' }] });
    await expect(acl.canCreate({})).resolves.toBe(true);
    await expect(either(new Fixed({ id: 'a' }), new Fixed({ id: 'b' })).canCreate({})).resolves.toBe(false);
  });

  it('widens to the workspace, or to no scope, only when one side already does', async () => {
    await expect(either(new Fixed({ id: 'a' }), new Fixed(null)).getWhereClause()).resolves.toBeNull();
    await expect(either(new Fixed({}), new Fixed({ id: 'b' })).getWhereClause()).resolves.toEqual({});
  });
});
