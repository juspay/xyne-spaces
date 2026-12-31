import crypto from 'crypto';
import { BaseAuthenticator } from '@/integrations/core/baseAuthenticator';
import type { AuthResult } from '@/integrations/core/types';

/** The payload of a Meta `signed_request` (base64url HMAC-SHA256 with the app secret, then the payload), or null. */
export function verifyMetaSignedRequest(signedRequest: string, appSecret: string): { user_id?: string } | null {
  const parts = signedRequest.split('.');
  if (parts.length !== 2) return null;
  const [sigB64, payloadB64] = parts as [string, string];
  const expected = crypto.createHmac('sha256', appSecret).update(payloadB64).digest('base64url');
  const expectedBuf = Buffer.from(expected, 'base64url');
  const sigBuf = Buffer.from(sigB64, 'base64url');
  if (expectedBuf.length !== sigBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, sigBuf)) return null;
  try {
    return JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      user_id?: string;
    };
  } catch {
    return null;
  }
}

/** Whether a Meta webhook's `x-hub-signature-256` (`sha256=<hex HMAC of the raw body>`) is the app secret's. */
export function verifyMetaWebhookSignature(rawBody: string, signature: string, appSecret: string): boolean {
  if (!signature.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const received = signature.slice('sha256='.length);
  const expectedBuf = Buffer.from(expected);
  const receivedBuf = Buffer.from(received);
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/** Verifies Meta's x-hub-signature-256 header; each provider supplies the app secret that signs its webhooks. */
export class MetaWebhookAuthenticator extends BaseAuthenticator {
  constructor(private readonly resolveAppSecret: () => string | undefined) {
    super();
  }

  async authenticate(
    rawBody: string,
    headers: Record<string, string | string[]>,
  ): Promise<AuthResult> {
    const sigHeader = headers['x-hub-signature-256'];
    const signature = Array.isArray(sigHeader) ? (sigHeader[0] ?? '') : (sigHeader ?? '');
    const appSecret = this.resolveAppSecret();

    if (!appSecret) {
      return { authenticated: false, reason: 'META_APP_SECRET not configured' };
    }

    if (!signature) {
      return { authenticated: false, reason: 'Missing x-hub-signature-256 header' };
    }

    if (!verifyMetaWebhookSignature(rawBody, signature, appSecret)) {
      return { authenticated: false, reason: 'Invalid webhook signature' };
    }

    return { authenticated: true };
  }
}
