import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { z } from 'zod';
import { triggerRegistry } from '@/automations/triggers/trigger-registry';
import { stepRegistry } from '@/automations/steps/step-registry';
import { ConditionOperator } from '@/automations/types/operators';
import { automationService } from '@/automations/services/automation.service';
import {
  issueWebhookSecret,
  rotateWebhookSecret,
  webhookSecretExists,
} from '@/automations/services/webhook-secret.service';
import { WEBHOOK_EVENT } from '@/automations/triggers/webhook.trigger';
import type { AutomationConfig } from '@/automations/types/automation-config';
import { AutomationRunStatus } from '@/automations/types/status';
import { clawClient } from '@/automations/services/claw-client';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { AutomationStatus } from '@/automations/types/status';
import {
  workflowExecutionToRun,
  workflowExecutionToRunSummary,
  AUTOMATION_WORKFLOW_TYPE,
  buildAutomationMetadata,
  parseAutomationMetadata,
  triggerTypeToEventType,
  workflowToAutomation,
} from '@/automations/types/workflow-adapter';
import {
  getAutomationPauseState,
  getExecutionState,
  stitchExecutionContextMany,
} from '@/database/repositories/workflowExecutionStateUtils';
import { approvalService, ApprovalError, assertIsAutomationsAdmin } from '@/automations/services/approval.service';
import { notifyAdminsOfArchiveRequest } from '@/automations/services/approval-notifications';
import { encryptWebhookStepHeaders, WebhookSecretHeaderError } from '@/automations/engine/webhook-step-encryption';
import { createId } from '@paralleldrive/cuid2';
import { AppError } from '@/middleware/errorHandler';
import {
  AutomationTemplateInputError,
  releaseAutomationTemplate,
} from '@/automations/services/automation-template.service';
import {
  deskLabelRulesService,
  DeskLabelRulesPayloadSchema,
} from '@/automations/services/desk-label-rules.service';
import { claimAutomationTemplates } from '@/bypassAcl/transactions/automationTemplateService';

const OPERATOR_METADATA: Record<
  ConditionOperator,
  { label: string; valueType: 'string' | 'number' | 'boolean' | 'none' | 'tag' }
> = {
  [ConditionOperator.EQ]: { label: 'equals', valueType: 'string' },
  [ConditionOperator.NEQ]: { label: 'does not equal', valueType: 'string' },
  [ConditionOperator.CONTAINS]: { label: 'contains', valueType: 'string' },
  [ConditionOperator.STARTS_WITH]: { label: 'starts with', valueType: 'string' },
  [ConditionOperator.GT]: { label: 'is greater than', valueType: 'number' },
  [ConditionOperator.GTE]: { label: 'is greater than or equal to', valueType: 'number' },
  [ConditionOperator.LT]: { label: 'is less than', valueType: 'number' },
  [ConditionOperator.LTE]: { label: 'is less than or equal to', valueType: 'number' },
  [ConditionOperator.EXISTS]: { label: 'exists', valueType: 'none' },
  [ConditionOperator.HAS_TAG]: { label: 'has tag', valueType: 'tag' },
};

// `io: 'input'` keeps defaulted fields optional; dates become `date-time` strings, which the
// dashboard's date fields key off.
const JSON_SCHEMA_OPTIONS = {
  target: 'draft-7',
  io: 'input',
  unrepresentable: 'any',
  override: (ctx) => {
    if (ctx.zodSchema._zod.def.type === 'date') {
      ctx.jsonSchema.type = 'string';
      ctx.jsonSchema.format = 'date-time';
    }
  },
} satisfies z.core.ToJSONSchemaParams;

const AutomationPayloadSchema = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().nullable().optional(),
  config: z.custom<AutomationConfig>().optional(),
});

const CreateAutomationPayloadSchema = AutomationPayloadSchema.extend({
  name: z.string().trim().min(1),
  config: z.custom<AutomationConfig>(),
});

