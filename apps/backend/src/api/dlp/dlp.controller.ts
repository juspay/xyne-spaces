// DLP API: show a hidden PII value to a user who may see it, manage who may, and read the log.
// See packages/spec/src/contract/api/dlp/index.ts for the routes.
//
// A reveal never says why it was refused: every refusal is `not_authorized`, and the reveal log
// holds the real reason. Nothing here logs a token or a value.
import { config } from '@/config/env';
import type { Request } from 'express';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { onRateLimitBlocked } from '@/middleware/rateLimiters';
import { approveAccessRequest, cancelAccessRequest, denyAccessRequest, listAccessRequests, requestAccess } from '@/services/dlp/accessRequestService';
import { dlpStatusCounts, dlpSweepLagSeconds } from '@/bypassAcl/dlpServices';
import { DlpSettingsError, dlpConfigured, dlpModeOf, dlpSettingsOf, writeDlpSettings } from '@/services/dlp/dlpConfig';
import { DlpServiceError } from '@/services/dlp/dlpErrors';
import {
  authorizeTokens,
  conversationShareState,
  createGrant,
  DlpGrantError,
  listGrants,
  revokeGrant,
  shareConversation,
  unshareConversation,
} from '@/services/dlp/grantService';
import { revealTokens } from '@/services/dlp/orchestrator';
import { listRevealAudit, recordRateLimited, recordRevealAttempts, recordRevealRejected } from '@/services/dlp/revealAuditService';
import { DLP_ENTITY_TYPES, type DlpEntityType, type EntityRef } from '@/services/dlp/types';
import { logger } from '@/utils/logger';

/** Grants, the reveal log and the scan status are for DLP admins. Owners hold it by default. */
const dlpAdmin = { dlpAdmin: resourceAccess('DLP', AccessType.ADMIN) };

const callerOf = (user: { id: string; workspaceId?: string | null } | undefined): { id: string; workspaceId: string } => {
  if (!user?.id || !user.workspaceId) {
    throw new ContractError(401, { error: 'Unauthorized' });
  }
  return { id: user.id, workspaceId: user.workspaceId };
};

/** Turns a grant service refusal into its HTTP answer; anything else is rethrown. */
const refuse = (error: unknown): never => {
  if (error instanceof DlpSettingsError) {
    throw new ContractError(error.status, { error: error.message, code: error.code });
  }
  if (error instanceof DlpGrantError) {
    throw new ContractError(error.status, { error: error.message, code: error.code, ...error.extra });
  }
  throw error;
};

/** The reveal limiter's window (RATE_LIMITS.dlpReveal). */
const RATE_LIMITED_ROW_EVERY_MS = 60_000;
const REDIS_TIMEOUT_MS = 200;
const lastRateLimitedRow = new Map<string, number>();

/** This pod's own answer to "was a row written for this user in the window", used when Redis cannot be asked. */
function firstInWindowHere(userId: string): boolean {
  const now = Date.now();
  const last = lastRateLimitedRow.get(userId);
  if (last !== undefined && now - last < RATE_LIMITED_ROW_EVERY_MS) {
    return false;
  }
  if (lastRateLimitedRow.size > 5000) {
    lastRateLimitedRow.clear();
  }
  lastRateLimitedRow.set(userId, now);
  return true;
}

/**
 * Whether this is the first refused reveal of the user in the window, across all pods: a Redis
 * key set only if absent, which expires with the window. When Redis cannot be asked (not ready,
 * slow, failing, or in tests) each pod answers for itself, as the limiter does.
 */
