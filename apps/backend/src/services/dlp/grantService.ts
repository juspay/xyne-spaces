// Reveal grants and the reveal decision's facts (DLP spec sections 7.3 to 7.7 and 8).
// The decision itself is in revealRules.ts (pure); this file loads what it needs and manages
// grant rows. A grant is created only by a DLP admin on the grants page or by a share from a
// thread. No event ever creates one. A grant is never deleted: a revoke sets revokedAt.
//
// Called from routes that are workspace-scoped, so every query here is filtered to the caller's
// workspace by the database layer.
import type { Prisma } from '@prisma/client';
import { AccessType } from '@xyne/shared';
import { parseDlpToken } from '@xyne/transform/utils/dlpTokens';
import { db } from '@/database/client';
import { readFormEntityValueText } from '@/database/repositories/formEntityValueRepository';
import { repositories } from '@/database/repositories';
import {
  canOpenChannel,
  decideTokens,
  defaultRoleFor,
  automaticSenderMayRestore,
  grantCovers,
  mayRevealAtAll,
  originKey,
  revealableTypesIn,
  type RevealChannel,
  type RevealEntity,
  type RevealFacts,
  type RevealGrant,
  type RevealTicket,
  type RevealUser,
  type TokenDecision,
} from './revealRules';
import { grantActiveKey, revokedNow, type EntityRef } from './types';

/** A refusal the controller turns into an HTTP answer. */
export class DlpGrantError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'DlpGrantError';
  }
}

export interface Caller {
  id: string;
  workspaceId: string;
}

// workspaceId is selected so the audit trail can file a new grant under its workspace.
const GRANT_SELECT = {
  id: true,
  workspaceId: true,
  subjectType: true,
  userId: true,
  userGroupId: true,
  scopeType: true,
  scopeId: true,
  piiType: true,
  source: true,
  createdBy: true,
  createdAt: true,
  revokedAt: true,
  revokedBy: true,
  revokeReason: true,
  expiresAt: true,
} as const;

type GrantRow = Prisma.PiiRevealGrantGetPayload<{ select: typeof GRANT_SELECT }>;
export type GrantScopeType = 'CHANNEL' | 'CONVERSATION' | 'BOARD' | 'PROJECT' | 'WORKSPACE';
/** The columns are text (the repo has no DB enums); the grant writers only ever store these values. */
const grantView = (row: GrantRow) => ({
  ...row,
  subjectType: row.subjectType as 'USER' | 'GROUP',
  scopeType: row.scopeType as GrantScopeType,
});

// ── facts ───────────────────────────────────────────────────────────────────────────────────

/** The user as the reveal rules see them; null when there is no such user in the workspace. */
export async function loadRevealUser(userId: string, workspaceId: string): Promise<RevealUser | null> {
  const [row, groups] = await Promise.all([
    db.user.findFirst({ where: { id: userId, workspaceId }, select: { status: true, leftAt: true, role: true, userType: true } }),
    db.userGroupMapping.findMany({ where: { userId, workspaceId }, select: { userGroupId: true } }),
  ]);
  return row ? { id: userId, workspaceId, ...row, groupIds: groups.map(group => group.userGroupId) } : null;
}

async function loadChannels(ids: readonly string[], userId: string, workspaceId: string): Promise<Map<string, RevealChannel>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) {
    return new Map();
  }
  const [channels, participants] = await Promise.all([
    db.channel.findMany({
      where: { id: { in: unique }, workspaceId },
      select: { id: true, workspaceId: true, scopeType: true, visibility: true, projectId: true },
    }),
    db.channelParticipant.findMany({ where: { channelId: { in: unique }, userId, workspaceId }, select: { channelId: true, role: true } }),
  ]);
  const roles = new Map(participants.map(p => [p.channelId, p.role]));
  return new Map(channels.map(channel => [channel.id, { ...channel, userRole: roles.get(channel.id) ?? null }]));
}

