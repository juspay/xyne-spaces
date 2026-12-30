// Who may see the value behind a token (DLP spec sections 7.3 and 7.5). Pure: it decides from
// facts the caller has loaded, so every rule can be tested without a database.
//
// For each token, in order; any failure is `not_authorized` to the caller, and the audit row
// records the real reason:
//   0. the user may reveal at all                       (not_eligible)
//   1. the user can open the entity the token is seen in (no_entity_access)
//   2. the token parses                                  (malformed_token)
//   3. its origin row exists in this workspace           (origin_not_found)
//   4. the user can open the origin row                  (no_origin_access)
//   5. a default reveal role, or a grant, on the origin  (no_grant)
// Step 6 (genuine and present) is the DLP service's.
//
// A token names the row it was created in (its origin), and the DLP service signs that. Steps 3
// to 5 are decided on the origin row as it is today, wherever the token is seen: a token copied
// or forwarded into another place gives its reader nothing they do not have on the origin row,
// rights follow the row when it moves to another channel, and a token whose origin row is
// deleted can no longer be revealed.
// From the file, not the @xyne/shared barrel: this module stays light to load and to test.
import { parseDlpToken } from '@xyne/transform/utils/dlpTokens';
import { DLP_DEFAULT_REVEAL_ROLES, type DlpDefaultRevealRole, type DlpEntityType } from './types';

export type RevealBasis = DlpDefaultRevealRole | 'GRANT';
export type RevealDenyReason =
  | 'not_eligible'
  | 'no_entity_access'
  | 'malformed_token'
  | 'origin_not_found'
  | 'no_origin_access'
  | 'no_grant'
  | 'unknown_token'
  | 'not_present'
  /** The backend allowed it, but the value could not be fetched: no value was given. */
  | 'unavailable'
  | 'rate_limited';

export interface RevealUser {
  id: string;
  workspaceId: string;
  status: string;
  leftAt: Date | null;
  /** Workspace role. */
  role: string;
  userType: string;
  /** Ids of the user groups the user is in. */
  groupIds: string[];
}

export interface RevealChannel {
  id: string;
  workspaceId: string;
  scopeType: string;
  visibility: string;
  projectId: string | null;
  /** The user's role in the channel (`ADMIN` | `MEMBER`), or null when not a participant. */
  userRole: string | null;
}

export interface RevealTicket {
  id: string;
  /** Empty or unknown for a ticket that is linked to a board only. */
  channelId: string;
  projectId: string;
  boardId: string | null;
  createdBy: string;
  assignedTo: string | null;
  userGroupId: string | null;
}

export interface RevealEntity {
  entityType: DlpEntityType;
  /** The entity's channel; null when it has none or the row is gone. */
  channel: RevealChannel | null;
  /** The ticket the entity is or belongs to, if any. */
  ticket: RevealTicket | null;
  /**
   * For a ticket with no channel (linked to a board only): whether the user participates in a
   * channel of the ticket's project, which is the existing rule for opening such a ticket.
   */
  inTicketProject?: boolean;
  /** Messages, emails and email subjects. */
  conversationId: string | null;
  /** Messages in a plain channel thread: the thread's creator. Not used for a ticket's conversation. */
  conversationCreatedBy: string | null;
  /** A message's sender, or the user who sent an outbound email. */
  senderId: string | null;
  /** A message shown to one user only; null = everyone who can open the conversation. */
  visibleTo: string | null;
}

export interface RevealGrant {
  id: string;
  subjectType: string;
  userId: string | null;
  userGroupId: string | null;
  scopeType: string;
  scopeId: string;
  piiType: string;
  /** When the grant stops counting; null = until it is revoked. */
  expiresAt?: Date | null;
}

export interface RevealFacts {
  user: RevealUser;
  /** The row the tokens are seen in. Null when it does not exist in the user's workspace. */
  entity: RevealEntity | null;
  /** The origin rows named by the tokens, by originKey(); absent = no such row in this workspace. */
  origins: ReadonlyMap<string, RevealEntity>;
  /** The user's active grants, their own and their groups'. */
  grants: readonly RevealGrant[];
}

