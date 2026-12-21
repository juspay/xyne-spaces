// Who may see the value behind a token (DLP spec sections 7.3 and 7.5). Pure: it decides from
// facts the caller has loaded, so every rule can be tested without a database.
//
// For each token, in order; any failure is `not_authorized` to the caller, and the audit row
// records the real reason:
//   0. the user may reveal at all            (not_eligible)
//   1. the user can open the entity           (no_entity_access)
//   2. the token parses                       (malformed_token)
//   3. its origin scope is in this workspace  (scope_not_in_workspace)
//   4. a default reveal role, or a grant      (no_grant)
// Step 5 (genuine and present) is the DLP service's.
// From the file, not the @xyne/shared barrel: this module stays light to load and to test.
import { parseDlpToken } from '@xyne/transform/utils/dlpTokens';
import type { DlpDefaultRevealRole, DlpEntityType } from './types';

export type RevealBasis = DlpDefaultRevealRole | 'GRANT';
export type RevealDenyReason =
  | 'not_eligible'
  | 'no_entity_access'
  | 'malformed_token'
  | 'scope_not_in_workspace'
  | 'no_grant'
  | 'unknown_token'
  | 'not_present'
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
  channelId: string;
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
}

export interface RevealFacts {
  user: RevealUser;
  /** Null when the row does not exist in the user's workspace. */
  entity: RevealEntity | null;
  /** The origin channels named by the tokens, by id; absent = no such channel in this workspace. */
  originChannels: ReadonlyMap<string, RevealChannel>;
  /** The user's active grants, their own and their groups'. */
  grants: readonly RevealGrant[];
  /** The default roles that are on for the workspace (`dlp.defaultReveal`). */
  enabledRoles: readonly DlpDefaultRevealRole[];
}

export type TokenDecision =
  | { token: string; tokenId: string; piiType: string | null; originScopeType: string | null; originScopeId: string | null; allowed: true; basis: RevealBasis; grantId?: string }
  | { token: string; tokenId: string; piiType: string | null; originScopeType: string | null; originScopeId: string | null; allowed: false; denyReason: RevealDenyReason };

const DM_SCOPES = new Set(['DM', 'GROUP_DM']);
const NEVER_ROLES = new Set(['GUEST', 'COMMUNITY_MEMBER']);
const NEVER_USER_TYPES = new Set(['BOT', 'APP', 'AGENT']);
const CONVERSATION_ENTITIES = new Set<DlpEntityType>(['message', 'email', 'email_subject']);

/** Step 0: guests, community members, bots, apps, agents and inactive users never reveal. */
export function mayRevealAtAll(user: RevealUser): boolean {
  return user.status === 'ACTIVE' && user.leftAt === null && !NEVER_ROLES.has(user.role) && !NEVER_USER_TYPES.has(user.userType);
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
  if (!entity?.channel || !canOpenChannel(entity.channel, user.workspaceId)) {
    return false;
  }
  return entity.entityType !== 'message' || entity.visibleTo === null || entity.visibleTo === user.id;
}

/**
 * Step 4a: the first default role that applies, in the table's order. Every role but
 * DM_PARTICIPANT needs the token's origin channel to be the entity's channel, so a token pasted
 * or forwarded into another channel never gets a default role there.
 */
export function defaultRoleFor(user: RevealUser, entity: RevealEntity, origin: RevealChannel, enabled: readonly DlpDefaultRevealRole[]): DlpDefaultRevealRole | null {
  const on = (role: DlpDefaultRevealRole): boolean => enabled.includes(role);
  const sameChannel = entity.channel !== null && entity.channel.id === origin.id;
  const isDm = DM_SCOPES.has(origin.scopeType);
  const { ticket } = entity;

  if (sameChannel) {
    const isSent = entity.entityType === 'message' || entity.entityType === 'email' || entity.entityType === 'email_subject';
    if (on('SENDER') && isSent && entity.senderId === user.id) {
      return 'SENDER';
    }
    // Not for a ticket's conversation: the ticket roles cover it.
    if (on('CONVERSATION_CREATOR') && entity.entityType === 'message' && !ticket && entity.conversationCreatedBy === user.id) {
      return 'CONVERSATION_CREATOR';
    }
  }
  // Checked against the origin channel itself.
  if (on('DM_PARTICIPANT') && isDm && origin.userRole !== null) {
    return 'DM_PARTICIPANT';
  }
  if (!sameChannel) {
    return null;
  }
  // A DM's creator is stored as ADMIN; the admin role is skipped for DMs.
  if (on('CHANNEL_ADMIN') && !isDm && entity.channel?.userRole === 'ADMIN') {
    return 'CHANNEL_ADMIN';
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

/** Whether a grant's scope covers a token. `origin` is null for a WORKSPACE-scoped token. */
export function grantCovers(grant: RevealGrant, user: RevealUser, entity: RevealEntity, origin: RevealChannel | null, piiType: string): boolean {
  const forUser = grant.subjectType === 'USER' ? grant.userId === user.id : grant.userGroupId !== null && user.groupIds.includes(grant.userGroupId);
  if (!forUser || (grant.piiType !== 'ALL' && grant.piiType !== piiType)) {
    return false;
  }
  switch (grant.scopeType) {
    case 'WORKSPACE':
      return grant.scopeId === user.workspaceId;
    case 'PROJECT':
      return origin !== null && origin.projectId === grant.scopeId;
    case 'CHANNEL':
      return origin !== null && origin.id === grant.scopeId;
    case 'BOARD':
      // The entity is a ticket (or belongs to one) on that board now, and the token was first
      // written in that ticket's channel.
      return entity.ticket !== null && entity.ticket.boardId === grant.scopeId && origin !== null && origin.id === entity.ticket.channelId;
    case 'CONVERSATION':
      // Messages, emails and email subjects of that conversation only: not the ticket's title,
      // description, form values or activity.
      return (
        CONVERSATION_ENTITIES.has(entity.entityType) &&
        entity.conversationId === grant.scopeId &&
        origin !== null &&
        entity.channel !== null &&
        origin.id === entity.channel.id
      );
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
    const base = {
      token,
      tokenId: parsed?.mac ?? '',
      piiType: parsed?.type ?? null,
      originScopeType: parsed?.scopeType ?? null,
      originScopeId: parsed?.scopeId ?? null,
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
    let origin: RevealChannel | null = null;
    if (parsed.scopeType === 'CHANNEL') {
      origin = facts.originChannels.get(parsed.scopeId) ?? null;
      if (!origin || origin.workspaceId !== user.workspaceId) {
        return deny('scope_not_in_workspace');
      }
    } else if (parsed.scopeId !== user.workspaceId) {
      return deny('scope_not_in_workspace');
    }
    // A user who qualifies by a default role and by a grant: the default role is the basis.
    const role = origin ? defaultRoleFor(user, entity, origin, facts.enabledRoles) : null;
    if (role) {
      return { ...base, allowed: true, basis: role };
    }
    const grant = facts.grants.find(g => grantCovers(g, user, entity, origin, parsed.type));
    return grant ? { ...base, allowed: true, basis: 'GRANT', grantId: grant.id } : deny('no_grant');
  });
}