const TICKET_SELECT = { id: true, channelId: true, projectId: true, boardId: true, createdBy: true, assignedTo: true, userGroupId: true } as const;
const ticketById = (id: string, workspaceId: string): Promise<RevealTicket | null> => db.ticket.findFirst({ where: { id, workspaceId }, select: TICKET_SELECT });
/** The ticket whose conversation this is, if any (Ticket.conversationId). */
const ticketOfConversation = (conversationId: string, workspaceId: string): Promise<RevealTicket | null> =>
  db.ticket.findFirst({ where: { conversationId, workspaceId }, select: TICKET_SELECT });

type EntityShape = Omit<RevealEntity, 'channel' | 'inTicketProject'> & { channelId: string | null };

/** The existing rule for opening a ticket: the user participates in a channel of its project. */
async function participatesInProject(userId: string, projectId: string, workspaceId: string): Promise<boolean> {
  if (!projectId) {
    return false;
  }
  const channels = await db.channel.findMany({ where: { projectId, workspaceId }, select: { id: true } });
  if (channels.length === 0) {
    return false;
  }
  return (await db.channelParticipant.count({ where: { userId, workspaceId, channelId: { in: channels.map(channel => channel.id) } }, take: 1 })) > 0;
}

/** Resolves an entity to its channel, conversation and ticket: ticket data inherits the ticket's roles. */
async function loadEntity(ref: EntityRef): Promise<EntityShape | null> {
  const { entityId: id, workspaceId, entityType } = ref;
  const base = { entityType, conversationId: null, conversationCreatedBy: null, senderId: null, visibleTo: null };
  switch (entityType) {
    case 'message': {
      const message = await db.message.findFirst({ where: { messageId: id, workspaceId }, select: { conversationId: true, senderId: true, visibleTo: true } });
      if (!message) {
        return null;
      }
      const [conversation, ticket] = await Promise.all([
        db.conversation.findFirst({ where: { conversationId: message.conversationId, workspaceId }, select: { channelId: true, createdBy: true } }),
        ticketOfConversation(message.conversationId, workspaceId),
      ]);
      return {
        ...base,
        channelId: conversation?.channelId ?? null,
        ticket,
        conversationId: message.conversationId,
        conversationCreatedBy: conversation?.createdBy ?? null,
        senderId: message.senderId,
        visibleTo: message.visibleTo,
      };
    }
    case 'ticket':
    case 'ticket_title': {
      const ticket = await ticketById(id, workspaceId);
      return ticket ? { ...base, channelId: ticket.channelId, ticket } : null;
    }
    case 'email':
    case 'email_subject': {
      const email = await db.email.findFirst({ where: { id, workspaceId }, select: { channelId: true, conversationId: true, sentByUserId: true } });
      if (!email) {
        return null;
      }
      return {
        ...base,
        channelId: email.channelId,
        ticket: await ticketOfConversation(email.conversationId, workspaceId),
        conversationId: email.conversationId,
        senderId: email.sentByUserId,
      };
    }
    case 'ticket_activity': {
      const activity = await db.ticketActivity.findFirst({ where: { id, workspaceId }, select: { ticketId: true } });
      const ticket = activity ? await ticketById(activity.ticketId, workspaceId) : null;
      return ticket ? { ...base, channelId: ticket.channelId, ticket } : null;
    }
    case 'form_value': {
      const value = await readFormEntityValueText(db, id);
      if (!value || value.workspaceId !== workspaceId) {
        return null;
      }
      if (value.entityType === 'CHANNEL') {
        return { ...base, channelId: value.entityId, ticket: null };
      }
      let ticketId: string | null = value.entityType === 'TICKET' ? value.entityId : null;
      if (value.entityType === 'SUB_TICKET') {
        // Sub-ticket form values take the roles of the parent ticket.
        const mapping = await db.ticketSubTicketMapping.findFirst({ where: { subTicketId: value.entityId, workspaceId }, select: { ticketId: true } });
        ticketId = mapping?.ticketId ?? null;
      }
      const ticket = ticketId ? await ticketById(ticketId, workspaceId) : null;
      return ticket ? { ...base, channelId: ticket.channelId, ticket } : null;
    }
  }
}

/**
 * Where a row belongs, narrowest first: its thread, else its channel, else its ticket's board, else
 * the workspace; with the row's channel and ticket when it has them. Null when the row does not
 * exist. Used as the place an access request asks for.
 */
