import { api } from '@xyne/shared';
import { ContractError, controller, stream } from '@/framework/api';
import {
  getDailyBriefByDate,
  getDailyBriefConfig,
  getDailyBriefDates,
  getDailyBriefHistory,
  getDailyBriefSettings,
  getLatestDailyBrief,
  postDailyBriefSwitched,
  regenerateDailyBriefStream,
  saveDailyBriefConfig,
  saveDailyBriefSettings,
} from '@/services/clawAgentService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/** Unwrap claw-auth's { success, data } envelope for the dashboard. */
function unwrap(result: unknown): unknown {
  if (result && typeof result === 'object' && 'data' in (result as Record<string, unknown>)) {
    return (result as { data: unknown }).data;
  }
  return result;
}

function userIdOf(user: AuthenticatedUser | undefined): string {
  if (!user?.id) throw new ContractError(401, { error: 'Unauthorized' });
  return user.id;
}

function failure(error: unknown, logMessage: string, message: string): ContractError {
  if (error instanceof ContractError) return error;
  logger.error(logMessage, error);
  return new ContractError(500, { error: message });
}

/** GET /daily-brief/config: enable flag and the user's instructions. */
export const getConfig = controller(api.dailyBrief.config, async (input) => {
  const userId = userIdOf(input.user);
  try {
    return unwrap(await getDailyBriefConfig(input, userId));
  } catch (error) {
    throw failure(error, '[DailyBrief] Error fetching config:', 'Failed to load daily brief config');
  }
});

/** PUT /daily-brief/config */
export const saveConfig = controller(api.dailyBrief.configSet, async (input) => {
  const userId = userIdOf(input.user);
  try {
    const { enabled, instructions, instructionsEnabled } = input.body;
    return unwrap(await saveDailyBriefConfig(input, userId, { enabled, instructions, instructionsEnabled }));
  } catch (error) {
    throw failure(error, '[DailyBrief] Error saving config:', 'Failed to save daily brief config');
  }
});

/** GET /daily-brief/settings: which agent runs the brief, and the agents to pick from. */
export const getSettings = controller(api.dailyBrief.settings, async (input) => {
  const userId = userIdOf(input.user);
  try {
    return unwrap(await getDailyBriefSettings(input, userId));
  } catch (error) {
    throw failure(error, '[DailyBrief] Error fetching settings:', 'Failed to load daily brief settings');
  }
});

/** PUT /daily-brief/settings: set the org's brief agent. claw-auth's status is passed through (403 not admin, 400 bad agent). */
export const saveSettings = controller(api.dailyBrief.settingsSet, async (input) => {
  const userId = userIdOf(input.user);
  try {
    const { status, json } = await saveDailyBriefSettings(input, userId, { agentSlug: input.body.agentSlug });
    const payload = json && typeof json === 'object' && 'data' in (json as Record<string, unknown>) ? (json as { data: unknown }).data : json;
    if (status >= 400) throw new ContractError(status, payload as { error: string });
    return payload;
  } catch (error) {
    throw failure(error, '[DailyBrief] Error saving settings:', 'Failed to save daily brief settings');
  }
});

/** A `?limit=` the brief lists accept: a finite number, else none. */
function limitOf(raw: string | undefined): number | undefined {
  const limit = Number(raw);
  return Number.isFinite(limit) ? limit : undefined;
}

/** GET /daily-brief/latest: today's stored brief (or the most recent one). */
export const latest = controller(api.dailyBrief.latest, async (input) => {
  const userId = userIdOf(input.user);
  try {
    return unwrap(await getLatestDailyBrief(input, userId));
  } catch (error) {
    throw failure(error, '[DailyBrief] Error fetching latest brief:', 'Failed to load daily brief');
  }
});

/** GET /daily-brief/history?limit= : the user's recent briefs, newest first. */
export const history = controller(api.dailyBrief.history, async (input) => {
  const userId = userIdOf(input.user);
  try {
    return unwrap(await getDailyBriefHistory(input, userId, limitOf(input.query.limit)));
  } catch (error) {
    throw failure(error, '[DailyBrief] Error fetching history:', 'Failed to load daily brief history');
  }
});

/** GET /daily-brief/dates?limit= : the days the user has briefs for (date and status only). */
export const dates = controller(api.dailyBrief.dates, async (input) => {
  const userId = userIdOf(input.user);
  try {
    return unwrap(await getDailyBriefDates(input, userId, limitOf(input.query.limit)));
  } catch (error) {
    throw failure(error, '[DailyBrief] Error fetching dates:', 'Failed to load daily brief dates');
  }
});

/** GET /daily-brief/by-date/:date : the stored brief for one YYYY-MM-DD day. claw-auth's status is passed through. */
export const byDate = controller(api.dailyBrief.byDate, async (input, reply) => {
  const userId = userIdOf(input.user);
  try {
    const { status, json } = await getDailyBriefByDate(input, userId, input.params.date);
    const payload = unwrap(json);
    if (status >= 400) throw new ContractError(status, payload as { error: string });
    reply.status(status);
    return payload;
  } catch (error) {
    throw failure(error, '[DailyBrief] Error fetching brief by date:', 'Failed to load daily brief');
  }
});

/** POST /daily-brief/switched: beacon, the user switched to another brief. 204, no body. */
export const switched = controller(api.dailyBrief.switched, async (input, reply) => {
  const userId = userIdOf(input.user);
  try {
    const source = typeof input.body.source === 'string' ? input.body.source : 'history_menu';
    const status = await postDailyBriefSwitched(input, userId, source);
    if (status !== 204) throw new ContractError(500, { error: 'Failed to record brief switch' });
    reply.status(204);
    return null;
  } catch (error) {
    throw failure(error, '[DailyBrief] Error recording brief switch:', 'Failed to record brief switch');
  }
});

/** POST /daily-brief/regenerate: SSE, re-run + overwrite today's brief. */
export const regenerate = controller(api.dailyBrief.regenerate, async (input) => {
  const userId = userIdOf(input.user);
  return stream(async (res) => {
    const abort = new AbortController();
    res.req.on('close', () => abort.abort());
    try {
      await regenerateDailyBriefStream(input, res, userId, { signal: abort.signal });
    } catch (error) {
      logger.error('[DailyBrief] Error regenerating brief:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to regenerate daily brief' });
      } else if (!res.writableEnded) {
        res.write(`event: error\ndata: ${JSON.stringify({ message: 'Failed to regenerate daily brief' })}\n\n`);
        res.end();
      }
    }
  });
});
