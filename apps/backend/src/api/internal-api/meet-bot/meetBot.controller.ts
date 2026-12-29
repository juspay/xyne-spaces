import { internalApi } from '@xyne/spec';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { MeetBotError, meetBotService } from '@/services/meetBotService';
import { logger } from '@/utils/logger';
import { runWithScopeParent } from '@/services/scopeContext';

// ─── The Xyne Automatic Meet bot's callbacks (/internal/meet-bot/sessions/:sessionId/...) ───

/**
 * The bot's key (x-meet-bot-key) and the session's own callback token (Bearer): the bot may
 * act on this session only. Gives the handler the session's carrier call.
 */
async function meetBotSession(input: CheckInput<typeof internalApi.meetBot.status>) {
  const header = (name: string) => {
    const value = input.headers[name];
    return typeof value === 'string' ? value : undefined;
  };
  try {
    return await meetBotService.authenticate(input.params.sessionId, header('x-meet-bot-key'), header('authorization'));
  } catch (error) {
    if (error instanceof MeetBotError) {
      logger.warn('[MEET-BOT] callback_refused', { sessionId: input.params.sessionId, code: error.code });
      throw new ContractError(error.status, { error: error.code });
    }
    throw error;
  }
}

const options = { checks: { meetBotSession } };

/** POST /internal/meet-bot/sessions/:sessionId/status: the bot's progress in the meeting. */
export const meetBotStatus = controller(internalApi.meetBot.status, options, async ({ body, access }) => {
  // The bot's request carries no user's token: what its report changes is for the session's call.
  await runWithScopeParent({ kind: 'call', id: access.meetBotSession.externalId }, () =>
    meetBotService.reportStatus(access.meetBotSession, {
      status: body.status,
      ...(body.reason && { reason: body.reason }),
      ...(body.message && { message: body.message }),
    }));
  return { success: true as const };
});

/** POST /internal/meet-bot/sessions/:sessionId/livekit: LiveKit credentials for the bot (or one speaker). */
export const meetBotLivekit = controller(internalApi.meetBot.livekit, options, async ({ body, access }) => {
  try {
    const credentials = await meetBotService.livekitCredentials(access.meetBotSession, body.speaker, {
      publicKey: body.publicKey,
      ...(body.transitKeyVersion !== undefined && { transitKeyVersion: body.transitKeyVersion }),
    });
    return { success: true as const, ...credentials };
  } catch (error) {
    if (error instanceof MeetBotError) throw new ContractError(error.status, { error: error.code });
    throw error;
  }
});
