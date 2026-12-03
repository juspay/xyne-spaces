import type { IncomingHttpHeaders } from 'node:http';
import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { handleSlackCommand } from '@/migration/slack/command';
import { handleSlackInteraction } from '@/migration/slack/interactive';
import { verifySlackRequest } from '@/migration/slack/middleware/verifySlackRequest';

/**
 * The Slack migration bot's callbacks (migration/slack before): Slack calls them for a slash
 * command and for a modal submission, with a form body signed by Slack. No login: Slack's
 * signature over the body exactly as sent is the check. Same answers as before.
 */

/** As the Express routes read these bodies (urlencoded, 50mb). */
const options = { rawBody: { limit: '50mb' } };

/** The form Slack sent, once its signature is verified; else the verifier's refusal thrown. */
function verifiedForm(headers: Readonly<IncomingHttpHeaders>, rawBody: Buffer | undefined): URLSearchParams {
  const raw = rawBody?.toString('utf8') ?? '';
  const form = new URLSearchParams(raw);
  const verdict = verifySlackRequest(headers, raw, form);
  if (!verdict.ok) throw new ContractError(verdict.status, verdict.body);
  return form;
}

/** POST /migration/slack/command: a slash command (`/sync`, `/sync-dm`, …). */
export const slackBotCommand = controller(api.migration.slackBot.command, options, async ({ headers, rawBody }) => {
  const form = verifiedForm(headers, rawBody);
  return handleSlackCommand(Object.fromEntries(form));
});

/** POST /migration/slack/interactive: a modal submission. */
export const slackBotInteraction = controller(api.migration.slackBot.interactive, options, async ({ headers, rawBody }) => {
  const form = verifiedForm(headers, rawBody);
  return handleSlackInteraction(form.get('payload'));
});