/** The caller's user and workspace, or 401. */
function authOf(user: { id?: string; workspaceId?: string } | undefined): { userId: string; workspaceId: string } {
  const userId = user?.id;
  const workspaceId = user?.workspaceId;
  if (!userId || !workspaceId) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  return { userId, workspaceId };
}

function prepareConfigForSave(
  config: AutomationConfig,
  seriesId: string,
): { config: AutomationConfig; context: string; eventType: ReturnType<typeof triggerTypeToEventType> } {
  const validation = automationService.validateConfig(config);
  if (!validation.valid) {
    throw new ContractError(400, { success: false, error: 'Invalid automation config', data: validation });
  }

  const configToSave = JSON.parse(JSON.stringify(config)) as AutomationConfig;
  try {
    encryptWebhookStepHeaders(configToSave.steps, seriesId);
  } catch (err) {
    if (err instanceof WebhookSecretHeaderError) {
      throw new ContractError(400, { success: false, error: err.message });
    }
    throw err;
  }
  return {
    config: configToSave,
    context: JSON.stringify(configToSave),
    eventType: triggerTypeToEventType(configToSave.trigger.type),
  };
}

function parseListLimit(raw: unknown): number {
  const parsed = typeof raw === 'string' ? Number.parseInt(raw, 10) : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return 50;
  return Math.min(parsed, 100);
}

function encodeAutomationListCursor(row: { id: string; createdAt: Date }): string {
  return Buffer.from(JSON.stringify({ id: row.id, createdAt: row.createdAt.toISOString() })).toString('base64url');
}

function decodeAutomationListCursor(raw: unknown): { id: string; createdAt: Date } | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      id?: unknown;
      createdAt?: unknown;
    };
    if (typeof parsed.id !== 'string' || typeof parsed.createdAt !== 'string') return null;
    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { id: parsed.id, createdAt };
  } catch {
    return null;
  }
}

/** GET /automations/schema/operators */
export const schemaOperators = controller(api.automations.schemaOperators, async (_input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  const list = Object.entries(OPERATOR_METADATA).map(([value, meta]) => ({ value, ...meta }));
  return { success: true, data: list, timestamp: new Date().toISOString() };
});



/** DELETE /automations/attachments/:attachmentId */
export const releaseAttachment = controller(api.automations.releaseAttachment, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
    const auth = authOf(input.user);
    try {
      const removed = await releaseAutomationTemplate({
        attachmentId: input.params.attachmentId,
        workspaceId: auth.workspaceId,
      });
      return { success: true, data: { removed }, timestamp: new Date().toISOString() };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[automations] template attachment release failed', error);
      throw new AppError('Failed to release template attachment', 500);
    }
  });

/** GET /automations/schema/triggers */
export const schemaTriggers = controller(api.automations.schemaTriggers, async (_input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  return {
    success: true,
    data: triggerRegistry.listMetadata(),
    timestamp: new Date().toISOString(),
  };
});

/** GET /automations/schema/triggers/:type */
export const schemaTrigger = controller(api.automations.schemaTrigger, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  const { type } = input.params;
  if (!type || !triggerRegistry.has(type)) {
    throw new ContractError(404, { success: false, error: `Unknown trigger type "${type}"` });
  }
  const impl = triggerRegistry.get(type);
  const rawConfig = z.toJSONSchema(impl.configSchema, JSON_SCHEMA_OPTIONS);
  return {
    success: true,
    data: {
      type: impl.type,
      name: impl.name,
      description: impl.description,
      category: impl.category,
      icon: impl.icon,
      configSchema: impl.decorateConfigSchema(rawConfig),
      outputSchema: z.toJSONSchema(impl.outputSchema, JSON_SCHEMA_OPTIONS),
      ...(impl.type === WEBHOOK_EVENT ? { webhookUrl: webhookEndpoint() } : {}),
    },
    timestamp: new Date().toISOString(),
  };
});

