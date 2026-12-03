import { config } from '@/config/env';
import { logger } from '@/utils/logger';

/** Longer than the 10 s the seal gives Gmail (SEND_TIMEOUT_SECS), so the proxy always answers first. */
const DELIVER_TIMEOUT_MS = 20_000;

/**
 * Delivers a transit key code email the encryption service sealed to the egress transit proxy:
 * `POST <egress>/deliver { sealed }`. The seal holds the whole Gmail request (address, text with
 * the code, access token); only the proxy can open it, so this service forwards a code it never
 * sees. The proxy answers `{ status }` with Gmail's own status (its body comes back encrypted).
 *
 * `skipped`: nothing was sealed (the encryption service has no mail configured, development only).
 */
export async function deliverSealedEmail(sealed: string | undefined): Promise<'sent' | 'skipped' | 'failed'> {
  if (!sealed) return 'skipped';
  const egressUrl = config.internal.transitProxyEgressUrl;
  if (!egressUrl) {
    logger.error('Transit key code email not sent: TRANSIT_PROXY_EGRESS_URL is not set');
    return 'failed';
  }
  try {
    const response = await fetch(`${egressUrl}/deliver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sealed }),
      redirect: 'manual',
      signal: AbortSignal.timeout(DELIVER_TIMEOUT_MS),
    });
    if (!response.ok) {
      // The proxy's own errors are short reasons, never the request.
      const detail = (await response.text().catch(() => '')).slice(0, 200);
      logger.error('Transit key code email refused by the egress proxy', { status: response.status, detail });
      return 'failed';
    }
    const { status } = (await response.json()) as { status?: unknown };
    if (typeof status !== 'number' || status < 200 || status >= 300) {
      logger.error('Transit key code email rejected by the mail provider', { status });
      return 'failed';
    }
    return 'sent';
  } catch (error) {
    logger.error('Transit key code email delivery failed', { error: error instanceof Error ? error.message : String(error) });
    return 'failed';
  }
}