interface DecisionBase {
  token: string;
  tokenId: string;
  piiType: string | null;
  /** The token's origin row, as written in the token. */
  originType: string | null;
  originId: string | null;
}
export type TokenDecision =
  | (DecisionBase & { allowed: true; basis: RevealBasis; grantId?: string })
  | (DecisionBase & { allowed: false; denyReason: RevealDenyReason });

export const originKey = (type: string, id: string): string => `${type}:${id}`;

const DM_SCOPES = new Set(['DM', 'GROUP_DM']);
/** Workspace roles that never reveal. Read by step 0, by the revocation on a role change and by the sweeper. */
export const NEVER_REVEAL_ROLES: readonly string[] = ['GUEST', 'COMMUNITY_MEMBER'];
const NEVER_ROLES = new Set(NEVER_REVEAL_ROLES);
const NEVER_USER_TYPES = new Set(['BOT', 'APP', 'AGENT']);
const CONVERSATION_ENTITIES = new Set<DlpEntityType>(['message', 'email', 'email_subject']);

/**
 * The role and status part of step 0, on a partial update of a user row: whether the update
 * takes away the right to reveal, so the user's grants must be revoked.
 */
export function updateEndsReveal(update: { leftAt?: unknown; status?: unknown; role?: unknown }): boolean {
  return (update.leftAt !== undefined && update.leftAt !== null) || update.status === 'INACTIVE' || (typeof update.role === 'string' && NEVER_ROLES.has(update.role));
}

/** Step 0: guests, community members, bots, apps, agents and inactive users never reveal. */
export function mayRevealAtAll(user: RevealUser): boolean {
  return user.status === 'ACTIVE' && user.leftAt === null && !NEVER_ROLES.has(user.role) && !NEVER_USER_TYPES.has(user.userType);
}

/**
 * Whether a bot, app or agent user may have real values put into what it sends to the customer of
 * a conversation in `channel`: it is active and a participant of that channel.
 */
export function automaticSenderMayRestore(user: RevealUser, channel: RevealChannel | null): boolean {
  return user.status === 'ACTIVE' && user.leftAt === null && channel !== null && channel.workspaceId === user.workspaceId && channel.userRole !== null;
}

/** The existing channel rule: the channel is public (and not a DM) or the user participates in it. */
export function canOpenChannel(channel: RevealChannel, workspaceId: string): boolean {
  if (channel.workspaceId !== workspaceId) {
    return false;
  }
  return channel.userRole !== null || (channel.visibility === 'PUBLIC' && !DM_SCOPES.has(channel.scopeType));
}

/** Step 1: the user can open the entity today. */
export function canOpenEntity(user: RevealUser, entity: RevealEntity | null): boolean {
  if (!entity) {
    return false;
  }
  if (entity.channel) {
    if (!canOpenChannel(entity.channel, user.workspaceId)) {
      return false;
    }
  } else if (!entity.ticket || entity.inTicketProject !== true) {
    // No channel: only a board-only ticket's data, by the ticket's project rule.
    return false;
  }
  return entity.entityType !== 'message' || entity.visibleTo === null || entity.visibleTo === user.id;
}

/**
 * Step 5a: the first default role (DLP_DEFAULT_REVEAL_ROLES) the user has on the token's origin
 * row, in the table's order.
 */
export function defaultRoleFor(user: Pick<RevealUser, 'id' | 'groupIds'>, origin: RevealEntity): DlpDefaultRevealRole | null {
  const on = (role: DlpDefaultRevealRole): boolean => DLP_DEFAULT_REVEAL_ROLES.includes(role);
  const { channel, ticket } = origin;
  // A board-only ticket has no channel: the channel roles do not apply, the ticket roles do.
  const isDm = channel !== null && DM_SCOPES.has(channel.scopeType);
  if (on('SENDER') && CONVERSATION_ENTITIES.has(origin.entityType) && origin.senderId === user.id) {
    return 'SENDER';
  }
  // Not for a ticket's conversation: the ticket roles cover it.
  if (on('CONVERSATION_CREATOR') && origin.entityType === 'message' && !ticket && origin.conversationCreatedBy === user.id) {
    return 'CONVERSATION_CREATOR';
  }
  if (on('DM_PARTICIPANT') && isDm && channel?.userRole != null) {
    return 'DM_PARTICIPANT';
  }
  if (ticket) {
    if (on('TICKET_CREATOR') && ticket.createdBy === user.id) {
      return 'TICKET_CREATOR';
    }
    if (on('ASSIGNEE') && ticket.assignedTo === user.id) {
      return 'ASSIGNEE';
    }
    if (on('ASSIGNED_GROUP') && ticket.userGroupId !== null && user.groupIds.includes(ticket.userGroupId)) {
      return 'ASSIGNED_GROUP';
    }
  }
  return null;
}

