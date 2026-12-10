import type { z } from 'zod';
import { AutoDraftMode } from '@xyne/shared';
import { api } from '@xyne/spec';
import { AgentsConfig } from '@/agents/config';
import { DatabaseClient } from '@/database/client';
import { EmailChannelPreferenceRepository } from '@/database/repositories/emailChannelPreferenceRepository';
import { EmailClassificationRepository } from '@/database/repositories/emailClassificationRepository';
import { withWorkspaceScope } from '@/database/tenant/context';
import { type AccessCheck, ContractError, controller } from '@/framework/api';
import { autoDraftQueue } from '@/queues/autoDraftQueue';
import { emailClassificationQueue } from '@/queues/emailClassificationQueue';
import { EmailClassificationService } from '@/services/emailClassificationService';
import { redisService } from '@/services/redisService';
import { assertChannelMembershipOf, assertDeskOwner } from '@/utils/channelMembership';
import { logger } from '@/utils/logger';

/**
 * A desk's AI classification: category and priority previews, per-ticket corrections and the AI
 * re-trigger (EmailClassificationController, PriorityClassificationController and
 * AiRetriggerController before).
 */

const repo = new EmailClassificationRepository();
const prefRepo = new EmailChannelPreferenceRepository();
const service = new EmailClassificationService();
const prisma = DatabaseClient.getInstance();

const invalidRequest = (issues: z.core.$ZodIssue[]) => new ContractError(400, { error: issues[0]?.message ?? 'Invalid request' });

/** A member of the channel; with `manageMessage`, also its desk owner or creator (refused with that message). */
function deskAccess(manageMessage?: string): AccessCheck<{ userId: string }> {
  return async ({ params, user }) => {
    const channelId = (params as { channelId: string }).channelId;
    const access = await assertChannelMembershipOf(user, channelId);
    if (!access.ok) throw new ContractError(access.status, { error: access.error });
    if (manageMessage) {
      const preference = await repo.findRawPreferenceByChannelId(channelId);
      const owned = assertDeskOwner(access, preference?.ownerUserId, manageMessage);
      if (!owned.ok) throw new ContractError(owned.status, { error: owned.error });
    }
    return { userId: access.userId };
  };
}

const member = deskAccess();

/** The ticket, only when it belongs to the channel the caller was checked against. */
async function channelTicket(channelId: string, ticketId: string) {
  const ticket = await repo.findTicketById(ticketId);
  if (!ticket || ticket.channelId !== channelId) throw new ContractError(404, { error: 'Ticket not found' });
  return ticket;
}

// ─── Category ───────────────────────────────────────────────────────────────

/** POST /channels/:channelId/classification/preview: classifies a sample email, and the group it maps to. */
export const previewClassification = controller(
  api.channels.classification.preview,
  { checks: { desk: member }, invalidRequest },
  async ({ params, body }) => {
    const { channelId } = params;
    try {
      const classificationData = await service.classify(channelId, body.emailSubject, body.emailBody, { ignoreEnabled: true });
      if (!classificationData) throw new ContractError(400, { error: 'Classification config not found for this channel' });
      const { result, config } = classificationData;
      const resolvedGroupId = await service.resolveUserGroup(result, config);
      return { ...result, resolvedGroupId };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[ClassificationController] previewClassification failed', { channelId, error });
      throw new ContractError(500, { error: 'Classification preview failed' });
    }
  },
);

/** GET /channels/:channelId/classification/ai-categories: the AI Category filter's options. */
export const aiCategories = controller(api.channels.classification.aiCategories, { checks: { desk: member } }, async ({ params }) => {
  const { channelId } = params;
  try {
    return { categories: await repo.findDistinctAiCategoriesByChannelId(channelId) };
  } catch (error) {
    logger.error('[ClassificationController] getAiCategories failed', { channelId, error });
    throw new ContractError(500, { error: 'Failed to load AI categories' });
  }
});