async function firstRateLimitedInWindow(userId: string): Promise<boolean> {
  if (config.env === 'test') {
    return firstInWindowHere(userId);
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    // Imported here, not at the top: importing it opens a connection.
    const { redisService } = await import('@/services/redisService');
    const client = redisService.getClient();
    if (client.status !== 'ready') {
      return firstInWindowHere(userId);
    }
    const pending = client.set(`dlp:rate-limited-row:${userId}`, '1', 'PX', RATE_LIMITED_ROW_EVERY_MS, 'NX');
    pending.catch(() => undefined);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), REDIS_TIMEOUT_MS);
    });
    return (await Promise.race([pending, timeout])) === 'OK';
  } catch {
    return firstInWindowHere(userId);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A limited reveal request: one DENIED / rate_limited audit row per user per limiter window,
 * across all pods, however many requests are refused in it. The body was not validated, so only
 * its entity type is trusted after a check, the id is cut to a fixed length, and tokens are counted.
 */
onRateLimitBlocked('dlpReveal', async (req: Request) => {
  const body = (req.body ?? {}) as { entityType?: unknown; entityId?: unknown; tokens?: unknown };
  const user = req.user;
  if (!user?.id || !user.workspaceId || typeof body.entityId !== 'string' || !DLP_ENTITY_TYPES.includes(body.entityType as DlpEntityType)) {
    return;
  }
  if (!(await firstRateLimitedInWindow(user.id))) {
    return;
  }
  await recordRateLimited(
    { entityType: body.entityType as DlpEntityType, entityId: body.entityId, workspaceId: user.workspaceId },
    { userId: user.id, ip: req.ip, userAgent: req.get('user-agent') },
    Array.isArray(body.tokens) ? Math.min(body.tokens.length, 1000) : 0,
  );
});

export const dlpRevealTokens = controller(api.dlp.revealTokens, { workspaceScoped: true, rateLimit: 'dlpReveal' }, async input => {
  const caller = callerOf(input.user);
  if (!dlpConfigured()) {
    throw new ContractError(503, { error: 'DLP is not available', code: 'DLP_UNAVAILABLE' });
  }
  const ref: EntityRef = { entityType: input.body.entityType, entityId: input.body.entityId, workspaceId: caller.workspaceId };
  const tokens = [...new Set(input.body.tokens)];
  const authToken = 'authToken' in input.transitCaller ? input.transitCaller.authToken : undefined;
  if (!authToken) {
    // A value is sealed to the caller's session key, so the caller must be a logged-in session.
    throw new ContractError(403, { error: 'Reveal needs a signed-in session', code: 'SESSION_REQUIRED' });
  }

  // Decide, then record every attempt before any value is fetched.
  const decisions = await authorizeTokens(caller, ref, tokens);
  const actor = { userId: caller.id, ip: input.ip, userAgent: input.userAgent };
  const auditIds = await recordRevealAttempts(ref, actor, decisions);
  const allowed = decisions.filter(decision => decision.allowed).map(decision => decision.token);

  const values = new Map<string, Awaited<ReturnType<typeof revealTokens>>[number]>();
  if (allowed.length > 0) {
    try {
      // The caller's own session token: the encryption service seals each value to that login's key.
      for (const result of await revealTokens(ref, allowed, authToken)) {
        values.set(result.token, result);
      }
    } catch (error) {
      if (error instanceof DlpServiceError) {
        logger.error('[DLP] reveal failed', { entityType: ref.entityType, entityId: ref.entityId, code: error.code });
        // No value was given: each allowed attempt gets a second row saying so.
        for (const [index, decision] of decisions.entries()) {
          if (decision.allowed) {
            await recordRevealRejected(ref, actor, decision, 'unavailable', auditIds[index]).catch(() => undefined);
          }
        }
        throw new ContractError(503, { error: 'DLP is not available', code: 'DLP_UNAVAILABLE' });
      }
      throw error;
    }
  }

  const results = [];
  for (const [index, decision] of decisions.entries()) {
    const value = values.get(decision.token);
    if (decision.allowed && value && 'value' in value) {
      results.push({ token: decision.token, piiType: value.piiType, value: value.value });
      continue;
    }
    if (decision.allowed) {
      // The DLP service refused it: not genuine, or not in this entity's text.
      await recordRevealRejected(ref, actor, decision, value && 'error' in value ? value.error : 'not_present', auditIds[index]);
    }
    results.push({ token: decision.token, error: 'not_authorized' as const });
  }
  return { results };
});

export const dlpListGrants = controller(api.dlp.listGrants, { workspaceScoped: true, checks: dlpAdmin }, async input => {
  const caller = callerOf(input.user);
  const { scopeType, scopeId, userId, includeRevoked } = input.query;
  return { grants: await listGrants(caller.workspaceId, { scopeType, scopeId, userId, includeRevoked: includeRevoked === 'true' }) };
});

export const dlpCreateGrant = controller(api.dlp.createGrant, { workspaceScoped: true, checks: dlpAdmin }, async (input, reply) => {
  const caller = callerOf(input.user);
  const { expiresAt, ...body } = input.body;
  const grant = await createGrant(caller, { ...body, ...(expiresAt && { expiresAt: new Date(expiresAt) }) }).catch(refuse);
  reply.status(201);
  return { grant };
});

export const dlpRevokeGrant = controller(api.dlp.revokeGrant, { workspaceScoped: true, checks: dlpAdmin }, async input => {
  await revokeGrant(callerOf(input.user), input.params.id).catch(refuse);
  return { revoked: true as const };
});

export const dlpListConversationShare = controller(api.dlp.listConversationShare, { workspaceScoped: true }, async input =>
  conversationShareState(callerOf(input.user), input.query.conversationId),
);

export const dlpShareConversation = controller(api.dlp.shareConversation, { workspaceScoped: true }, async input => {
  const grants = await shareConversation(callerOf(input.user), input.body.conversationId, input.body.userIds).catch(refuse);
  return { grants };
});

export const dlpUnshareConversation = controller(api.dlp.unshareConversation, { workspaceScoped: true }, async input => {
  await unshareConversation(callerOf(input.user), input.params.id).catch(refuse);
  return { revoked: true as const };
});

export const dlpListAudit = controller(api.dlp.listAudit, { workspaceScoped: true, checks: dlpAdmin }, async input => {
  const caller = callerOf(input.user);
  const { from, to, actorUserId, entityId, decision, cursor } = input.query;
  const date = (value: string | undefined, name: string): Date | undefined => {
    if (value === undefined) {
      return undefined;
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new ContractError(400, { error: `${name} is not a date`, code: 'INVALID_QUERY' });
    }
    return parsed;
  };
  const limit = input.query.limit === undefined ? 50 : Number(input.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new ContractError(400, { error: 'limit must be between 1 and 200', code: 'INVALID_QUERY' });
  }
  const page = await listRevealAudit({ workspaceId: caller.workspaceId, from: date(from, 'from'), to: date(to, 'to'), actorUserId, entityId, decision, cursor, limit });
  if (!page) {
    throw new ContractError(400, { error: 'cursor is not valid', code: 'INVALID_QUERY' });
  }
  return page;
});

export const dlpGetSettings = controller(api.dlp.getSettings, { workspaceScoped: true, checks: dlpAdmin }, async input =>
  dlpSettingsOf(callerOf(input.user).workspaceId),
);

/** The one writer of the settings row. The audit log records the change (zero/audit/config.ts). */
export const dlpUpdateSettings = controller(api.dlp.updateSettings, { workspaceScoped: true, checks: dlpAdmin }, async input =>
  writeDlpSettings(callerOf(input.user), input.body).catch(refuse),
);

export const dlpStatus = controller(api.dlp.status, { workspaceScoped: true, checks: dlpAdmin }, async input => {
  const caller = callerOf(input.user);
  const [mode, state, sweepLagSeconds] = await Promise.all([
    dlpModeOf(caller.workspaceId),
    dlpStatusCounts(caller.workspaceId),
    dlpSweepLagSeconds(caller.workspaceId),
  ]);
  return { mode, ...state, sweepLagSeconds };
});

// ── access requests (section 7.8) ────────────────────────────────────────────────────────────

export const dlpRequestAccess = controller(api.dlp.requestAccess, { workspaceScoped: true, rateLimit: 'dlpAccessRequest' }, async input => {
  const caller = callerOf(input.user);
  if (!dlpConfigured()) {
    throw new ContractError(503, { error: 'DLP is not available', code: 'DLP_UNAVAILABLE' });
  }
  const { entityType, entityId, tokens, reason, preview } = input.body;
  return requestAccess(caller, { entityType, entityId, workspaceId: caller.workspaceId }, tokens[0], reason, preview === true).catch(refuse);
});

export const dlpListAccessRequests = controller(api.dlp.listAccessRequests, { workspaceScoped: true, checks: dlpAdmin }, async input => {
  const caller = callerOf(input.user);
  const { status, requesterId, cursor } = input.query;
  const limit = input.query.limit === undefined ? 50 : Number(input.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new ContractError(400, { error: 'limit must be between 1 and 200', code: 'INVALID_QUERY' });
  }
  const page = await listAccessRequests({ workspaceId: caller.workspaceId, status, requesterId, cursor, limit });
  if (!page) {
    throw new ContractError(400, { error: 'cursor is not valid', code: 'INVALID_QUERY' });
  }
  return page;
});

export const dlpApproveAccessRequest = controller(api.dlp.approveAccessRequest, { workspaceScoped: true, checks: dlpAdmin }, async input =>
  approveAccessRequest(callerOf(input.user), input.params.id, {
    scopeType: input.body.scopeType,
    scopeId: input.body.scopeId,
    piiType: input.body.piiType,
    ...(input.body.expiresAt && { expiresAt: new Date(input.body.expiresAt) }),
  }).catch(refuse),
);

export const dlpDenyAccessRequest = controller(api.dlp.denyAccessRequest, { workspaceScoped: true, checks: dlpAdmin }, async input =>
  denyAccessRequest(callerOf(input.user), input.params.id, input.body.note).catch(refuse),
);

export const dlpCancelAccessRequest = controller(api.dlp.cancelAccessRequest, { workspaceScoped: true }, async input => {
  await cancelAccessRequest(callerOf(input.user), input.params.id).catch(refuse);
  return { cancelled: true as const };
});