/**
 * Step 5b: whether a grant's scope covers a token of `piiType` whose origin row is `origin`. A
 * grant past its `expiresAt` covers nothing, whether or not the sweeper has revoked it yet.
 */
export function grantCovers(grant: RevealGrant, user: RevealUser, origin: RevealEntity, piiType: string, now: Date = new Date()): boolean {
  if (grant.expiresAt && grant.expiresAt.getTime() <= now.getTime()) {
    return false;
  }
  const forUser = grant.subjectType === 'USER' ? grant.userId === user.id : grant.userGroupId !== null && user.groupIds.includes(grant.userGroupId);
  if (!forUser || (grant.piiType !== 'ALL' && grant.piiType !== piiType)) {
    return false;
  }
  switch (grant.scopeType) {
    case 'WORKSPACE':
      return grant.scopeId === user.workspaceId;
    case 'PROJECT':
      return (origin.channel?.projectId ?? origin.ticket?.projectId ?? null) === grant.scopeId;
    case 'CHANNEL':
      return origin.channel !== null && origin.channel.id === grant.scopeId;
    case 'BOARD':
      // The origin row is a ticket (or belongs to one) that is on that board now.
      return origin.ticket !== null && origin.ticket.boardId === grant.scopeId;
    case 'CONVERSATION':
      // Messages, emails and email subjects of that conversation only: not the ticket's title,
      // description, form values or activity.
      return CONVERSATION_ENTITIES.has(origin.entityType) && origin.conversationId === grant.scopeId;
    default:
      return false;
  }
}

export function decideTokens(facts: RevealFacts, tokens: readonly string[]): TokenDecision[] {
  const { user, entity } = facts;
  const eligible = mayRevealAtAll(user);
  const canOpen = eligible && canOpenEntity(user, entity);

  return tokens.map((token): TokenDecision => {
    const parsed = parseDlpToken(token);
    const base: DecisionBase = {
      token,
      tokenId: parsed?.mac ?? '',
      piiType: parsed?.type ?? null,
      originType: parsed?.originType ?? null,
      originId: parsed?.originId ?? null,
    };
    const deny = (denyReason: RevealDenyReason): TokenDecision => ({ ...base, allowed: false, denyReason });
    if (!eligible) {
      return deny('not_eligible');
    }
    if (!canOpen || !entity) {
      return deny('no_entity_access');
    }
    if (!parsed) {
      return deny('malformed_token');
    }
    const origin = facts.origins.get(originKey(parsed.originType, parsed.originId));
    if (!origin) {
      return deny('origin_not_found');
    }
    if (!canOpenEntity(user, origin)) {
      return deny('no_origin_access');
    }
    // A user who qualifies by a default role and by a grant: the default role is the basis.
    const role = defaultRoleFor(user, origin);
    if (role) {
      return { ...base, allowed: true, basis: role };
    }
    const grant = facts.grants.find(g => grantCovers(g, user, origin, parsed.type));
    return grant ? { ...base, allowed: true, basis: 'GRANT', grantId: grant.id } : deny('no_grant');
  });
}

/**
 * The PII types a user may see in a conversation as a whole: what a reply they send into it may
 * carry as real values. Decided on the conversation (its channel, its ticket, grants that cover
 * it), not on single messages, so the SENDER role of one message does not count here.
 */
export function revealableTypesIn(
  user: RevealUser,
  conversation: RevealEntity | null,
  grants: readonly RevealGrant[],
): 'ALL' | string[] {
  if (!conversation || !mayRevealAtAll(user) || !canOpenEntity(user, conversation)) {
    return [];
  }
  if (defaultRoleFor(user, { ...conversation, senderId: null })) {
    return 'ALL';
  }
  const types = grants.filter(g => grantCovers(g, user, conversation, g.piiType)).map(g => g.piiType);
  return types.includes('ALL') ? 'ALL' : [...new Set(types)];
}