/** POST /channels/:channelId/classification/tickets/:ticketId/raw-field: edits one field the AI already wrote. */
export const patchClassificationRawField = controller(
  api.channels.classification.patchRawField,
  { checks: { desk: member }, invalidRequest },
  async ({ params, body }) => {
    const { channelId, ticketId } = params;
    try {
      const ticket = await channelTicket(channelId, ticketId);
      // Constrain fieldName to keys already present in the ticket's raw AI output — this
      // endpoint edits existing classification fields, so it must not inject arbitrary keys.
      const classificationData = (ticket.classificationData ?? {}) as Record<string, unknown>;
      const rawOutput = (classificationData['rawOutput'] ?? {}) as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(rawOutput, body.fieldName)) throw new ContractError(400, { error: 'Unknown field' });

      await repo.patchTicketRawOutput(ticketId, body.fieldName, body.fieldValue);
      return { success: true as const };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[ClassificationController] patchRawField failed', { ticketId, error });
      throw new ContractError(500, { error: 'Failed to update field' });
    }
  },
);

/** POST /channels/:channelId/classification/tickets/:ticketId/override-values: sets the category by hand. */
export const overrideClassificationValues = controller(
  api.channels.classification.overrideValues,
  { checks: { desk: member }, invalidRequest },
  async ({ params, body }) => {
    const { channelId, ticketId } = params;
    try {
      // The service resolves the user-group mapping from the supplied channel's config, so the
      // ticket must actually belong to that channel.
      await channelTicket(channelId, ticketId);
      const resolvedGroupId = await service.overrideClassificationValues(ticketId, channelId, body.category, body.subCategory ?? null);
      return { success: true as const, resolvedGroupId };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[ClassificationController] overrideClassificationValues failed', { channelId, ticketId, error });
      throw new ContractError(500, { error: 'Failed to override classification values' });
    }
  },
);

// ─── Priority ───────────────────────────────────────────────────────────────

/** The classifier's CAC model, or its default when CAC has none or cannot be read. */
async function classificationModelName(): Promise<string> {
  try {
    const modelName = (await AgentsConfig.fetch()).classificationModelName;
    if (modelName) return modelName;
    logger.warn('[PriorityClassificationController] classificationModelName not configured in CAC, using fallback');
  } catch {
    logger.error('[PriorityClassificationController] Failed to fetch AgentsConfig, using fallback model');
  }
  return 'glm-flash-experimental';
}

/** POST /channels/:channelId/priority-classification/preview: the priority of a sample email. */
export const previewPriorityClassification = controller(
  api.channels.priorityClassification.preview,
  { checks: { desk: member }, invalidRequest },
  async ({ params, body }) => {
    const { channelId } = params;
    try {
      const config = await repo.findConfigByChannelId(channelId);
      const priorityResult = await service.classifyPriority(
        channelId,
        body.emailSubject,
        body.emailBody,
        config?.priorityClassificationPrompt,
        await classificationModelName(),
      );
      if (!priorityResult) {
        logger.warn('[PriorityClassificationController] classifyPriority returned null');
        throw new ContractError(500, { error: 'Priority classification failed - unable to parse LLM response' });
      }
      return { priority: priorityResult.priority, confidence: priorityResult.confidence, reasoning: priorityResult.reasoning };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[PriorityClassificationController] previewClassification failed', {
        channelId,
        error: error instanceof Error ? error.message : error,
      });
      throw new ContractError(500, { error: 'Priority classification preview failed' });
    }
  },
);

/** POST /channels/:channelId/priority-classification/config: the desk's priority settings. */
export const updatePriorityClassificationConfig = controller(
  api.channels.priorityClassification.updateConfig,
  { checks: { desk: deskAccess('Only the desk owner can manage priority settings') }, invalidRequest },
  async ({ params, body }) => {
    const { channelId } = params;
    try {
      await repo.upsertPriorityConfig(channelId, body);
      return { success: true as const };
    } catch (error) {
      logger.error('[PriorityClassificationController] updateConfig failed', { channelId, error });
      throw new ContractError(500, { error: 'Failed to update priority classification configuration' });
    }
  },
);

// ─── AI re-trigger ──────────────────────────────────────────────────────────

const COOLDOWN_SECONDS = 10 * 60;
const LOCK_TTL_SECONDS = 120;
const LOOKBACK_DAYS = 3;
const STAGGER_MS = 1000;

const cooldownKey = (channelId: string) => `ai:retrigger:cooldown:${channelId}`;

