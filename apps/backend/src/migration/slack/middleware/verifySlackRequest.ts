/**
 * Slack request verification: the request really comes from Slack, for a configured Slack
 * workspace, and is recent (Slack's signing secret scheme). Required for production security.
 */

import type { IncomingHttpHeaders } from 'node:http';
import crypto from 'crypto';
import { logger } from '../../../utils/logger';
import { getBotConfigByTeamId } from '../slackMigrationBotConfig';

/** Slack's signature check's verdict: verified, or the refusal (status and body) to answer with. */
export type SlackVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly body: { error: string } };

const refuse = (status: number, error: string): SlackVerdict => ({ ok: false, status, body: { error } });

/** The Slack workspace that sent the form: `team_id` (slash command) or the payload's `team.id` (interaction). */
function teamIdOf(form: URLSearchParams): { ok: true; teamId: string | undefined } | { ok: false } {
  const teamId = form.get('team_id') ?? undefined;
  const rawPayload = form.get('payload');
  if (teamId || rawPayload === null) return { ok: true, teamId };
  try {
    const payload = JSON.parse(rawPayload) as Record<string, unknown>;
    const team = payload?.team as Record<string, unknown> | undefined;
    return { ok: true, teamId: (team?.id as string | undefined) ?? (payload?.team_id as string | undefined) };
  } catch (error) {
    logger.error('[Slack Verification] Failed to parse interactive payload', {
      error,
      payloadPreview: rawPayload.slice(0, 100),
    });
    return { ok: false };
  }
}

/**
 * Checks Slack's signature (`X-Slack-Signature`: HMAC-SHA256 of `v0:<timestamp>:<body>` with the
 * team's signing secret) over the body exactly as sent, and refuses a request older than 5
 * minutes (replay). `form` is that body parsed, read only for the team id.
 */
export function verifySlackRequest(headers: Readonly<IncomingHttpHeaders>, rawBody: string, form: URLSearchParams): SlackVerdict {
  try {
    const slackSignature = headers['x-slack-signature'];
    const timestamp = headers['x-slack-request-timestamp'];

    const team = teamIdOf(form);
    if (!team.ok) return refuse(400, 'Invalid payload format');
    const { teamId } = team;
    logger.info('[Slack Verification] Incoming request team_id', { team_id: teamId });

    const signingSecret = teamId ? getBotConfigByTeamId(teamId).slackSigningSecret : '';
    if (!signingSecret) {
      logger.error('[Slack Verification] No signing secret found for team', { team_id: teamId });
      return refuse(500, 'Slack verification is not configured.');
    }

    if (typeof slackSignature !== 'string' || typeof timestamp !== 'string' || !slackSignature || !timestamp) {
      logger.warn('[Slack Verification] Missing signature or timestamp headers');
      return refuse(400, 'Missing required headers');
    }

    const currentTime = Math.floor(Date.now() / 1000);
    const requestTime = parseInt(timestamp, 10);
    if (!Number.isFinite(requestTime) || Math.abs(currentTime - requestTime) > 300) {
      logger.warn('[Slack Verification] Request timestamp too old', {
        currentTime,
        requestTime,
        diff: currentTime - requestTime,
      });
      return refuse(400, 'Request timestamp is too old');
    }

    const sigBasestring = `v0:${timestamp}:${rawBody}`;
    const expected = 'v0=' + crypto.createHmac('sha256', signingSecret).update(sigBasestring, 'utf8').digest('hex');
    const expectedBuf = Buffer.from(expected, 'utf8');
    const receivedBuf = Buffer.from(slackSignature, 'utf8');
    const isValid = expectedBuf.length === receivedBuf.length && crypto.timingSafeEqual(expectedBuf, receivedBuf);

    if (!isValid) {
      logger.warn('[Slack Verification] Invalid signature for team', { team_id: teamId });
      return refuse(401, 'Invalid signature');
    }

    logger.debug('[Slack Verification] Request verified successfully');
    return { ok: true };
  } catch (error) {
    logger.error('[Slack Verification] Error during verification', {
      error: error instanceof Error ? error.message : 'Unknown error',
      stack: error instanceof Error ? error.stack : undefined,
    });
    return refuse(500, 'Verification error');
  }
}