/** GET /automations/schema/steps */
export const schemaSteps = controller(api.automations.schemaSteps, async (_input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  return {
    success: true,
    data: stepRegistry.listMetadata(),
    timestamp: new Date().toISOString(),
  };
});

/** GET /automations/schema/steps/:type */
export const schemaStep = controller(api.automations.schemaStep, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  const { type } = input.params;
  if (!type || !stepRegistry.has(type)) {
    throw new ContractError(404, { success: false, error: `Unknown step type "${type}"` });
  }
  const impl = stepRegistry.get(type);
  return {
    success: true,
    data: {
      type: impl.type,
      kind: impl.kind,
      name: impl.name,
      description: impl.description,
      category: impl.category,
      icon: impl.icon,
      configSchema: z.toJSONSchema(impl.configSchema, JSON_SCHEMA_OPTIONS),
      outputSchema: z.toJSONSchema(impl.outputSchema, { ...JSON_SCHEMA_OPTIONS, reused: 'inline' }),
    },
    timestamp: new Date().toISOString(),
  };
});

/** POST /automations/validate */
export const validateAutomation = controller(api.automations.validate, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  const body = input.body as { config?: AutomationConfig };
  if (!body?.config) {
    throw new ContractError(400, { success: false, error: 'Missing `config` in request body' });
  }
  const result = automationService.validateConfig(body.config);
  return { success: true, data: result, timestamp: new Date().toISOString() };
});

// POST /desk-label-rules — create 1–2 personal ACTIVE auto-label automations (no approval)
/** POST /automations/desk-label-rules */
export const createDeskLabelRules = controller(api.automations.createDeskLabelRules, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    const parsed = DeskLabelRulesPayloadSchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { success: false, error: parsed.error.flatten() });
    }

    const result = await deskLabelRulesService.create(parsed.data, auth);
    reply.status(result.created ? 201 : 200);
    return {
      success: true,
      data: result,
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const code = (err as { code?: string } | null)?.code;
    if (code === 'not-found') {
      throw new ContractError(404, { success: false, error: (err as Error).message });
    }
    if (code === 'forbidden') {
      throw new ContractError(403, { success: false, error: (err as Error).message });
    }
    if (code === 'invalid') {
      throw new ContractError(400, {
        success: false,
        error: (err as Error).message,
        data: (err as { validation?: unknown }).validation,
      });
    }
    logger.error('[automations] desk-label-rules failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to create desk label rules' });
  }
});

// GET /desk-label-rules — owner + desk scoped list (never syncs via Zero api.automations.list)
/** GET /automations/desk-label-rules */
export const listDeskLabelRules = controller(api.automations.listDeskLabelRules, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);
    const channelId =
      typeof input.query.channelId === 'string' && input.query.channelId.length > 0
        ? input.query.channelId
        : undefined;
    if (!channelId) {
      throw new ContractError(400, { success: false, error: 'channelId is required' });
    }
    const limit = parseListLimit(input.query.limit);
    const cursor = decodeAutomationListCursor(input.query.cursor);
    const page = await deskLabelRulesService.listOwned(auth, channelId, { limit, cursor });
    return {
      success: true,
      data: {
        automations: page.automations,
        counts: page.counts,
        pagination: {
          limit: page.pagination.limit,
          nextCursor: page.pagination.nextCursor
            ? encodeAutomationListCursor(page.pagination.nextCursor)
            : null,
          hasMore: page.pagination.hasMore,
        },
      },
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const code = (err as { code?: string } | null)?.code;
    if (code === 'not-found') {
      throw new ContractError(404, { success: false, error: (err as Error).message });
    }
    if (code === 'forbidden') {
      throw new ContractError(403, { success: false, error: (err as Error).message });
    }
    logger.error('[automations] desk-label-rules list failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to list desk label rules' });
  }
});

