/**
 * Slack authenticator - checks the request's Slack signature (auth/core/external/slack.ts), then which events become tickets
 *
 * Authentication process:
 * 1. Extracts signing secret from encrypted credentials stored in database
 * 2. Validates x-slack-signature and x-slack-request-timestamp headers
 * 3. Checks timestamp is within 5 minutes (prevents replay attacks)
 * 4. Stringifies body with canonical JSON for signature verification
 * 5. Computes HMAC-SHA256: v0:timestamp:body using signing secret
 * 6. Compares computed signature with Slack's signature (timing-safe)
 *
 * Required credentials format: {"signingSecret": "your_slack_signing_secret"}
 * The signing secret is obtained from Slack App's "Basic Information" page
 */

import { verifySlackSignature } from '@/auth/core/external/slack';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { SlackDeskTriggerMode } from '@xyne/shared';
import { BaseAuthenticator } from '../../core/baseAuthenticator';
import { AuthResult } from '../../core/types';
import { ExternalSourceRepository } from '../../../database/repositories/externalSourceRepository';
import { ExternalMessageRepository } from '../../../database/repositories/externalMessageRepository';
import { DESK_SOURCE_PREFIXES } from '../../core/deskSources';
import { SlackWebhookPayload, SlackEventType } from './types';

export class SlackAuthenticator extends BaseAuthenticator {
  private readonly supportedEventTypes = new Set<SlackEventType>([
    SlackEventType.MESSAGE,
    SlackEventType.APP_MENTION,
  ]);
  private readonly rejectedSubtypes = new Set<string>([
    'message_deleted',
    'channel_join',
    'channel_leave',
    'channel_topic',
    'channel_purpose',
  ]);

  private externalSourceRepo = new ExternalSourceRepository();
  private externalMessageRepo = new ExternalMessageRepository();

  async authenticate(
    rawBody: string,
    headers: Record<string, string | string[]>,
    credentialsJson: string,
    sourceName: string
  ): Promise<AuthResult> {
    try {
      const payload = JSON.parse(rawBody) as SlackWebhookPayload;
      const credentials = this.parseCredentials(credentialsJson);

      const botResult = this.validateBotSource(payload, credentials.whiteListedBots);
      if (botResult) {
        return botResult;
      }

      if (!verifySlackSignature(rawBody, headers, credentials.signingSecret)) {
        return { authenticated: false };
      }

      const supportedEventResult = this.validateEventShape(payload);
      if (!supportedEventResult.supported) {
        return supportedEventResult.result;
      }

      if (await this.isOrphanThreadMessage(payload, sourceName)) {
        return {
          authenticated: true,
          skipProcessing: true,
          reason: 'orphan_thread_message',
        };
      }

      return { authenticated: true };
    } catch (error) {
      // Fail closed — but log, or a credential/config outage is
      // indistinguishable from a forged request.
      logger.error('slack_webhook_auth_failed', { error });
      return { authenticated: false };
    }
  }

  private async isOrphanThreadMessage(
    payload: SlackWebhookPayload,
    sourceName: string
  ): Promise<boolean> {
    const event = payload?.event;
    if (!event?.thread_ts || event.thread_ts === event.ts) {
      return false;
    }
    if (!sourceName) {
      return false;
    }
    const source = await this.externalSourceRepo.findByName(sourceName);
    if (!source) {
      return false;
    }
    // MENTION_ONLY desks: SlackDeskFlow decides (a mid-thread @mention backfills the thread).
    if (sourceName.startsWith(DESK_SOURCE_PREFIXES.SLACK) && source.channelId) {
      const pref = await db.emailChannelPreference.findUnique({
        where: { channelId: source.channelId },
        select: { slackDeskTriggerMode: true },
      });
      if (pref?.slackDeskTriggerMode === SlackDeskTriggerMode.MENTION_ONLY) {
        return false;
      }
    }
    const threadAnchor = await this.externalMessageRepo.findByThreadId(source.id, event.thread_ts);
    return !threadAnchor;
  }

  private validateEventShape(
    payload: SlackWebhookPayload
  ): { supported: true } | { supported: false; result: AuthResult } {
    const event = payload?.event;
    if (!event) {
      return { supported: false, result: this.skip('missing_event') };
    }

    if (!this.supportedEventTypes.has(event.type as SlackEventType)) {
      return {
        supported: false,
        result: this.skip(`unsupported_event_type:${event.type}`),
      };
    }

    if (event.subtype && this.rejectedSubtypes.has(event.subtype)) {
      return {
        supported: false,
        result: this.skip(`unsupported_subtype:${event.subtype}`),
      };
    }

    // For message_changed events, check the nested message object
    const actualMessage = event.subtype === 'message_changed' && event.message
      ? event.message
      : event;

    // Message must have either text or files
    const hasText = !!actualMessage.text?.trim();
    const hasFiles = !!actualMessage.files && actualMessage.files.length > 0;

    if (!hasText && !hasFiles) {
      return { supported: false, result: this.skip('empty_text_and_no_files') };
    }

    if (!actualMessage.user && !actualMessage.bot_id) {
      return { supported: false, result: this.skip('missing_author') };
    }

    return { supported: true };
  }



  private validateBotSource(
    payload: SlackWebhookPayload,
    whitelist: string[] = []
  ): AuthResult | null {
    const event = payload?.event;
    if (event?.bot_id && Array.isArray(whitelist) && !whitelist.includes(event.bot_id)) {
      return this.skip('bot_not_whitelisted');
    }

    return null;
  }

  private parseCredentials(credentialsJson: string): {
    signingSecret?: string;
    whiteListedBots?: string[];
  } {
    if (!credentialsJson) {
      return {};
    }

    try {
      return JSON.parse(credentialsJson);
    } catch {
      return {};
    }
  }




  private skip(reason: string): AuthResult {
    return {
      authenticated: true,
      skipProcessing: true,
      reason,
    };
  }
}