export async function entityContextOf(
  ref: EntityRef,
): Promise<{ type: 'CONVERSATION' | 'CHANNEL' | 'BOARD' | 'WORKSPACE'; id: string; channelId: string | null; ticketId: string | null } | null> {
  const shape = await loadEntity(ref);
  return shape ? { ...contextOfShape(shape, ref.workspaceId), channelId: shape.channelId || null, ticketId: shape.ticket?.id ?? null } : null;
}

/**
 * Whether a grant of `scope` and `piiType` to `userId` would let them see a `tokenType` value
 * whose origin row is `ref`: the reveal rule itself (grantCovers), asked before the grant exists.
 */
export async function grantWouldCover(
  workspaceId: string,
  userId: string,
  ref: EntityRef,
  tokenType: string,
  grant: { scopeType: GrantScopeType; scopeId: string; piiType: string },
): Promise<boolean> {
  const [user, shape] = await Promise.all([loadRevealUser(userId, workspaceId), loadEntity(ref)]);
  if (!user || !shape) {
    return false;
  }
  const channel = shape.channelId ? ((await loadChannels([shape.channelId], user.id, workspaceId)).get(shape.channelId) ?? null) : null;
  const candidate: RevealGrant = { id: '', subjectType: 'USER', userId, userGroupId: null, ...grant };
  return grantCovers(candidate, user, { ...shape, channel }, tokenType);
}

/** The pure part of entityContextOf. */
export function contextOfShape(
  shape: { conversationId: string | null; channelId: string | null; ticket: { boardId?: string | null } | null },
  workspaceId: string,
): { type: 'CONVERSATION' | 'CHANNEL' | 'BOARD' | 'WORKSPACE'; id: string } {
  if (shape.conversationId) return { type: 'CONVERSATION', id: shape.conversationId };
  if (shape.channelId) return { type: 'CHANNEL', id: shape.channelId };
  if (shape.ticket?.boardId) return { type: 'BOARD', id: shape.ticket.boardId };
  return { type: 'WORKSPACE', id: workspaceId };
}

async function activeGrantsOf(user: RevealUser): Promise<RevealGrant[]> {
  return db.piiRevealGrant.findMany({
    where: {
      workspaceId: user.workspaceId,
      revokedAt: null,
      OR: [{ userId: user.id }, ...(user.groupIds.length > 0 ? [{ userGroupId: { in: user.groupIds } }] : [])],
    },
    // expiresAt is read by grantCovers: a grant past it gives nothing even before the sweep revokes it.
    select: { id: true, subjectType: true, userId: true, userGroupId: true, scopeType: true, scopeId: true, piiType: true, expiresAt: true },
  });
}

/**
 * Decides, for each token, whether `caller` may see its value in `ref`. Everything is read at
 * this moment, so a reassignment or a removal applies to the next call. The caller of this
 * function writes the audit rows.
 */
export async function authorizeTokens(caller: Caller, ref: EntityRef, tokens: readonly string[]): Promise<TokenDecision[]> {
  const user = (await loadRevealUser(caller.id, caller.workspaceId)) ?? {
    id: caller.id,
    workspaceId: caller.workspaceId,
    status: 'INACTIVE',
    leftAt: null,
    role: 'GUEST',
    userType: 'USER',
    groupIds: [],
  };
  // The row the tokens are seen in, and every origin row the tokens name (usually the same row).
  const refs = new Map<string, EntityRef>([[originKey(ref.entityType, ref.entityId), ref]]);
  for (const token of tokens) {
    const parsed = parseDlpToken(token);
    if (parsed) {
      refs.set(originKey(parsed.originType, parsed.originId), { entityType: parsed.originType, entityId: parsed.originId, workspaceId: user.workspaceId });
    }
  }
  const keys = [...refs.keys()];
  const shapes = await Promise.all(keys.map(key => loadEntity(refs.get(key) as EntityRef)));
  const [channels, grants] = await Promise.all([
    loadChannels(shapes.flatMap(shape => (shape?.channelId ? [shape.channelId] : [])), user.id, user.workspaceId),
    activeGrantsOf(user),
  ]);
  const origins = new Map<string, RevealEntity>();
  for (const [at, shape] of shapes.entries()) {
    if (!shape) {
      continue;
    }
    const channel = shape.channelId ? (channels.get(shape.channelId) ?? null) : null;
    // A ticket linked to a board only: opened by the ticket's project rule.
    const inTicketProject = !channel && shape.ticket ? await participatesInProject(user.id, shape.ticket.projectId, user.workspaceId) : undefined;
    origins.set(keys[at] as string, { ...shape, channel, ...(inTicketProject !== undefined && { inTicketProject }) });
  }
  const facts: RevealFacts = {
    user,
    entity: origins.get(originKey(ref.entityType, ref.entityId)) ?? null,
    origins,
    grants,
  };
  return decideTokens(facts, tokens);
}