async function readFeatures(channelId: string): Promise<{ classification: boolean; priority: boolean; autoDraft: boolean }> {
  const [config, pref] = await Promise.all([repo.findConfigByChannelId(channelId), prefRepo.findByChannelId(channelId)]);
  return {
    classification: !!config?.classificationEnabled,
    priority: !!config?.priorityClassificationEnabled,
    autoDraft: pref?.autoDraftMode === AutoDraftMode.DRAFT,
  };
}

/** GET /channels/:channelId/ai-retrigger/status: whether a recent re-trigger still holds the cooldown. */
export const aiRetriggerStatus = controller(api.channels.aiRetrigger.status, { checks: { desk: member } }, async ({ params }) => {
  const { channelId } = params;
  try {
    return { cooldownActive: await redisService.exists(cooldownKey(channelId)) };
  } catch (error) {
    logger.error('[AiRetriggerController] getStatus failed', { channelId, error: error instanceof Error ? error.message : error });
    throw new ContractError(500, { error: 'Failed to get AI retrigger status' });
  }
});

/**
 * POST /channels/:channelId/ai-retrigger: scans tickets in the channel created in the last
 * LOOKBACK_DAYS and re-fires only the AI features that are (a) enabled on the channel AND (b)
 * missing output on the ticket. Returns counts immediately; jobs run async.
 */
