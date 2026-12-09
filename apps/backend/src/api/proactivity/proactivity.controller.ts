import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import {
  proactiveChannels,
  whyForMessage,
  workspaceDecisions,
  messageTrace,
} from '@/services/proactivity/insights';
import { fetchDrafts } from '@/services/proactivity/dispatch';
import { loadProactivityConfig } from '@/services/proactivity/config';
import { askDecision } from '@/services/decision/ask';
import { decisionEngineModel } from '@/services/decision/targets';
import type { YesNoQuestion } from '@/services/decision/types';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';

const workspaceAdmin = resourceAccess('WORKSPACE', AccessType.ADMIN);

/** Agents answering without a mention: what it decided, for the channel's members. */

/** Why it did or didn't answer a message. The ACL keeps it to the channel's members. */
export const why = controller(api.proactivity.why, async (input) => {
  try {
    return { success: true, decisions: await whyForMessage(String(input.params.messageId)) };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[Proactivity] why lookup failed', { error });
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});

/**
 * Typed routes (routes/proactivity.ts before): no req/res, same answers.
 *
 * What each agent wrote for a question, for a held or Shadow one. The row is read through
 * the ACL, so only the channel's members get past it; the text comes from claw-auth.
 */
export const decisionDrafts = controller(api.proactivity.decisionDrafts, async (input) => {
  try {
    const episode = await db.agentProactivityDecision.findFirst({
      where: { id: String(input.params.id) },
      select: { id: true, channelId: true },
    });
    if (!episode) throw new ContractError(404, { success: false, error: 'Not found' });
    return { success: true, drafts: await fetchDrafts(episode.id, episode.channelId) };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[Proactivity] drafts lookup failed', { error });
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});

const OUTCOMES = new Set(['posted', 'reacted', 'held', 'shadow', 'quiet', 'drafting']);

/** Administration → Agent activity: workspace admins, across the channels they can access. */
export const listWorkspaceDecisions = controller(api.proactivity.workspaceDecisions, { checks: { admin: workspaceAdmin } }, async (input) => {
    try {
      const before = typeof input.query.before === 'string' ? new Date(input.query.before) : null;
      const outcome = typeof input.query.outcome === 'string' ? input.query.outcome : '';
      const limit = Math.min(Math.max(Number(input.query.limit) || 50, 1), 100);
      const [decisions, channels] = await Promise.all([
        workspaceDecisions({
          ...(typeof input.query.channelId === 'string' && input.query.channelId
            ? { channelId: input.query.channelId }
            : {}),
          ...(OUTCOMES.has(outcome) ? { outcome } : {}),
          ...(before && !Number.isNaN(before.getTime()) ? { before } : {}),
          limit,
        }),
        proactiveChannels(),
      ]);
      return {
        success: true,
        decisions,
        channels,
        nextBefore: decisions.length === limit ? decisions[decisions.length - 1].createdAt : null,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[Proactivity] workspace decisions failed', { error });
      throw new ContractError(500, { success: false, error: 'Internal server error' });
    }
  });

/**
 * A message's whole journey: its decisions, every XOR request with each question and
 * probability, and each agent's run (task, tool calls, draft). Workspace admins, across
 * the channels they can access.
 */
export const trace = controller(api.proactivity.trace, { checks: { admin: workspaceAdmin } }, async (input) => {
    try {
      const trace = await messageTrace(String(input.params.messageId));
      const decisions = await Promise.all(
        trace.decisions.map(async (decision) => ({
          ...decision,
          runs: await fetchDrafts(decision.id, decision.channelId).catch(() => []),
        }))
      );
      // Today's thresholds, so the trace can show which side of the line each answer fell.
      const config = decisions[0] ? await loadProactivityConfig(decisions[0].workspaceId) : null;
      return {
        success: true,
        message: trace.message,
        decisions,
        // The model every XOR request went to, so the trace shows the request in full.
        xorModel: decisionEngineModel(),
        thresholds: config && {
          gate: config.gate,
          route: config.route,
          beforePosting: config.beforePosting,
          followUp: config.followUps,
        },
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[Proactivity] trace failed', { error });
      throw new ContractError(500, { success: false, error: 'Internal server error' });
    }
  });

/**
 * Try an XOR request again, edited: the trace's state and yes/no questions, sent as they
 * are, with each question's probability back. For tuning a question's wording against a
 * real case. Workspace admins; nothing is stored.
 */
export const xorTry = controller(api.proactivity.xorTry, { checks: { admin: workspaceAdmin } }, async (input) => {
    const { state, questions } = (input.body ?? {}) as {
      state?: unknown;
      questions?: Record<string, unknown>;
    };
    const entries = questions && typeof questions === 'object' ? Object.entries(questions) : [];
    const valid =
      typeof state === 'string' &&
      entries.length > 0 &&
      entries.length <= 100 &&
      entries.every(
        ([, q]) =>
          !!q &&
          typeof q === 'object' &&
          (q as YesNoQuestion).type === 'noul' &&
          typeof (q as YesNoQuestion).instructions === 'string'
      );
    if (!valid) {
      throw new ContractError(400, {
        success: false,
        error: 'state must be text and questions 1 to 100 yes/no questions with instructions',
      });
    }
    try {
      const answers = await askDecision(
        'agent_proactivity',
        state,
        questions as Record<string, YesNoQuestion>,
        10_000
      );
      if (!answers) {
        throw new ContractError(502, { success: false, error: 'XOR did not answer' });
      }
      const probabilities: Record<string, number | null> = {};
      for (const [key] of entries) {
        const answer = answers[key];
        probabilities[key] = answer?.type === 'noul' ? answer.noul : null;
      }
      return { success: true, probabilities };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[Proactivity] XOR try failed', { error });
      throw new ContractError(500, { success: false, error: 'Internal server error' });
    }
  });