const AUTOMATIC_SENDER_TYPES = new Set(['BOT', 'APP', 'AGENT']);

/**
 * The PII types `userId` may see in a conversation as a whole: what a send made for them into it
 * may carry as real values. 'ALL', or a list that may be empty.
 *
 * A bot, app or agent user is an automatic sender, not a reader: it gets every type, but only as
 * a participant of the conversation's channel. One outside the channel gets none.
 */
export async function revealableTypesInConversation(userId: string, conversationId: string, workspaceId: string): Promise<'ALL' | string[]> {
  const user = await loadRevealUser(userId, workspaceId);
  if (!user) {
    return [];
  }
  const [conversation, ticket, grants] = await Promise.all([
    db.conversation.findFirst({ where: { conversationId, workspaceId }, select: { channelId: true, createdBy: true } }),
    ticketOfConversation(conversationId, workspaceId),
    activeGrantsOf(user),
  ]);
  if (!conversation) {
    return [];
  }
  const channel = (await loadChannels([conversation.channelId], userId, workspaceId)).get(conversation.channelId) ?? null;
  if (AUTOMATIC_SENDER_TYPES.has(user.userType)) {
    return automaticSenderMayRestore(user, channel) ? 'ALL' : [];
  }
  const entity: RevealEntity = {
    entityType: 'message',
    channel,
    ticket,
    conversationId,
    conversationCreatedBy: conversation.createdBy,
    senderId: null,
    visibleTo: null,
  };
  return revealableTypesIn(user, entity, grants);
}

// ── grants page ─────────────────────────────────────────────────────────────────────────────

/** A DLP admin: holds the `DLP` resource at ADMIN. It does not, by itself, give the right to see a value. */
export async function isDlpAdmin(userId: string): Promise<boolean> {
  const resource = await db.resource.findUnique({ where: { name: 'DLP' } });
  return resource ? repositories.resourceAccess.hasAccess(userId, resource.id, AccessType.ADMIN) : false;
}

