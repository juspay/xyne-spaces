import { config } from '@/config/env';
import { decrypt } from '@/services/encryptionService';
import type { MailReplyResult } from '@/integrations/core/baseMailReplySender';
import { mockDeskMailService, type CaptureDeskMailInput } from '@/services/mockDeskMailService';

export function buildMockDeskCredentials(payload: Record<string, unknown>): Record<string, unknown> {
  return {
    mock: true,
    accessToken: 'mock-access-token',
    refreshToken: 'mock-refresh-token',
    ...payload,
  };
}

/**
 * Mock Desk outbound short-circuit, shared by the reply and compose paths in
 * emailController. When the resolved source carries mock credentials AND the
 * test API is on (config.testRoutesEnabled), the mail is captured into the
 * in-memory mock mailbox instead of being dispatched to a provider whose
 * credentials are fabricated.
 *
 * Returns undefined when the caller should fall through to the real provider, so
 * both call sites stay a single branch instead of two drifting copies.
 */
export function captureMockDeskSentMail(
  encryptedCredentials: string | null | undefined,
  input: CaptureDeskMailInput
): MailReplyResult | undefined {
  if (!config.testRoutesEnabled) return undefined;
  if (!parseMockDeskCredentials(encryptedCredentials).isMock) return undefined;

  const captured = mockDeskMailService.captureSentMail(input);
  return { threadId: captured.threadId, messageId: captured.messageId };
}

// Mock Slack bot token. The real slack-desk channel create flow copies only
// signingSecret/botOauthToken into the channel source (dropping `mock: true`),
// so this token is how a channel-level mock Slack source is recognised.
export const MOCK_SLACK_BOT_OAUTH_TOKEN = 'xoxb-mock-token';

export function parseMockDeskCredentials(
  encryptedCredentials: string | null | undefined
): { isMock: boolean; error?: Error } {
  if (!encryptedCredentials) return { isMock: false };

  try {
    const credentials = JSON.parse(decrypt(encryptedCredentials)) as {
      mock?: unknown;
      botOauthToken?: unknown;
    };
    return {
      isMock:
        credentials.mock === true || credentials.botOauthToken === MOCK_SLACK_BOT_OAUTH_TOKEN,
    };
  } catch (error) {
    return { isMock: false, error: error instanceof Error ? error : new Error(String(error)) };
  }
}
