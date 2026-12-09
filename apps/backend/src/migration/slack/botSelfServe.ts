import { UserRepository } from '@/database/repositories/users';
import { HttpError, type Actor } from '@/migration/self-serve/service';
import { slackMigrationService } from '@/migration/self-serve';
import { logger } from '@/utils/logger';
import { getBotConfigByWorkspaceId, getWorkspaceIdByTeamId } from './slackMigrationBotConfig';
import { slackApi } from './slackSource';
import { postMessage } from './utils/postMessage';

/**
 * The Slack bot's `/sync` and `/sync-dm` as self-serve migrations: the bot asks for one on the
 * caller's behalf, and the self-serve pipeline (collected through the migration gateway, approved
 * by an admin, then ingested) does the rest. The caller is identified by their Slack account's
 * email, which must be a user of the workspace the Slack team maps to; the pipeline's own checks
 * (channel membership, token ownership) apply as from the dashboard. The outcome goes to the
 * caller as a Slack DM.
 */

const userRepository = new UserRepository();

/** The Xyne user behind a Slack user of `teamId`, as the self-serve service takes them. */
async function actorFor(slackUserId: string, teamId: string): Promise<{ actor: Actor; botToken: string }> {
  const workspaceId = getWorkspaceIdByTeamId(teamId);
  if (!workspaceId) throw new HttpError(422, 'UNMAPPED_WORKSPACE', 'This Slack workspace is not connected to a Xyne Spaces workspace.');
  const botToken = getBotConfigByWorkspaceId(workspaceId).slackBotToken;
  if (!botToken) throw new HttpError(400, 'VALIDATION_ERROR', 'The Slack bot is not configured for this workspace.');
  const info = await slackApi<{ user?: { profile?: { email?: string } } }>(botToken, 'users.info', { user: slackUserId });
  const email = info.user?.profile?.email?.trim().toLowerCase();
  if (!email) throw new HttpError(422, 'EMAIL_UNAVAILABLE', 'Could not read your Slack account email (the bot may be missing the users:read.email scope).');
  const user = await userRepository.findByEmailCaseInsensitive(email, workspaceId);
  if (!user) throw new HttpError(403, 'NOT_A_USER', `No Xyne Spaces user has the email ${email}. Sign in to Xyne Spaces first.`);
  return { actor: { userId: user.id, workspaceId, name: user.name, email }, botToken };
}

/** Runs a submission and tells the caller how it went. */
async function submitAndReply(slackUserId: string, teamId: string, label: string, submit: (actor: Actor) => Promise<unknown>): Promise<void> {
  let botToken: string | undefined;
  try {
    const resolved = await actorFor(slackUserId, teamId);
    botToken = resolved.botToken;
    await submit(resolved.actor);
    await postMessage({
      userId: slackUserId,
      botToken,
      text: `✅ ${label} requested. It is being collected now, and an admin approves it in Xyne Spaces before it is imported.`,
    });
  } catch (error) {
    const message = error instanceof HttpError ? error.message : 'Something went wrong. Please try again, or request it from Xyne Spaces.';
    if (!(error instanceof HttpError)) logger.error(`[SlackMigration] Bot ${label} request failed`, { error: error instanceof Error ? error.message : String(error) });
    await postMessage({ userId: slackUserId, botToken: botToken ?? getBotConfigByWorkspaceId(getWorkspaceIdByTeamId(teamId) || '').slackBotToken, text: `❌ ${label} not requested: ${message}` });
  }
}

/** `/sync`: migrates `slackChannelId` into Xyne channel `xyneChannelId`, from `startDate` (YYYY-MM-DD) when given. */
export function submitChannelMigrationFromBot(input: { slackUserId: string; teamId: string; slackChannelId: string; xyneChannelId: string; startDate?: string }): Promise<void> {
  return submitAndReply(input.slackUserId, input.teamId, 'Channel migration', actor =>
    slackMigrationService.submitChannel(actor, {
      slackChannelId: input.slackChannelId,
      xyneChannelId: input.xyneChannelId,
      ...(input.startDate ? { startDate: input.startDate } : {}),
    }),
  );
}

/** `/sync-dm`: migrates the caller's DMs with their own Slack user token. */
export function submitDmMigrationFromBot(input: { slackUserId: string; teamId: string; userToken: string }): Promise<void> {
  return submitAndReply(input.slackUserId, input.teamId, 'DM migration', actor => slackMigrationService.submitDm(actor, input.userToken));
}
