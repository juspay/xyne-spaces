// DLP access requests (DLP spec section 7.8): a user who can open a row but cannot see a hidden
// value in it asks for access; a DLP admin approves or denies. Approving creates an ordinary grant
// through createGrant, so the reveal check, revocation on removal and the grants list need nothing new.
//
// No request, notification or log line here holds a value or a full token string: only the token's
// id (its signature part), as the reveal log does.
import { NotificationType } from '@xyne/shared';
import { parseDlpToken } from '@xyne/transform/utils/dlpTokens';
import { db } from '@/database/client';
import { notificationService } from '@/services/notificationService';
import { filterGlobalUsers } from '@/services/notificationFilterService';
import { logger } from '@/utils/logger';
import { authorizeTokens, createGrant, DlpGrantError, entityContextOf, grantById, type Caller, type GrantScopeType } from './grantService';
import { decodeCursor, encodeCursor } from './revealAuditService';
import type { TokenDecision } from './revealRules';
import type { DlpEntityType, EntityRef } from './types';

const TAG = '[DLP-ACCESS-REQUEST]';
/** New requests one user may make in an hour. */
export const ACCESS_REQUESTS_PER_HOUR = 10;

export type AccessRequestStatus = 'PENDING' | 'APPROVED' | 'DENIED' | 'CANCELLED';
export type AccessRequestContextType = 'CONVERSATION' | 'CHANNEL' | 'BOARD' | 'WORKSPACE';

const REQUEST_SELECT = {
  id: true,
  requesterId: true,
  entityType: true,
  entityId: true,
  tokenId: true,
  piiType: true,
  contextType: true,
  contextId: true,
  reason: true,
  status: true,
  decidedBy: true,
  decidedAt: true,
  decisionNote: true,
  grantId: true,
  createdAt: true,
} as const;

type RequestRow = { [K in keyof typeof REQUEST_SELECT]: K extends 'decidedAt' ? Date | null : K extends 'createdAt' ? Date : K extends 'decidedBy' | 'decisionNote' | 'grantId' ? string | null : string };
/** The columns are text (the repo has no DB enums); the writers below only ever store these values. */
const requestView = (row: RequestRow) => ({
  ...row,
  contextType: row.contextType as AccessRequestContextType,
  status: row.status as AccessRequestStatus,
});

/**
 * Whether a reveal decision may be turned into a request: only a refusal for want of a role or a
 * grant. Every other outcome (already allowed, cannot open the row, may never reveal, the token
 * is not genuine) is answered `not_possible` with no detail, as a reveal refusal never says why.
 */
export const isRequestable = (decision: TokenDecision | undefined): boolean =>
  !!decision && !decision.allowed && decision.denyReason === 'no_grant';

export interface AccessRequestAnswer {
  outcome: 'created' | 'pending' | 'not_possible';
  request?: { id: string; status: string; createdAt: Date };
}

/** Asks for access to the value behind `token`, seen in the row `ref`. */
export async function requestAccess(caller: Caller, ref: EntityRef, token: string, reason: string): Promise<AccessRequestAnswer> {
  const parsed = parseDlpToken(token);
  if (!parsed) {
    return { outcome: 'not_possible' };
  }
  const [decision] = await authorizeTokens(caller, ref, [token]);
  if (!isRequestable(decision)) {
    return { outcome: 'not_possible' };
  }
  // The place asked for is where the token's own row belongs: that row decides who may see the value.
  const context = await entityContextOf({ entityType: parsed.originType, entityId: parsed.originId, workspaceId: caller.workspaceId });
  if (!context) {
    return { outcome: 'not_possible' };
  }
  const { workspaceId } = caller;
  const slot = { workspaceId, requesterId: caller.id, contextType: context.type, contextId: context.id, piiType: parsed.type };
  const pending = await db.piiAccessRequest.findFirst({ where: { ...slot, status: 'PENDING' }, select: { id: true, status: true, createdAt: true } });
  if (pending) {
    return { outcome: 'pending', request: pending };
  }
  const lastHour = await db.piiAccessRequest.count({ where: { workspaceId, requesterId: caller.id, createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) } } });
  if (lastHour >= ACCESS_REQUESTS_PER_HOUR) {
    throw new DlpGrantError(429, 'RATE_LIMITED', 'Too many access requests. Try again later.');
  }
  const created = await db.piiAccessRequest.create({
    data: { ...slot, entityType: parsed.originType, entityId: parsed.originId, tokenId: parsed.mac, reason },
    select: { id: true, status: true, createdAt: true },
  });
  logger.info(`${TAG} created`, { workspaceId, requestId: created.id, requesterId: caller.id, piiType: parsed.type, contextType: context.type });
  void notifyAdmins(workspaceId, caller.id, parsed.type, context.type);
  return { outcome: 'created', request: created };
}