export async function listGrants(workspaceId: string, filter: { scopeType?: string; scopeId?: string; userId?: string; includeRevoked?: boolean }) {
  const rows = await db.piiRevealGrant.findMany({
    where: {
      workspaceId,
      ...(filter.scopeType && { scopeType: filter.scopeType }),
      ...(filter.scopeId && { scopeId: filter.scopeId }),
      ...(filter.userId && { userId: filter.userId }),
      ...(!filter.includeRevoked && { revokedAt: null }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 500,
    select: GRANT_SELECT,
  });
  return rows.map(grantView);
}

export interface NewGrant {
  subjectType: 'USER' | 'GROUP';
  userId?: string;
  userGroupId?: string;
  scopeType: 'WORKSPACE' | 'PROJECT' | 'BOARD' | 'CHANNEL' | 'CONVERSATION';
  scopeId: string;
  piiType: string;
  /** Optional end date, in the future. Absent = until revoked. */
  expiresAt?: Date;
}

const isUniqueViolation = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'P2002';

/** The scope must be in the workspace. Returns the channel a CHANNEL or CONVERSATION grant depends on. */
async function scopeChannel(workspaceId: string, scopeType: NewGrant['scopeType'], scopeId: string): Promise<string | null> {
  const missing = (): never => {
    throw new DlpGrantError(400, 'SCOPE_NOT_FOUND', 'The scope does not exist in this workspace');
  };
  switch (scopeType) {
    case 'WORKSPACE':
      return scopeId === workspaceId ? null : missing();
    case 'PROJECT':
      return (await db.project.findFirst({ where: { id: scopeId, workspaceId }, select: { id: true } })) ? null : missing();
    case 'BOARD':
      return (await db.board.findFirst({ where: { id: scopeId, workspaceId }, select: { id: true } })) ? null : missing();
    case 'CHANNEL':
      return (await db.channel.findFirst({ where: { id: scopeId, workspaceId }, select: { id: true } })) ? scopeId : missing();
    case 'CONVERSATION': {
      const conversation = await db.conversation.findFirst({ where: { conversationId: scopeId, workspaceId }, select: { channelId: true } });
      return conversation ? conversation.channelId : missing();
    }
  }
}

/**
 * Creates a grant: from the grants page (source ADMIN), or for an approved access request (source
 * REQUEST). 409 GRANT_EXISTS when an identical active grant exists; the refusal names it (`grantId`).
 */
export async function createGrant(caller: Caller, input: NewGrant, source: 'ADMIN' | 'REQUEST' = 'ADMIN') {
  const { workspaceId } = caller;
  const isUser = input.subjectType === 'USER';
  if (isUser ? !input.userId || input.userGroupId : !input.userGroupId || input.userId) {
    throw new DlpGrantError(400, 'INVALID_SUBJECT', 'A USER grant names a userId and a GROUP grant a userGroupId, never both');
  }
  if (input.scopeType === 'CONVERSATION' && !isUser) {
    throw new DlpGrantError(400, 'INVALID_SUBJECT', 'A conversation grant is always for a user');
  }
  if (isUser) {
    const subject = await loadRevealUser(input.userId as string, workspaceId);
    // Step 0 of the reveal rules: a grant for someone who can never reveal would be dead weight.
    if (!subject || !mayRevealAtAll(subject)) {
      throw new DlpGrantError(400, 'SUBJECT_NOT_ELIGIBLE', 'This user cannot be given reveal access');
    }
  } else if (!(await db.userGroup.findFirst({ where: { id: input.userGroupId, workspaceId }, select: { id: true } }))) {
    throw new DlpGrantError(400, 'SUBJECT_NOT_FOUND', 'The user group does not exist in this workspace');
  }
  const channelId = await scopeChannel(workspaceId, input.scopeType, input.scopeId);
  const identity = {
    workspaceId,
    subjectType: input.subjectType,
    userId: isUser ? (input.userId as string) : null,
    userGroupId: isUser ? null : (input.userGroupId as string),
    scopeType: input.scopeType,
    scopeId: input.scopeId,
    piiType: input.piiType,
  };
  const now = new Date();
  if (input.expiresAt && !(input.expiresAt.getTime() > now.getTime())) {
    throw new DlpGrantError(400, 'INVALID_EXPIRY', 'The end date must be in the future');
  }
  // An identical grant past its end date that the sweep has not revoked yet: revoked here, so it does not block this one.
  await db.piiRevealGrant.updateMany({ where: { ...identity, revokedAt: null, expiresAt: { lte: now } }, data: revokedNow('system', 'EXPIRED', now) });
  const findExisting = () => db.piiRevealGrant.findFirst({ where: { ...identity, revokedAt: null }, select: { id: true } });
  const exists = (grantId: string) => new DlpGrantError(409, 'GRANT_EXISTS', 'An identical active grant exists', { grantId });
  const existing = await findExisting();
  if (existing) {
    throw exists(existing.id);
  }
  try {
    return grantView(
      await db.piiRevealGrant.create({
        data: { ...identity, channelId, source, createdBy: caller.id, expiresAt: input.expiresAt ?? null, activeKey: grantActiveKey(identity) },
        select: GRANT_SELECT,
      }),
    );
  } catch (error) {
    // Two identical grants created at the same moment: `activeKey` is unique, so one of them lands here.
    const other = isUniqueViolation(error) ? await findExisting() : null;
    if (other) {
      throw exists(other.id);
    }
    throw error;
  }
}

/** One grant of the workspace, active or revoked. */
export async function grantById(workspaceId: string, grantId: string) {
  const row = await db.piiRevealGrant.findFirst({ where: { id: grantId, workspaceId }, select: GRANT_SELECT });
  return row ? grantView(row) : null;
}

/** Revokes a grant by hand. The row stays, with who revoked it and why. */
export async function revokeGrant(caller: Caller, grantId: string): Promise<void> {
  const { count } = await db.piiRevealGrant.updateMany({
    where: { id: grantId, workspaceId: caller.workspaceId, revokedAt: null },
    data: revokedNow(caller.id, 'MANUAL'),
  });
  if (count === 0) {
    throw new DlpGrantError(404, 'GRANT_NOT_FOUND', 'No active grant with this id');
  }
}

// ── sharing a thread with the people mentioned in it (section 7.6) ───────────────────────────

interface ShareContext {
  conversationId: string;
  channel: RevealChannel;
  canShare: boolean;
  /** The thread's creator and its ticket, to tell who already sees the whole thread. */
  createdBy: string | null;
  ticket: RevealTicket | null;
}

/**
 * Whether `user` sees every hidden value of the thread by a default role. It asks the reveal rule
 * itself (`defaultRoleFor`) about a message of the thread that the user did not send, so the share
 * rule and the reveal rule cannot disagree. `channel` is the thread's channel as that user stands
 * in it.
 */
function holdsThreadRole(
  user: { id: string; groupIds: string[] },
  thread: { conversationId: string; createdBy: string | null; ticket: RevealTicket | null },
  channel: RevealChannel,
): boolean {
  const anyMessage: RevealEntity = {
    entityType: 'message',
    channel,
    ticket: thread.ticket,
    conversationId: thread.conversationId,
    conversationCreatedBy: thread.createdBy,
    senderId: null,
    visibleTo: null,
  };
  return defaultRoleFor(user, anyMessage) !== null;
}

/**
 * Whether `caller` may share the thread's hidden values: they pass steps 0 and 1 for the
 * conversation and see its values by a default role (holdsThreadRole), or are a DLP admin.
 */
async function shareContext(caller: Caller, conversationId: string): Promise<ShareContext | null> {
  const { workspaceId } = caller;
  const [user, conversation] = await Promise.all([
    loadRevealUser(caller.id, workspaceId),
    db.conversation.findFirst({ where: { conversationId, workspaceId }, select: { channelId: true, createdBy: true } }),
  ]);
  if (!user || !conversation) {
    return null;
  }
  const channel = (await loadChannels([conversation.channelId], user.id, workspaceId)).get(conversation.channelId);
  if (!channel) {
    return null;
  }
  const ticket = await ticketOfConversation(conversationId, workspaceId);
  const thread = { conversationId, createdBy: conversation.createdBy, ticket };
  if (!mayRevealAtAll(user) || !canOpenChannel(channel, workspaceId)) {
    return { channel, canShare: false, ...thread };
  }
  // Only someone who already sees the thread's values by a role, or a DLP admin. Having posted in
  // the thread is not enough: anyone who can open a public channel could post once and share.
  const canShare = holdsThreadRole(user, thread, channel) || (await isDlpAdmin(user.id));
  return { channel, canShare, ...thread };
}

/**
 * The people mentioned in the thread who are eligible to reveal and able to open it. `byRole`
 * marks those who already see every value of the thread by a default role (its creator, a DM
 * member, the people on its ticket): they are listed so the sharer sees who has
 * access, and a share would give them nothing.
 */
async function eligibleReceivers(context: ShareContext, workspaceId: string): Promise<Array<{ userId: string; byRole: boolean }>> {
  const mentioned = await db.conversationParticipant.findMany({
    where: { conversationId: context.conversationId, workspaceId, participationType: 'MENTIONED' },
    select: { userId: true },
  });
  const eligible: Array<{ userId: string; byRole: boolean }> = [];
  for (const userId of new Set(mentioned.map(row => row.userId))) {
    const user = await loadRevealUser(userId, workspaceId);
    if (!user || !mayRevealAtAll(user)) {
      continue;
    }
    const channel = (await loadChannels([context.channel.id], userId, workspaceId)).get(context.channel.id);
    if (channel && canOpenChannel(channel, workspaceId)) {
      eligible.push({ userId, byRole: holdsThreadRole(user, context, channel) });
    }
  }
  return eligible;
}

const activeShares = (workspaceId: string, conversationId: string, userIds?: string[]) =>
  db.piiRevealGrant.findMany({
    where: { workspaceId, scopeType: 'CONVERSATION', scopeId: conversationId, source: 'MENTION', revokedAt: null, ...(userIds && { userId: { in: userIds } }) },
    select: { id: true, userId: true, createdBy: true, createdAt: true },
  });

/** Who the thread can be shared with, and who already has a share. Nothing is shared automatically. */
export async function conversationShareState(caller: Caller, conversationId: string) {
  const context = await shareContext(caller, conversationId);
  if (!context?.canShare) {
    return { canShare: false, people: [] };
  }
  const [receivers, shares] = await Promise.all([eligibleReceivers(context, caller.workspaceId), activeShares(caller.workspaceId, conversationId)]);
  const byUser = new Map(shares.map(share => [share.userId, share]));
  return {
    canShare: true,
    people: receivers
      .filter(({ userId }) => userId !== caller.id)
      .map(({ userId, byRole }) => {
        const share = byUser.get(userId);
        return { userId, hasAccessByRole: byRole, ...(share && { grantId: share.id, sharedBy: share.createdBy, sharedAt: share.createdAt }) };
      }),
  };
}

/**
 * Shares the thread's hidden values with people mentioned in it: one conversation-scoped grant
 * each, for every PII type, with the sharer's name on it. An existing active share is returned,
 * not duplicated.
 */
export async function shareConversation(caller: Caller, conversationId: string, userIds: readonly string[]) {
  const context = await shareContext(caller, conversationId);
  if (!context?.canShare) {
    throw new DlpGrantError(403, 'CANNOT_SHARE', 'You cannot share the hidden values of this thread');
  }
  const wanted = [...new Set(userIds)];
  // Never to yourself: a share must not be a way to give yourself the values.
  if (wanted.includes(caller.id)) {
    throw new DlpGrantError(400, 'NOT_ELIGIBLE', 'You cannot share hidden values with yourself', { userIds: [caller.id] });
  }
  const receivers = new Set((await eligibleReceivers(context, caller.workspaceId)).map(receiver => receiver.userId));
  const notEligible = wanted.filter(userId => !receivers.has(userId));
  if (notEligible.length > 0) {
    throw new DlpGrantError(400, 'NOT_ELIGIBLE', 'Only people mentioned in the thread can be given access', { userIds: notEligible });
  }
  const existing = await activeShares(caller.workspaceId, conversationId, wanted);
  const have = new Set(existing.map(share => share.userId));
  const created = [];
  for (const userId of wanted.filter(id => !have.has(id))) {
    const identity = { workspaceId: caller.workspaceId, subjectType: 'USER', userId, userGroupId: null, scopeType: 'CONVERSATION', scopeId: conversationId, piiType: 'ALL' };
    try {
      created.push(
        await db.piiRevealGrant.create({
          data: { ...identity, channelId: context.channel.id, source: 'MENTION', createdBy: caller.id, activeKey: grantActiveKey(identity) },
          select: { id: true, workspaceId: true, userId: true, createdBy: true, createdAt: true },
        }),
      );
    } catch (error) {
      // The person already has exactly this access (a share made at the same moment, or the same
      // grant from the grants page): `activeKey` is unique, and there is nothing to add.
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }
  }
  return [...existing, ...created].map(share => ({ id: share.id, userId: share.userId as string, createdBy: share.createdBy, createdAt: share.createdAt }));
}

/** Undo of a share: by the sharer, or a DLP admin. */
export async function unshareConversation(caller: Caller, grantId: string): Promise<void> {
  const grant = await db.piiRevealGrant.findFirst({
    where: { id: grantId, workspaceId: caller.workspaceId, scopeType: 'CONVERSATION', source: 'MENTION', revokedAt: null },
    select: { createdBy: true },
  });
  if (!grant) {
    throw new DlpGrantError(404, 'GRANT_NOT_FOUND', 'No active share with this id');
  }
  if (grant.createdBy !== caller.id && !(await isDlpAdmin(caller.id))) {
    throw new DlpGrantError(403, 'CANNOT_UNSHARE', 'Only the person who shared, or a DLP admin, can undo a share');
  }
  await revokeGrant(caller, grantId);
}
