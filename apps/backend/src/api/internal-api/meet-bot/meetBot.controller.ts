import { internalApi } from '@xyne/spec';
import { ContractError, controller, type CheckInput } from '@/framework/api';
import { MeetBotError, meetBotService } from '@/services/meetBotService';
import { logger } from '@/utils/logger';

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

/** The service's refusals as the route's answers. */
async function answered<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof MeetBotError) throw new ContractError(error.status, { error: error.code });
    throw error;
  }
}

/** POST /internal/meet-bot/sessions/:sessionId/status: the bot's progress in the meeting. */
export const meetBotStatus = controller(internalApi.meetBot.status, options, async ({ body, access }) => {
  await meetBotService.reportStatus(access.meetBotSession, {
    status: body.status,
    ...(body.reason && { reason: body.reason }),
    ...(body.message && { message: body.message }),
  });
  return { success: true as const };
});

/** POST /internal/meet-bot/sessions/:sessionId/livekit: LiveKit credentials for the bot (or one speaker). */
export const meetBotLivekit = controller(internalApi.meetBot.livekit, options, async ({ body, access }) => {
  const credentials = await answered(
    meetBotService.livekitCredentials(access.meetBotSession, body.speaker, {
      publicKey: body.publicKey,
      ...(body.transitKeyVersion !== undefined && { transitKeyVersion: body.transitKeyVersion }),
    }),
  );
  return { success: true as const, ...credentials };
});

/** POST /internal/meet-bot/sessions/:sessionId/relay: the call's ticket for the gateway's Meet relay. */
export const meetBotRelay = controller(internalApi.meetBot.relay, options, async ({ access }) => ({
  success: true as const,
  ticket: await answered(meetBotService.relayTicket(access.meetBotSession)),
}));