export const aiRetrigger = controller(
  api.channels.aiRetrigger.run,
  { checks: { desk: deskAccess('Only the desk owner can retrigger AI') }, invalidRequest },
  async ({ params, body, access }) => {
    const { channelId } = params;
    const { userId } = access.desk;
    try {
      // Cooldown: blocks repeat triggers — but only once we know real work was
      // enqueued (handled at the end). The lock here just coalesces concurrent
      // clicks so two admins don't both run the scan at the same moment.
      if (await redisService.exists(cooldownKey(channelId))) {
        throw new ContractError(429, { error: 'AI retrigger ran recently for this channel. Please try again in a few minutes.' });
      }

      const lockKey = `ai:retrigger:lock:${channelId}`;
      const lockAcquired = await redisService.set(lockKey, '1', LOCK_TTL_SECONDS, true);
      if (!lockAcquired) throw new ContractError(429, { error: 'Another retrigger is in progress for this channel.' });

      try {
        const channelFeatures = await readFeatures(channelId);
        // Allow caller to pass a feature override
        const features = {
          classification: channelFeatures.classification && (body.features?.classification ?? true),
          priority: channelFeatures.priority && (body.features?.priority ?? true),
          autoDraft: channelFeatures.autoDraft && (body.features?.autoDraft ?? true),
        };
        if (!features.classification && !features.priority && !features.autoDraft) {
          throw new ContractError(400, { error: 'No AI features are enabled on this channel.' });
        }

        // Resolve the channel's outbound email address once — used below to
        // determine whether the latest email in a thread is inbound or outbound.
        // Outbound emails have `from` = sendAsEmail ?? ownerUser.email.
        let outboundEmailAddress: string | null = null;
        if (features.autoDraft) {
          const pref = await prefRepo.findByChannelId(channelId);
          if (pref?.sendAsEmail) {
            outboundEmailAddress = pref.sendAsEmail;
          } else if (pref?.ownerUserId) {
            const owner = await prisma.user.findUnique({ where: { id: pref.ownerUserId }, select: { email: true } });
            outboundEmailAddress = owner?.email ?? null;
          }
        }

        const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
        const tickets = await prisma.ticket.findMany({
          where: { channelId, createdAt: { gte: since } },
          select: { id: true, conversationId: true, aiCategory: true, aiPriority: true },
        });

        const conversationIds = tickets.map(t => t.conversationId);

        // Batch all per-ticket DB lookups before the loop to avoid N+1 queries.
        const allEmails =
          conversationIds.length > 0
            ? await prisma.email.findMany({
                where: { conversationId: { in: conversationIds } },
                orderBy: { createdAt: 'asc' },
                select: { id: true, conversationId: true, from: true },
              })
            : [];

        // Group by conversationId — first entry = oldest email, last = newest.
        const firstEmailByConv = new Map<string, { id: string }>();
        const latestEmailByConv = new Map<string, { from: string }>();
        for (const email of allEmails) {
          if (!firstEmailByConv.has(email.conversationId)) firstEmailByConv.set(email.conversationId, { id: email.id });
          latestEmailByConv.set(email.conversationId, { from: email.from });
        }

        // Existing team drafts (userId: null) in one query.
        const existingDraftConvIds =
          conversationIds.length > 0
            ? new Set(
                (
                  await withWorkspaceScope(() =>
                    prisma.emailDraft.findMany({
                      where: { conversationId: { in: conversationIds }, userId: null },
                      select: { conversationId: true },
                    }),
                  )
                ).map(d => d.conversationId),
              )
            : new Set<string>();

        const today = new Date().toISOString().slice(0, 10);
        let classifyEnqueued = 0;
        let priorityEnqueued = 0;
        let draftEnqueued = 0;
        let staggerIdx = 0;

        for (const ticket of tickets) {
          const needsClassification = features.classification && !ticket.aiCategory;
          const needsPriority = features.priority && !ticket.aiPriority;

          // Classification + priority share the same worker job. Enqueue once
          // if either output is missing; the worker no-ops the half that's
          // already populated.
          if (needsClassification || needsPriority) {
            const email = firstEmailByConv.get(ticket.conversationId);
            if (email) {
              try {
                await emailClassificationQueue.getQueue().add(
                  'classify',
                  {
                    ticketId: ticket.id,
                    channelId,
                    emailId: email.id,
                    groupId: null,
                    runClassification: needsClassification,
                    runPriority: needsPriority,
                  },
                  { jobId: `retrigger:classify:${ticket.id}:${today}`, delay: staggerIdx * STAGGER_MS },
                );
                if (needsClassification) classifyEnqueued++;
                if (needsPriority) priorityEnqueued++;
                staggerIdx++;
              } catch (err) {
                // Bull rejects duplicate jobIds — that's our dedup working.
                logger.debug('[AiRetriggerController] classify enqueue skipped', {
                  ticketId: ticket.id,
                  reason: err instanceof Error ? err.message : err,
                });
              }
            }
          }

          if (features.autoDraft) {
            const latestEmail = latestEmailByConv.get(ticket.conversationId);
            const agentRepliedLast = !!outboundEmailAddress && !!latestEmail && latestEmail.from === outboundEmailAddress;
            const existingDraft = existingDraftConvIds.has(ticket.conversationId);
            if (!agentRepliedLast && !existingDraft) {
              try {
                await autoDraftQueue.getQueue().add(
                  'draft',
                  { ticketId: ticket.id, conversationId: ticket.conversationId, channelId },
                  { jobId: `retrigger:draft:${ticket.id}:${today}`, delay: staggerIdx * STAGGER_MS },
                );
                draftEnqueued++;
                staggerIdx++;
              } catch (err) {
                logger.debug('[AiRetriggerController] draft enqueue skipped', {
                  ticketId: ticket.id,
                  reason: err instanceof Error ? err.message : err,
                });
              }
            }
          }
        }

        const estimatedMinutes = Math.max(1, Math.ceil((staggerIdx * STAGGER_MS) / 60000));
        const totalEnqueued = classifyEnqueued + priorityEnqueued + draftEnqueued;

        // Only start the cooldown if real work was queued. If nothing was
        // missing (everything already classified / drafted), allow immediate
        // retry — no LLM calls were made so spam concerns don't apply.
        if (totalEnqueued > 0) await redisService.set(cooldownKey(channelId), String(Date.now()), COOLDOWN_SECONDS, true);

        logger.info('[AiRetriggerController] retrigger executed', {
          channelId,
          userId,
          ticketsScanned: tickets.length,
          classifyEnqueued,
          priorityEnqueued,
          draftEnqueued,
          cooldownApplied: totalEnqueued > 0,
          features,
        });

        return {
          success: true as const,
          enqueued: { classify: classifyEnqueued, priority: priorityEnqueued, draft: draftEnqueued },
          ticketsScanned: tickets.length,
          estimatedMinutes,
          cooldownSeconds: totalEnqueued > 0 ? COOLDOWN_SECONDS : 0,
          features,
        };
      } finally {
        await redisService.del(lockKey).catch(() => undefined);
      }
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[AiRetriggerController] retrigger failed', { channelId, error: error instanceof Error ? error.message : error });
      throw new ContractError(500, { error: 'AI retrigger failed' });
    }
  },
);
