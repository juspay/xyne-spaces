// The reveal log (`pii_reveal_audit`): one row per reveal attempt, allowed or denied, and one row
// per customer reply that had values restored. Rows are only ever added, never changed (the
// table's ACL refuses updates): when the DLP service refuses a token the backend allowed, a second
// row, DENIED, is written beside the ALLOWED one and names it in `detail.attempt`.
// A row holds the token's id part only: the rest of a token is key material.
import { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { dlpMetrics } from './dlpMetrics';
import type { RevealDenyReason, TokenDecision } from './revealRules';
import type { EntityRef } from './types';

export interface RevealActor {
  userId: string;
  ip?: string;
  userAgent?: string;
}

/** Writes one row per decision and returns the row id of each token, in the same order. */
export async function recordRevealAttempts(ref: EntityRef, actor: RevealActor, decisions: readonly TokenDecision[]): Promise<string[]> {
  const rows = decisions.map(decision => ({
    id: crypto.randomUUID(),
    workspaceId: ref.workspaceId,
    actorUserId: actor.userId,
    entityType: ref.entityType,
    entityId: ref.entityId,
    tokenId: decision.tokenId,
    piiType: decision.piiType,
    // The two origin columns hold the token's origin row: its entity type (message, ticket, …) and its id.
    originScopeType: decision.originType,
    originScopeId: decision.originId,
    decision: decision.allowed ? 'ALLOWED' : 'DENIED',
    basis: decision.allowed ? decision.basis : null,
    grantId: decision.allowed ? (decision.grantId ?? null) : null,
    denyReason: decision.allowed ? null : decision.denyReason,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent?.slice(0, 512) ?? null,
  }));
  if (rows.length > 0) {
    await db.piiRevealAudit.createMany({ data: rows });
  }
  for (const decision of decisions) {
    dlpMetrics.revealAttempt(decision.allowed ? 'ALLOWED' : 'DENIED', decision.allowed ? decision.basis : decision.denyReason);
  }
  return rows.map(row => row.id);
}

/**
 * An attempt the backend allowed but that gave no value: the DLP service refused the token (not
 * genuine, or not in the text), or the value could not be fetched at all (`unavailable`). A
 * second row, DENIED, beside the ALLOWED row `attemptId`, so the log does not count it as seen.
 */
export async function recordRevealRejected(
  ref: EntityRef,
  actor: RevealActor,
  decision: TokenDecision,
  reason: Extract<RevealDenyReason, 'unknown_token' | 'not_present' | 'unavailable'>,
  attemptId: string | undefined,
): Promise<void> {
  await db.piiRevealAudit.create({
    data: {
      workspaceId: ref.workspaceId,
      actorUserId: actor.userId,
      entityType: ref.entityType,
      entityId: ref.entityId,
      tokenId: decision.tokenId,
      piiType: decision.piiType,
      originScopeType: decision.originType,
      originScopeId: decision.originId,
      decision: 'DENIED',
      denyReason: reason,
      ...(attemptId && { detail: { attempt: attemptId } }),
      ip: actor.ip ?? null,
      userAgent: actor.userAgent?.slice(0, 512) ?? null,
    },
  });
  dlpMetrics.revealAttempt('DENIED', reason);
}

/** The longest entity id kept on a row written from a request the limiter refused (its body is not validated). */
const RATE_LIMITED_ENTITY_ID_MAX = 128;

/**
 * Requests the rate limiter refused: one DENIED row for the user, with how many tokens the
 * request asked for. The caller writes at most one per user per limiter window.
 */
export async function recordRateLimited(ref: EntityRef, actor: RevealActor, tokenCount: number): Promise<void> {
  await db.piiRevealAudit.create({
    data: {
      workspaceId: ref.workspaceId,
      actorUserId: actor.userId,
      entityType: ref.entityType,
      entityId: ref.entityId.slice(0, RATE_LIMITED_ENTITY_ID_MAX),
      tokenId: '',
      decision: 'DENIED',
      denyReason: 'rate_limited',
      detail: { tokens: tokenCount },
      ip: actor.ip ?? null,
      userAgent: actor.userAgent?.slice(0, 512) ?? null,
    },
  });
  dlpMetrics.revealAttempt('DENIED', 'rate_limited');
}

/**
 * A fingerprints call that was told "this text is PII" for at least one value. The route answers
 * a yes/no question about typed text, so a user could use it to test guesses of a value; the row
 * makes that visible. No value and no hash is stored, only how many were asked and how many hit.
 */
export async function recordFingerprintProbe(entry: { workspaceId: string; actorUserId: string; fieldId: string }, detail: { asked: number; pii: number }): Promise<void> {
  await db.piiRevealAudit.create({
    data: {
      workspaceId: entry.workspaceId,
      actorUserId: entry.actorUserId,
      entityType: 'form_field',
      entityId: entry.fieldId,
      tokenId: '',
      decision: 'ALLOWED',
      basis: 'FINGERPRINT',
      detail: detail as unknown as Prisma.InputJsonObject,
    },
  });
}

/**
 * A send that carried restored values, or failed after a restore was asked for (DLP spec section
 * 11.5). `detail.outcome` says which. The backend does not know the token ids in an encrypted
 * workspace; the DLP service logs them with the caller.
 */
export async function recordEgressRestore(
  entry: { workspaceId: string; actorUserId: string; entityType: string; entityId: string },
  detail: { destination: string; outcome: 'sent' | 'failed'; restored: number; placeholders: number; degraded: boolean },
): Promise<void> {
  await db.piiRevealAudit.create({
    data: {
      workspaceId: entry.workspaceId,
      actorUserId: entry.actorUserId,
      entityType: entry.entityType,
      entityId: entry.entityId,
      tokenId: '',
      decision: 'ALLOWED',
      basis: 'EGRESS',
      detail: detail as unknown as Prisma.InputJsonObject,
    },
  });
}

export interface AuditFilter {
  workspaceId: string;
  from?: Date;
  to?: Date;
  actorUserId?: string;
  entityId?: string;
  decision?: 'ALLOWED' | 'DENIED';
  cursor?: string;
  limit: number;
}

export const encodeCursor = (createdAt: Date, id: string): string => Buffer.from(JSON.stringify({ t: createdAt.toISOString(), id })).toString('base64url');
export const decodeCursor = (cursor: string): { createdAt: Date; id: string } | null => {
  try {
    const { t, id } = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { t?: unknown; id?: unknown };
    const createdAt = typeof t === 'string' ? new Date(t) : null;
    return createdAt && !Number.isNaN(createdAt.getTime()) && typeof id === 'string' ? { createdAt, id } : null;
  } catch {
    return null;
  }
};

/** The reveal log, newest first, keyset-paginated on (createdAt, id). Null for a cursor that does not parse. */
export async function listRevealAudit(filter: AuditFilter) {
  const after = filter.cursor ? decodeCursor(filter.cursor) : null;
  if (filter.cursor && !after) {
    return null;
  }
  const rows = await db.piiRevealAudit.findMany({
    where: {
      workspaceId: filter.workspaceId,
      ...(filter.actorUserId && { actorUserId: filter.actorUserId }),
      ...(filter.entityId && { entityId: filter.entityId }),
      ...(filter.decision && { decision: filter.decision }),
      ...((filter.from || filter.to) && { createdAt: { ...(filter.from && { gte: filter.from }), ...(filter.to && { lte: filter.to }) } }),
      ...(after && { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: filter.limit + 1,
    select: {
      id: true,
      actorUserId: true,
      entityType: true,
      entityId: true,
      tokenId: true,
      piiType: true,
      decision: true,
      basis: true,
      grantId: true,
      denyReason: true,
      createdAt: true,
    },
  });
  const page = rows.slice(0, filter.limit);
  const last = page[page.length - 1];
  return { rows: page, ...(rows.length > filter.limit && last && { nextCursor: encodeCursor(last.createdAt, last.id) }) };
}
