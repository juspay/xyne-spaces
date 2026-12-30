import { z } from 'zod';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { AccessType, AuditEntityType, type AuditLogPage } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { isDlpAdmin } from '@/services/dlp/grantService';

const TAG = '[AuditLogController]';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

const cursorPayloadSchema = z.object({ createdAt: z.number(), id: z.string() });

const querySchema = z.object({
  entityType: z.nativeEnum(AuditEntityType),
  entityId: z.string().min(1),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional(),
  cursor: z.string().optional(),
});

const encodeCursor = (createdAt: number, id: string): string =>
  Buffer.from(JSON.stringify({ createdAt, id })).toString('base64url');

const decodeCursor = (value: string): { createdAt: number; id: string } | null => {
  try {
    const parsed = cursorPayloadSchema.safeParse(JSON.parse(Buffer.from(value, 'base64url').toString()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

/**
 * ANALYTICS admins, individual grants only (was `authorize('ANALYTICS', AccessType.ADMIN, false)`:
 * its `allowGroupAccess = false` changes no decision or answer, so resourceAccess is the same check).
 */
const analyticsAdmin = { analyticsAdmin: resourceAccess('ANALYTICS', AccessType.ADMIN) };

export class AuditLogController {
  /**
   * Keyset-paginated audit feed for one entity context, newest first.
   * The keyset (createdAt, id) rides along as an opaque base64url cursor.
   */
  static list = controller(api.auditLogs.list, { checks: analyticsAdmin, workspaceScoped: true }, async (input) => {
    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) {
      throw new ContractError(401, { success: false, error: 'Unauthorized' });
    }

    const parsed = querySchema.safeParse(input.query);
    if (!parsed.success) {
      throw new ContractError(400, { success: false, error: parsed.error.issues[0]?.message ?? 'Invalid query' });
    }

    const { entityType, entityId } = parsed.data;
    // DLP entries (who was given or lost access to hidden values) are for DLP admins only.
    if (entityType === AuditEntityType.DLP && !(input.user?.id && (await isDlpAdmin(input.user.id)))) {
      throw new ContractError(403, { success: false, error: 'Forbidden' });
    }
    const limit = parsed.data.limit ?? DEFAULT_LIMIT;

    let cursor: { createdAt: number; id: string } | null = null;
    if (parsed.data.cursor) {
      cursor = decodeCursor(parsed.data.cursor);
      if (!cursor) {
        throw new ContractError(400, { success: false, error: 'Invalid cursor' });
      }
    }

    try {
      const rows = await db.auditLog.findMany({
        where: {
          workspaceId,
          entityType,
          entityId,
          ...(cursor && {
            OR: [
              { createdAt: { lt: new Date(cursor.createdAt) } },
              { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
            ],
          }),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        include: {
          actorUser: { select: { id: true, name: true, email: true, picture: true } },
          changes: { orderBy: { createdAt: 'asc' } },
        },
      });

      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const last = page[page.length - 1];

      const body = {
        success: true as const,
        timestamp: new Date().toISOString(),
        data: {
          logs: page.map(log => ({
            id: log.id,
            entityType: log.entityType,
            entityId: log.entityId,
            createdAt: log.createdAt.getTime(),
            actor: log.actorUser
              ? {
                  id: log.actorUser.id,
                  name: log.actorUser.name,
                  email: log.actorUser.email,
                  picture: log.actorUser.picture,
                }
              : null,
            changes: log.changes.map(change => ({
              id: change.id,
              action: change.action as AuditLogPage['logs'][number]['changes'][number]['action'],
              tableName: change.tableName,
              recordId: change.recordId,
              targetName: change.targetName,
              field: change.field,
              oldValue: change.oldValue,
              newValue: change.newValue,
              createdAt: change.createdAt.getTime(),
            })),
          })),
          nextCursor: last && hasMore ? encodeCursor(last.createdAt.getTime(), last.id) : null,
          hasMore,
        } satisfies AuditLogPage,
      };
      return body;
    } catch (error) {
      logger.error(`${TAG} failed to list audit logs`, {
        workspaceId,
        entityType,
        entityId,
        error: error instanceof Error ? error.message : error,
      });
      throw new ContractError(500, { success: false, error: 'Failed to fetch audit logs' });
    }
  });
}