export interface AccessRequestFilter {
  workspaceId: string;
  status?: AccessRequestStatus;
  requesterId?: string;
  cursor?: string;
  limit: number;
}

/** Requests, newest first, keyset-paginated on (createdAt, id). Null for a cursor that does not parse. */
export async function listAccessRequests(filter: AccessRequestFilter) {
  const after = filter.cursor ? decodeCursor(filter.cursor) : null;
  if (filter.cursor && !after) {
    return null;
  }
  const { workspaceId } = filter;
  const [rows, pendingCount] = await Promise.all([
    db.piiAccessRequest.findMany({
      where: {
        workspaceId,
        ...(filter.status && { status: filter.status }),
        ...(filter.requesterId && { requesterId: filter.requesterId }),
        ...(after && { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.limit + 1,
      select: REQUEST_SELECT,
    }),
    db.piiAccessRequest.count({ where: { workspaceId, status: 'PENDING' } }),
  ]);
  const page = rows.slice(0, filter.limit);
  const last = page[page.length - 1];
  return {
    requests: page.map(requestView),
    pendingCount,
    ...(rows.length > filter.limit && last && { nextCursor: encodeCursor(last.createdAt, last.id) }),
  };
}

const alreadyDecided = (): DlpGrantError => new DlpGrantError(409, 'ALREADY_DECIDED', 'This request has already been decided or cancelled');

async function loadRequest(workspaceId: string, id: string): Promise<RequestRow> {
  const row = await db.piiAccessRequest.findFirst({ where: { id, workspaceId }, select: REQUEST_SELECT });
  if (!row) {
    throw new DlpGrantError(404, 'REQUEST_NOT_FOUND', 'No access request with this id');
  }
  return row;
}

/**
 * Approves a pending request: a grant for the requester with the scope and PII type the admin
 * chose (source REQUEST), or the identical active grant when one exists. createGrant runs its own
 * checks now, so a requester who has since left or been deactivated is refused and the request
 * stays pending.
 */
export async function approveAccessRequest(admin: Caller, id: string, choice: { scopeType: GrantScopeType; scopeId: string; piiType: string }) {
  const { workspaceId } = admin;
  const request = await loadRequest(workspaceId, id);
  if (request.status !== 'PENDING') {
    throw alreadyDecided();
  }
  if (request.requesterId === admin.id) {
    throw new DlpGrantError(403, 'OWN_REQUEST', 'You cannot approve your own request');
  }
  let grantId: string;
  let createdHere = false;
  try {
    const grant = await createGrant(admin, { subjectType: 'USER', userId: request.requesterId, ...choice } as Parameters<typeof createGrant>[1], 'REQUEST');
    grantId = grant.id;
    createdHere = true;
  } catch (error) {
    // The requester already has exactly this access: the request is approved against that grant.
    if (error instanceof DlpGrantError && error.code === 'GRANT_EXISTS' && typeof error.extra['grantId'] === 'string') {
      grantId = error.extra['grantId'];
    } else {
      throw error;
    }
  }
  // Only a request that is still pending is decided: of two admins, one wins.
  const { count } = await db.piiAccessRequest.updateMany({
    where: { id, workspaceId, status: 'PENDING' },
    data: { status: 'APPROVED', decidedBy: admin.id, decidedAt: new Date(), grantId },
  });
  if (count === 0) {
    if (createdHere) {
      // The other decision stands; the grant made a moment ago for this one is taken back.
      await db.piiRevealGrant.updateMany({ where: { id: grantId, workspaceId, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: 'system', revokeReason: 'REQUEST_ALREADY_DECIDED' } });
    }
    throw alreadyDecided();
  }
  const grant = await grantById(workspaceId, grantId);
  if (!grant) {
    throw new DlpGrantError(500, 'GRANT_NOT_FOUND', 'The grant for this request could not be read');
  }
  logger.info(`${TAG} approved`, { workspaceId, requestId: id, decidedBy: admin.id, grantId, scopeType: choice.scopeType });
  void notifyRequester(workspaceId, request.requesterId, 'APPROVED', request.piiType);
  return { request: requestView(await loadRequest(workspaceId, id)), grant };
}

export async function denyAccessRequest(admin: Caller, id: string, note: string | undefined) {
  const { workspaceId } = admin;
  const request = await loadRequest(workspaceId, id);
  const { count } = await db.piiAccessRequest.updateMany({
    where: { id, workspaceId, status: 'PENDING' },
    data: { status: 'DENIED', decidedBy: admin.id, decidedAt: new Date(), decisionNote: note?.trim() || null },
  });
  if (count === 0) {
    throw alreadyDecided();
  }
  logger.info(`${TAG} denied`, { workspaceId, requestId: id, decidedBy: admin.id });
  void notifyRequester(workspaceId, request.requesterId, 'DENIED', request.piiType);
  return { request: requestView(await loadRequest(workspaceId, id)) };
}

/** The requester takes back a request that is still pending. */
export async function cancelAccessRequest(caller: Caller, id: string): Promise<void> {
  const { workspaceId } = caller;
  const request = await db.piiAccessRequest.findFirst({ where: { id, workspaceId, requesterId: caller.id }, select: { id: true } });
  if (!request) {
    throw new DlpGrantError(404, 'REQUEST_NOT_FOUND', 'No access request of yours with this id');
  }
  const { count } = await db.piiAccessRequest.updateMany({
    where: { id, workspaceId, requesterId: caller.id, status: 'PENDING' },
    data: { status: 'CANCELLED', decidedBy: caller.id, decidedAt: new Date() },
  });
  if (count === 0) {
    throw alreadyDecided();
  }
}

// ── notifications: who asked, which kind of value and where, never a value ───────────────────

const TYPE_WORDS: Record<string, string> = { PAN: 'PAN', AADHAAR: 'Aadhaar', PHONE: 'phone number', EMAIL: 'email address', UPI: 'UPI ID' };
const PLACE_WORDS: Record<AccessRequestContextType, string> = { CONVERSATION: 'in a thread', CHANNEL: 'in a channel', BOARD: 'on a board', WORKSPACE: 'in the workspace' };
const typeWord = (piiType: string): string => TYPE_WORDS[piiType] ?? 'hidden';

/** Every user who holds ADMIN on the DLP resource in this workspace, directly or through a group. */
async function dlpAdminIds(workspaceId: string): Promise<string[]> {
  const resource = await db.resource.findUnique({ where: { name: 'DLP' }, select: { id: true } });
  if (!resource) {
    return [];
  }
  const access = await db.resourceAccess.findMany({ where: { workspaceId, resourceId: resource.id, accessType: 'ADMIN' }, select: { userId: true, groupId: true } });
  const groupIds = access.flatMap(row => (row.groupId ? [row.groupId] : []));
  const members = groupIds.length > 0 ? await db.userGroupMapping.findMany({ where: { workspaceId, userGroupId: { in: groupIds } }, select: { userId: true } }) : [];
  return [...new Set([...access.flatMap(row => (row.userId ? [row.userId] : [])), ...members.map(member => member.userId)])];
}

async function send(userId: string, workspaceId: string, type: NotificationType, title: string, message: string, actionUrl?: string): Promise<void> {
  const { desktopUsers, mobileUsers } = await filterGlobalUsers([userId], type, 'mention');
  const sendDesktop = desktopUsers.includes(userId);
  const sendMobile = mobileUsers.includes(userId);
  if (!sendDesktop && !sendMobile) {
    return;
  }
  await notificationService.createNotification(
    userId,
    { title, message, type, workspaceId, relatedEntityType: 'DLP_ACCESS_REQUEST', ...(actionUrl && { actionUrl }) },
    { sendDesktop, sendMobile },
  );
}

/** A notification never blocks or fails the request itself. */
async function notifyAdmins(workspaceId: string, requesterId: string, piiType: string, contextType: AccessRequestContextType): Promise<void> {
  try {
    const [admins, requester] = await Promise.all([dlpAdminIds(workspaceId), db.user.findFirst({ where: { id: requesterId, workspaceId }, select: { name: true } })]);
    const who = requester?.name ?? 'A member';
    const message = `${who} asked to see a hidden ${typeWord(piiType)} ${PLACE_WORDS[contextType]}`;
    await Promise.all(
      admins.filter(adminId => adminId !== requesterId).map(adminId =>
        send(adminId, workspaceId, NotificationType.DLP_ACCESS_REQUESTED, 'Access request', message, '/organisations/data-protection?tab=requests'),
      ),
    );
  } catch (error) {
    logger.warn(`${TAG} admin notification failed`, { workspaceId, error: error instanceof Error ? error.message : String(error) });
  }
}

async function notifyRequester(workspaceId: string, requesterId: string, decision: 'APPROVED' | 'DENIED', piiType: string): Promise<void> {
  try {
    const approved = decision === 'APPROVED';
    await send(
      requesterId,
      workspaceId,
      NotificationType.DLP_ACCESS_DECIDED,
      approved ? 'Access request approved' : 'Access request denied',
      approved ? `Your request to see a hidden ${typeWord(piiType)} was approved` : `Your request to see a hidden ${typeWord(piiType)} was denied`,
    );
  } catch (error) {
    logger.warn(`${TAG} requester notification failed`, { workspaceId, error: error instanceof Error ? error.message : String(error) });
  }
}

export type { DlpEntityType };
