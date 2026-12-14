import type { Prisma } from '@prisma/client';
import { api, type RouteQuery } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { parseAutomationConfig, parseAutomationMetadata } from '@/automations/types/workflow-adapter';
import { ContractError, controller } from '@/framework/api';

// ─── Workflows for Claw (/automations/claw/...) ─────────────────────────────────
// Reads the replica with the caller's workflow / workflow-execution ACL and workspace. The
// automation fields come from the row's config (`context`) and metadata.

/** The filters as a where. */
function workflowWhere(q: RouteQuery<typeof api.automations.claw.workflows>): Prisma.WorkflowWhereInput {
  const range = { gte: q.from, lte: q.to };
  return {
    workflowName:
      q.name || q.nameContains || q.named
        ? { equals: q.name, contains: q.nameContains, ...(q.named ? { not: null } : {}), mode: 'insensitive' }
        : undefined,
    workflowType: q.workflowType,
    status: q.statuses && { in: q.statuses },
    eventType: q.eventTypes && { in: q.eventTypes },
    context: q.referencesId && { contains: q.referencesId },
    ...(q.dateField === 'updatedAt' ? { updatedAt: range } : { createdAt: range }),
  };
}

/** An automation's trigger and step count from its config; a workflow's other configs have neither. */
function automationOf(context: string | null) {
  const config = parseAutomationConfig(context) as { trigger?: { type?: unknown; config?: { channelIds?: unknown } }; steps?: unknown } | null;
  const type = config?.trigger?.type;
  const channelIds = config?.trigger?.config?.channelIds;
  const steps = config?.steps;
  return {
    trigger: typeof type === 'string' && type ? { type, channelIds: Array.isArray(channelIds) ? channelIds.map(String) : [] } : null,
    stepCount: Array.isArray(steps) ? steps.length : 0,
  };
}

/** GET /automations/claw/workflows: the matching workflows, last updated first. */
export const clawWorkflows = controller(api.automations.claw.workflows, async ({ query, user }) => {
  const reader = clawReader(user);
  const rows = await reader.db.workflow.findMany({
    where: await reader.scope('workflow', workflowWhere(query)),
    select: {
      id: true,
      workflowName: true,
      status: true,
      eventType: true,
      context: true,
      metadata: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    take: query.limit,
    skip: query.offset,
  });
  return {
    workflows: rows.map(({ context, metadata, createdAt, updatedAt, ...row }) => {
      const meta = parseAutomationMetadata(metadata);
      return {
        ...row,
        ...automationOf(context),
        authorId: typeof meta.createdById === 'string' && meta.createdById ? meta.createdById : null,
        description: typeof meta.description === 'string' ? meta.description : null,
        createdAt: createdAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
      };
    }),
  };
});

/** GET /automations/claw/workflow-stats: run counts since `since`, exact (counted in the database). */
export const clawWorkflowStats = controller(api.automations.claw.workflowStats, async ({ query, user }) => {
  const reader = clawReader(user);
  if (!query.workflowIds && !query.workflowType) {
    throw new ContractError(400, { error: 'workflowIds or workflowType is required' });
  }
  const filters: Prisma.WorkflowExecutionWhereInput = {
    createdAt: { gte: query.since },
    workflowId: query.workflowIds && { in: query.workflowIds },
    workflowType: query.workflowType,
    // Top-level runs: not a child or nested step of another run.
    ...(query.includeChildren ? {} : { tag: 'root', parentWorkflowExecutionId: null }),
  };
  const where = await reader.scope('workflowExecution', filters);
  const [byStatus, byUser, span] = await Promise.all([
    reader.db.workflowExecution.groupBy({ by: ['status'], where, _count: { id: true }, orderBy: { _count: { id: 'desc' } } }),
    reader.db.workflowExecution.groupBy({
      by: ['createdBy'],
      where: { AND: [where, { createdBy: { not: null } }] },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 10,
    }),
    reader.db.workflowExecution.aggregate({ where, _count: { id: true }, _min: { createdAt: true }, _max: { createdAt: true } }),
  ]);
  return {
    totalRuns: span._count.id,
    byStatus: byStatus.map((group) => ({ status: group.status, count: group._count.id })),
    topUsers: byUser.flatMap((group) => (group.createdBy ? [{ userId: group.createdBy, count: group._count.id }] : [])),
    firstRunAt: span._min.createdAt?.toISOString() ?? null,
    lastRunAt: span._max.createdAt?.toISOString() ?? null,
  };
});