// POST /desk-label-rules/:id/backfill — replay an existing rule over older mail
/** POST /automations/desk-label-rules/:id/backfill */
export const startDeskLabelRuleBackfill = controller(api.automations.startDeskLabelRuleBackfill, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);
    const result = await deskLabelRulesService.startBackfill(input.params.id, auth);
    if (!result) {
      throw new ContractError(503, { success: false, error: 'Backfill queue is unavailable' });
    }
    if (result === 'cooldown') {
      throw new ContractError(429, {
        success: false,
        error: 'This rule ran over existing emails recently. Try again in a few minutes.',
      });
    }
    reply.status(result === 'enqueued' ? 202 : 200);
    return {
      success: true,
      data: { backfill: result },
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const code = (err as { code?: string } | null)?.code;
    if (code === 'not-found') {
      throw new ContractError(404, { success: false, error: (err as Error).message });
    }
    if (code === 'forbidden') {
      throw new ContractError(403, { success: false, error: (err as Error).message });
    }
    if (code === 'invalid') {
      throw new ContractError(400, { success: false, error: (err as Error).message });
    }
    logger.error('[automations] desk-label-rules backfill failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to start backfill' });
  }
});

// GET /desk-label-rules/:id/backfill — progress of the latest run, null once aged out
/** GET /automations/desk-label-rules/:id/backfill */
export const deskLabelRuleBackfill = controller(api.automations.deskLabelRuleBackfill, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);
    const run = await deskLabelRulesService.getBackfillStatus(input.params.id, auth);
    return {
      success: true,
      data: { backfill: run },
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const code = (err as { code?: string } | null)?.code;
    if (code === 'not-found') {
      throw new ContractError(404, { success: false, error: (err as Error).message });
    }
    if (code === 'forbidden') {
      throw new ContractError(403, { success: false, error: (err as Error).message });
    }
    logger.error('[automations] desk-label-rules backfill status failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to read backfill status' });
  }
});

const DeskLabelRuleStatusSchema = z.object({
  status: z.enum([AutomationStatus.ACTIVE, AutomationStatus.DISABLED]),
});

// PATCH /desk-label-rules/:id — owner disable/activate without AUTOMATIONS admin
/** PATCH /automations/desk-label-rules/:id */
export const setDeskLabelRuleStatus = controller(api.automations.setDeskLabelRuleStatus, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);
    const parsed = DeskLabelRuleStatusSchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { success: false, error: parsed.error.flatten() });
    }
    const automation = await deskLabelRulesService.setStatus(
      input.params.id,
      parsed.data.status,
      auth,
    );
    return {
      success: true,
      data: { automation },
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    const code = (err as { code?: string } | null)?.code;
    if (code === 'not-found') {
      throw new ContractError(404, { success: false, error: (err as Error).message });
    }
    if (code === 'forbidden') {
      throw new ContractError(403, { success: false, error: (err as Error).message });
    }
    logger.error('[automations] desk-label-rules patch failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to update desk label rule' });
  }
});

// POST / — create a new automation as DRAFT (no activation)
/** POST /automations */
export const createAutomation = controller(api.automations.create, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    const parsed = CreateAutomationPayloadSchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { success: false, error: parsed.error.flatten() });
    }

    const newId = createId();
    const prepared = prepareConfigForSave(parsed.data.config, newId);

    const workflow = await db.$transaction(async tx => {
      await claimAutomationTemplates(tx, prepared.config, auth.workspaceId);
      return tx.workflow.create({
        data: {
          ...(newId ? { id: newId } : {}),
          workflowType: AUTOMATION_WORKFLOW_TYPE,
          workflowName: parsed.data.name,
          workspaceId: auth.workspaceId,
          status: AutomationStatus.DRAFT,
          eventType: prepared.eventType,
          context: prepared.context,
          metadata: buildAutomationMetadata({
            description: parsed.data.description ?? null,
            createdById: auth.userId,
          }),
        },
      });
    });
    reply.status(201);
    return {
      success: true,
      data: { automation: workflowToAutomation(workflow) },
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    if (err instanceof AutomationTemplateInputError) {
      throw new ContractError(err.statusCode, { success: false, error: err.message });
    }
    logger.error('[automations] create failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to create automation' });
  }
});

