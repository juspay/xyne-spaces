import { Prisma } from '@prisma/client';
import { inWorkspace } from '../base';
import { currentWorkspaceScope } from '@/database/tenant/context';
import type { Db } from '@/database/db';

/**
 * Relocated from database/repositories/analyticsRepository. Analytics are workspace-wide metrics,
 * not "rows the caller can reach": the per-user ACLs (TicketsACL, CanvasesACL, ...) would
 * undercount, so each query runs under workspace scope only. Queries unchanged.
 */

type AnalyticsDateCondition = Date | { gte: Date; lte?: Date };

// ---- tickets ----

export async function countUserCreatedTickets(db: Db, dateCondition: AnalyticsDateCondition, workspaceId: string, userIds: string[]) {
  return inWorkspace(['Ticket'], 'analytics: ticket count is a workspace-wide metric, not tickets the caller can reach', currentWorkspaceScope(),
    async () => await db.ticket.count({
      where: {
        createdAt: dateCondition,
        workspaceId,
        createdBy: { in: userIds }
      }
    }));
}

export async function findUserCreatedTicketTimestamps(db: Db, dateCondition: AnalyticsDateCondition, workspaceId: string, userIds: string[]) {
  return inWorkspace(['Ticket'], 'analytics: ticket time series is a workspace-wide metric, not tickets the caller can reach', currentWorkspaceScope(),
    async () => await db.ticket.findMany({
      where: {
        createdAt: dateCondition,
        workspaceId,
        createdBy: { in: userIds }
      },
      select: { createdAt: true },
    }));
}

// ---- canvases ----

export async function countUserEditedCanvases(db: Db, dateCondition: AnalyticsDateCondition, userIds: string[]) {
  return inWorkspace(['Canvas'], 'analytics: canvas count is a workspace-wide metric, not canvases the caller can reach', currentWorkspaceScope(),
    async () => await db.canvas.count({
      where: {
        lastEditedAt: dateCondition,
        createdBy: { in: userIds }
      }
    }));
}

export async function findUserEditedCanvasTimestamps(db: Db, dateCondition: AnalyticsDateCondition, userIds: string[]) {
  return inWorkspace(['Canvas'], 'analytics: canvas time series is a workspace-wide metric, not canvases the caller can reach', currentWorkspaceScope(),
    async () => await db.canvas.findMany({
      where: {
        lastEditedAt: dateCondition,
        createdBy: { in: userIds }
      },
      select: { lastEditedAt: true },
    }));
}

// ---- calls ----

export async function findCallsWithType(db: Db, dateCondition: AnalyticsDateCondition, callWorkspaceFilter: Prisma.CallWhereInput) {
  return inWorkspace(['Call', 'Channel'], 'analytics: call counts are a workspace-wide metric, not calls the caller can reach', currentWorkspaceScope(),
    async () => await db.call.findMany({
      where: {
        startedAt: dateCondition,
        ...callWorkspaceFilter
      },
      select: {
        startedAt: true,
        endedAt: true,
        callType: true
      }
    }));
}

/** Shared by getTotalCallsDuration and getTotalCallsDurationTimeSeries (identical query). */
export async function findEndedCalls(db: Db, dateCondition: AnalyticsDateCondition, callWorkspaceFilter: Prisma.CallWhereInput) {
  return inWorkspace(['Call', 'Channel'], 'analytics: call duration is a workspace-wide metric, not calls the caller can reach', currentWorkspaceScope(),
    async () => await db.call.findMany({
      where: {
        startedAt: dateCondition,
        endedAt: { not: null },
        ...callWorkspaceFilter
      },
      select: {
        startedAt: true,
        endedAt: true
      }
    }));
}
