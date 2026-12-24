import { google } from 'googleapis';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import { BaseEmailService, EmailResult, SendEmailParams } from '../base-email-service';
import { buildGmailRaw, hasStoredMailFile, sendUnreadableGmailRaw } from '../unreadableMail';

// Timeout for token refresh and send, so failures don't hang the request.
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Sends mail via the Gmail API instead of SMTP. SMTP requires the full-mailbox
 * scope (mail.google.com); the API works with the send-only gmail.send scope.
 *
 * Every message goes out through the egress gateway when it is on (sendUnreadableGmailRaw); only the
 * platform account's own token refresh stays direct (its refresh token is this service's config).
 */
export class GoogleEmailService extends BaseEmailService {
  private oauth2Client: InstanceType<typeof google.auth.OAuth2> | null = null;
  private isConfigured: boolean = false;

  constructor() {
    super();
    this.initializeClient();
  }

  private initializeClient(): void {
    const { clientId, clientSecret, refreshToken, fromEmail, proxyUrl } = config.email;

    if (!clientId || !clientSecret || !refreshToken || !fromEmail) {
      logger.warn(
        '[GoogleEmailService] Not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ' +
          'GOOGLE_REFRESH_TOKEN, and EMAIL_FROM env vars.',
      );
      logger.warn('[GoogleEmailService] Emails will be logged but not sent.');
      this.isConfigured = false;
      return;
    }

    try {
      // Applied to the token refresh (the send goes through sendExternal).
      const httpOptions = {
        timeout: REQUEST_TIMEOUT_MS,
        ...(proxyUrl ? { proxy: proxyUrl } : {}),
      };

      this.oauth2Client = new google.auth.OAuth2({
        clientId,
        clientSecret,
        transporterOptions: httpOptions,
      });
      this.oauth2Client.setCredentials({ refresh_token: refreshToken });

      this.isConfigured = true;
      logger.info(
        `[GoogleEmailService] Configured to send via Gmail API from: ${fromEmail}${proxyUrl ? ' (via proxy)' : ''}`,
      );
    } catch (error) {
      logger.error('[GoogleEmailService] Failed to initialize Gmail client:', error);
      this.isConfigured = false;
    }
  }

  /** Checks the refresh token still works (gmail.send can't call read endpoints like getProfile). */
  async verifyConnection(): Promise<boolean> {
    if (!this.oauth2Client || !this.isConfigured) {
      return false;
    }
    try {
      const { token } = await this.oauth2Client.getAccessToken();
      if (!token) throw new Error('No access token returned');
      logger.info('[GoogleEmailService] Connection verified');
      return true;
    } catch (error) {
      logger.error('[GoogleEmailService] Connection verification failed:', error);
      return false;
    }
  }

  async sendEmail(params: SendEmailParams): Promise<EmailResult> {
    const { to, subject, html, text, replyTo, attachments } = params;
    const fromEmail = config.email.fromEmail;
    const fromName = config.email.fromName || 'Xyne Spaces';
    const from = `"${fromName}" <${fromEmail}>`;
    const toHeader = Array.isArray(to) ? to.join(', ') : to;

    if (!this.isConfigured || !this.oauth2Client) {
      logger.info('[GoogleEmailService] ==================== EMAIL (NOT SENT - NOT CONFIGURED) ====================');
      logger.info(`[GoogleEmailService] To: ${toHeader}`);
      logger.info('[GoogleEmailService] =====================================================================================');
      return { success: false, error: 'Email service not configured' };
    }

    try {
      const raw = await buildGmailRaw(
        {
          from,
          to: Array.isArray(to) ? to : [to],
          subject,
          html,
          ...(text && { text }),
          ...(replyTo && { replyTo }),
          ...(attachments?.length && {
            attachments: attachments.map((a) => ({
              name: a.filename,
              contentType: a.contentType ?? 'application/octet-stream',
              content: a.content,
            })),
          }),
        },
        params.workspaceId,
      );

      // Through the egress gateway (sealed text inside goes out as one whole value); the answer's
      // id is read as a fact.
      const token = (await this.oauth2Client?.getAccessToken())?.token;
      if (!token) throw new Error('No access token returned');
      const messageId = (await sendUnreadableGmailRaw({ raw, accessToken: token, workspaceId: params.workspaceId, fileRequest: hasStoredMailFile(attachments) })).id;

      logger.info(`[GoogleEmailService] Email sent: ${messageId}`);
      return { success: true, messageId };
    } catch (error) {
      const message = describeGoogleError(error);
      logger.error(`[GoogleEmailService] Failed to send email: ${message}`, error);
      return { success: false, error: message };
    }
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Extracts Google's error detail, e.g. "403 Request had insufficient authentication scopes." */
function describeGoogleError(error: unknown): string {
  const err = error as {
    message?: string;
    response?: { status?: number; data?: { error?: string | { message?: string }; error_description?: string } };
  };
  const data = err?.response?.data;
  const status = err?.response?.status;
  if (data) {
    if (typeof data.error === 'string') {
      return `${data.error}${data.error_description ? `: ${data.error_description}` : ''}`;
    }
    if (data.error?.message) {
      return `${status ?? ''} ${data.error.message}`.trim();
    }
  }
  return err?.message || 'Unknown error';
}