// GET / — list automations using the same base query as Zero api.automations.list
/** GET /automations */
export const listAutomations = controller(api.automations.list, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    const limit = parseListLimit(input.query.limit);
    const cursor = decodeAutomationListCursor(input.query.cursor);

    const workflows = await db.workflow.findMany({
      where: {
        workflowType: AUTOMATION_WORKFLOW_TYPE,
        workspaceId: auth.workspaceId,
        ...(cursor
          ? {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = workflows.length > limit;
    const page = hasMore ? workflows.slice(0, limit) : workflows;
    return {
      success: true,
      data: page.map(workflowToAutomation),
      pagination: {
        limit,
        nextCursor: hasMore && page.length > 0 ? encodeAutomationListCursor(page[page.length - 1]) : null,
        hasMore,
      },
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[automations] list failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to list automations' });
  }
});

// GET /:id — fetch a single automation
/** GET /automations/:id */
export const getAutomation = controller(api.automations.get, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    const workflow = await db.workflow.findFirst({
      where: {
        id: input.params.id,
        workflowType: AUTOMATION_WORKFLOW_TYPE,
        workspaceId: auth.workspaceId,
        status: { not: AutomationStatus.ARCHIVED },
      },
    });
    if (!workflow) {
      throw new ContractError(404, { success: false, error: 'Automation not found' });
    }
    return { success: true, data: workflowToAutomation(workflow), timestamp: new Date().toISOString() };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[automations] get failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to get automation' });
  }
});

// GET /:id/versions — full lineage (all versions) this automation belongs to, newest first
/** GET /automations/:id/versions */
export const automationVersions = controller(api.automations.versions, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    // Scope by workspaceId so a user cannot read another tenant's lineage.
    const workflow = await db.workflow.findFirst({
      where: {
        id: input.params.id,
        workflowType: AUTOMATION_WORKFLOW_TYPE,
        workspaceId: auth.workspaceId,
      },
    });
    if (!workflow) {
      throw new ContractError(404, { success: false, error: 'Automation not found' });
    }

    const seriesId = workflow.automationSeriesId ?? workflow.id;
    const versions = (await approvalService.listLineageVersions(seriesId, auth.workspaceId)).filter(
      v => v.workspaceId === auth.workspaceId,
    );
    return { success: true, data: versions, timestamp: new Date().toISOString() };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[automations] list versions failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to list automation versions' });
  }
});

// PUT /:id — create a new DRAFT version in the same lineage (automationSeriesId preserved)
/** PUT /automations/:id */
export const updateAutomation = controller(api.automations.update, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    const parsed = AutomationPayloadSchema.safeParse(input.body);
    if (!parsed.success) {
      throw new ContractError(400, { success: false, error: parsed.error.flatten() });
    }

    const existing = await db.workflow.findFirst({
      where: {
        id: input.params.id,
        workflowType: AUTOMATION_WORKFLOW_TYPE,
        workspaceId: auth.workspaceId,
        status: { not: AutomationStatus.ARCHIVED },
      },
    });
    if (!existing) {
      throw new ContractError(404, { success: false, error: 'Automation not found' });
    }

    const existingAutomation = workflowToAutomation(existing);
    const prepared = parsed.data.config !== undefined
      ? prepareConfigForSave(parsed.data.config, existing.automationSeriesId ?? existing.id)
      : null;

    const metadata = buildAutomationMetadata({
      description: parsed.data.description !== undefined
        ? parsed.data.description
        : (existingAutomation.description ?? null),
      createdById: existing.status === AutomationStatus.DRAFT && existingAutomation.createdById === auth.userId
        ? existingAutomation.createdById
        : auth.userId,
    });

    if (existing.status === AutomationStatus.DRAFT && existingAutomation.createdById === auth.userId) {
      const updated = await db.$transaction(async tx => {
        if (prepared) await claimAutomationTemplates(tx, prepared.config, auth.workspaceId);
        return tx.workflow.update({
          where: { id: existing.id },
          data: {
            ...(parsed.data.name !== undefined && { workflowName: parsed.data.name }),
            ...(prepared && {
              context: prepared.context,
              eventType: prepared.eventType,
            }),
            metadata,
            updatedAt: new Date(),
          },
        });
      });
      return {
        success: true,
        data: { automation: workflowToAutomation(updated) },
        timestamp: new Date().toISOString(),
      };
    }

    // Create a new DRAFT version in the same lineage; do not mutate approved/live rows.
    const seriesId = existing.automationSeriesId ?? existing.id;
    const newVersion = await db.$transaction(async tx => {
      if (prepared) await claimAutomationTemplates(tx, prepared.config, auth.workspaceId);
      return tx.workflow.create({
        data: {
          workflowType: AUTOMATION_WORKFLOW_TYPE,
          workflowName: parsed.data.name ?? existing.workflowName,
          workspaceId: auth.workspaceId,
          status: AutomationStatus.DRAFT,
          automationSeriesId: seriesId,
          context: prepared ? prepared.context : existing.context,
          ...(prepared && { eventType: prepared.eventType }),
          metadata,
        },
      });
    });

    reply.status(201);
    return {
      success: true,
      data: { automation: workflowToAutomation(newVersion) },
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    if (err instanceof AutomationTemplateInputError) {
      throw new ContractError(err.statusCode, { success: false, error: err.message });
    }
    logger.error('[automations] update failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to create automation version' });
  }
});

// POST /:id/submit — submit DRAFT for approval; DMs all AUTOMATIONS admins
/** POST /automations/:id/submit */
export const submitAutomation = controller(api.automations.submit, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    const view = await approvalService.submitForApproval(input.params.id, auth.userId);
    return { success: true, data: { automation: view }, timestamp: new Date().toISOString() };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    if (err instanceof ApprovalError) {
      const status = err.code === 'not-found' ? 404
        : err.code === 'not-owner' || err.code === 'not-admin' ? 403
        : 409;
      throw new ContractError(status, { success: false, error: err.message });
    }
    logger.error('[automations] submit failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to submit automation for approval' });
  }
});

// DELETE /:id — personal desk rules archive immediately; others raise an admin archive request
/** DELETE /automations/:id */
export const deleteAutomation = controller(api.automations.delete, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const auth = authOf(input.user);

    const existing = await db.workflow.findFirst({
      where: {
        id: input.params.id,
        workspaceId: auth.workspaceId,
        status: { not: AutomationStatus.ARCHIVED },
        workflowType: AUTOMATION_WORKFLOW_TYPE,
      },
    });
    if (existing) {
      void notifyAdminsOfArchiveRequest(workflowToAutomation(existing), auth.userId).catch(err =>
        logger.error('[automations] notifyAdminsOfArchiveRequest failed', err),
      );
      return {
        success: true,
        data: { message: 'Archive request submitted to admins.' },
        timestamp: new Date().toISOString(),
      };
    }

    try {
      const archived = await deskLabelRulesService.archivePersonal(input.params.id, auth);
      return {
        success: true,
        data: { automation: archived, message: 'Personal desk rule archived.' },
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      if (err instanceof ContractError) throw err;
      const code = (err as { code?: string } | null)?.code;
      if (code === 'not-found' || code === 'forbidden') {
        // Do not disclose another user's personal rule through this shared endpoint.
        throw new ContractError(404, { success: false, error: 'Automation not found' });
      }
      throw err;
    }
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[automations] delete failed:', err);
    throw new ContractError(500, { success: false, error: 'Failed to submit archive request' });
  }
});

/** GET /automations/claw/agents */
export const clawAgents = controller(api.automations.clawAgents, async (_input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
  try {
    const agents = await clawClient.listAgents();
    return { success: true, data: agents, timestamp: new Date().toISOString() };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('[automations] /claw/agents failed:', err);
    throw new ContractError(502, {
        success: false,
        error: 'Failed to fetch claw agents',
        detail: 'Upstream request failed',
      });
  }
});

const RUN_STATUS_FILTER_VALUES: ReadonlySet<string> = new Set(
  Object.values(AutomationRunStatus),
);

function parseEpochMsParam(value: unknown): Date | null {
  if (typeof value !== 'string' || value === '') return null;
  const ms = Number.parseInt(value, 10);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
}

/** GET /automations/:automationId/runs */
export const automationRuns = controller(api.automations.runs, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
    const auth = authOf(input.user);
    const { automationId } = input.params;
    const limitRaw = input.query['limit'];
    const limit = Math.min(Math.max(Number.parseInt(String(limitRaw ?? 50), 10) || 50, 1), 200);
    const cursor = typeof input.query['cursor'] === 'string' ? (input.query['cursor'] as string) : null;
    const statusRaw = input.query['status'];
    const status =
      typeof statusRaw === 'string' && RUN_STATUS_FILTER_VALUES.has(statusRaw) ? statusRaw : null;
    const from = parseEpochMsParam(input.query['from']);
    const to = parseEpochMsParam(input.query['to']);

    // Scope by workspaceId so a user cannot read another tenant's run history.
    const workflow = await db.workflow.findFirst({
      where: {
        id: automationId,
        workflowType: AUTOMATION_WORKFLOW_TYPE,
        workspaceId: auth.workspaceId,
      },
    });
    if (!workflow) {
      throw new ContractError(404, { success: false, error: 'Automation not found' });
    }

    const rows = await db.workflowExecution.findMany({
      where: {
        workflowId: automationId,
        ...(status ? { status } : {}),
        ...(from || to
          ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
          : {}),
      },
      select: {
        id: true,
        workflowId: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? (page[page.length - 1]?.id ?? null) : null;

    const stitched = await stitchExecutionContextMany(page);
    const canSeeData = await canSeeRunData(auth.userId, workflow.metadata);

    return {
      success: true,
      data: {
        runs: stitched.map(row => ({
          ...workflowExecutionToRunSummary(row, { context: row.context }),
          // Step error strings can echo inbound content, so they follow the run-detail gate.
          ...(canSeeData ? {} : { error: null }),
        })),
        nextCursor,
      },
      timestamp: new Date().toISOString(),
    };
  });

/** GET /automations/runs/:executionId */
export const automationRun = controller(api.automations.run, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
    const auth = authOf(input.user);
    const { executionId } = input.params;

    // Scope by workspaceId so a user cannot read another tenant's run detail.
    const execution = await db.workflowExecution.findFirst({
      where: {
        id: executionId,
        workflowType: AUTOMATION_WORKFLOW_TYPE,
        workspaceId: auth.workspaceId,
      },
    });
    if (!execution) {
      throw new ContractError(404, { success: false, error: 'Run not found' });
    }

    // Trigger payloads and step data can hold inbound email bodies from desks/mailboxes the
    // caller may not be able to open, so only the author and AUTOMATIONS admins see them.
    const owner = await db.workflow.findFirst({
      where: { id: execution.workflowId, workspaceId: auth.workspaceId },
      select: { metadata: true },
    });
    const canSeeData = await canSeeRunData(auth.userId, owner?.metadata);

    const [state, pauseState, stepRows] = await Promise.all([
      getExecutionState(executionId),
      getAutomationPauseState(executionId),
      db.workflowStep.findMany({
        where: { workflowExecutionId: executionId },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    return {
      success: true,
      data: {
        run: canSeeData
          ? workflowExecutionToRun(execution, state)
          : {
              ...workflowExecutionToRun(execution, state),
              error: null,
              triggerData: {},
              context: {},
            },
        state: canSeeData || !pauseState ? pauseState : { ...pauseState, context: null },
        steps: stepRows.map(r => ({
          id: r.id,
          stepName: r.stepName,
          status: r.status,
          data: canSeeData && r.data ? safeParseJson(r.data) : null,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
        })),
      },
      timestamp: new Date().toISOString(),
    };
  });

/** Run data (trigger payloads, step data, errors) is visible to the author and AUTOMATIONS admins. */
async function canSeeRunData(
  userId: string,
  ownerMetadata: string | null | undefined,
): Promise<boolean> {
  if (
    ownerMetadata !== undefined &&
    parseAutomationMetadata(ownerMetadata).createdById === userId
  ) {
    return true;
  }
  return assertIsAutomationsAdmin(userId).then(
    () => true,
    () => false,
  );
}

function safeParseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function webhookEndpoint(): string {
  return `${config.backendUrl.replace(/\/$/, '')}/api/automation-webhooks`;
}

async function resolveWebhookAutomation(
  automationId: string,
  workspaceId: string,
): Promise<{ seriesId: string ; createdById: string } | { error: { status: number; message: string } }> {
  // Scope by workspaceId so an authenticated user in one workspace cannot resolve
  // (and mint/read the webhook secret for) an automation owned by another workspace.
  const workflow = await db.workflow.findFirst({
    where: {
      id: automationId,
      workflowType: AUTOMATION_WORKFLOW_TYPE,
      workspaceId,
    },
  });
  if (!workflow) {
    return { error: { status: 404, message: 'Automation not found' } };
  }
  return {
    seriesId: workflow.automationSeriesId ?? workflow.id,
    createdById: parseAutomationMetadata(workflow.metadata).createdById,
  };
}

// Read-only: the token is shown only once at creation, so this returns just
// whether a secret has been issued (never the token itself).
/** GET /automations/:automationId/webhook */
export const webhook = controller(api.automations.webhook, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
    const auth = authOf(input.user);
    const resolved = await resolveWebhookAutomation(input.params.automationId, auth.workspaceId);
    if ('error' in resolved) {
      throw new ContractError(resolved.error.status, { success: false, error: resolved.error.message });
    }
    return {
      success: true,
      data: {
        url: `${webhookEndpoint()}/${resolved.seriesId}`,
        issued: await webhookSecretExists(resolved.seriesId),
      },
      timestamp: new Date().toISOString(),
    };
  });

/** POST /automations/:automationId/webhook */
export const issueWebhook = controller(api.automations.issueWebhook, async (input, reply) => {
    reply.header('Cache-Control', 'no-store, max-age=0');
    const auth = authOf(input.user);
    const resolved = await resolveWebhookAutomation(input.params.automationId, auth.workspaceId);
    if ('error' in resolved) {
      throw new ContractError(resolved.error.status, { success: false, error: resolved.error.message });
    }
    if (input.user?.role === 'GUEST') {
      throw new ContractError(403, { success: false, error: 'Forbidden' });
    }
    if (resolved.createdById !== auth.userId) {
      try {
        await assertIsAutomationsAdmin(auth.userId);
      } catch {
        throw new ContractError(403, { success: false, error: 'Only the author or an automations admin can issue this URL' });
      }
    }
    const rotate = (input.body as { rotate?: unknown } | undefined)?.rotate === true;
    const secret = rotate
      ? await rotateWebhookSecret(resolved.seriesId)
      : await issueWebhookSecret(resolved.seriesId);
    return {
      success: true,
      data: {
        url: secret ? `${webhookEndpoint()}/${resolved.seriesId}/${secret}` : null,
        alreadyIssued: secret === null,
      },
      timestamp: new Date().toISOString(),
    };
  });
