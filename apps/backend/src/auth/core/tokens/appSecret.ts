/**
 * An app's signing secret (`apps.signingSecret`, sealed under the app's workspace): everything Xyne
 * does with it. Where the egress gateway is on, the encryption service opens it and answers, and this
 * process never holds it. With the gateway and encryption both off (local, the public build) it is
 * stored under ENCRYPTION_KEY and used here. As sendLivekit: with encryption on and no gateway, it fails.
 */
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { openForEgress, openForEncryptionService, type UnreadableString } from '@xyne/spec';
import { config } from '@/config/env';
import { decrypt } from '@/services/encryptionService';
import { signAppRequest } from '@/auth/core/tokens/webhookRequestSigner';
import { isEgressGatewayOn } from '@/services/encryption/egress';
import { getEncryptionProvider } from '@/services/encryption/provider';
import type { AppSecretOperation } from '@/services/encryption/types';
import { verifyHs256 } from '@/auth/core/verify';

/** An app row's secret, and the workspace whose key it is under (the app's own). */
export type AppSecret = { signingSecret: UnreadableString; workspaceId: string };

/** A webhook target's secret: sealed, opened by the encryption service inside its seal. */
export function webhookSecret(app: AppSecret): { signingSecret: string; secretWorkspaceId: string } {
  return { signingSecret: openForEgress(app.signingSecret), secretWorkspaceId: app.workspaceId };
}

/** The plain secret, only where the encryption service and its gateway are off. */
function localSecret(app: AppSecret): string {
  if (config.enc.enableDbEncryption) throw new Error('App signing needs TRANSIT_PROXY_EGRESS_URL when encryption is on');
  return decrypt(openForEncryptionService(app.signingSecret));
}

const hmac = (secret: string, payload: string): string => crypto.createHmac('sha256', secret).update(payload).digest('hex');

function ask(app: AppSecret, operation: AppSecretOperation, body = '') {
  return getEncryptionProvider().answerAppSecret({
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
    target: { type: 'app-secret', ...operation, secret: openForEgress(app.signingSecret), secretWorkspaceId: app.workspaceId },
    body,
  });
}

/** `X-Xyne-Signature` over `body`, a JSON object's text exactly as it is sent. */
export async function signForApp(app: AppSecret, body: string): Promise<string> {
  if (!isEgressGatewayOn()) return hmac(localSecret(app), body);
  const { signature } = await ask(app, { operation: 'sign-webhook' }, body);
  if (!signature) throw new Error('The encryption service signed nothing');
  return signature;
}

export type AppRequestToSign = {
  method: string;
  host: string;
  pathWithQuery: string;
  installedAppId: string;
  channelId: string;
  bodyHash: string;
};

/** The timestamp and signature of a signed app request (webhookRequestSigner). */
export async function signAppFetch(app: AppSecret, request: AppRequestToSign): Promise<{ timestamp: number; signature: string }> {
  if (!isEgressGatewayOn()) return signAppRequest({ ...request, signingSecret: localSecret(app) });
  const { timestamp, signature } = await ask(app, { operation: 'sign-request', ...request });
  if (!timestamp || !signature) throw new Error('The encryption service signed nothing');
  return { timestamp, signature };
}

/** The app's install token (HS256, no expiry). */
export async function createAppToken(app: AppSecret, claims: { appId: string; userId: string }): Promise<string> {
  if (!isEgressGatewayOn()) return jwt.sign(claims, localSecret(app), { noTimestamp: true });
  const { token } = await ask(app, { operation: 'sign-token', ...claims });
  if (!token) throw new Error('The encryption service signed no token');
  return token;
}

/** The claims of a token the app's secret signed (HS256 only), else null. */
export async function verifyAppToken(app: AppSecret, token: string): Promise<unknown> {
  if (isEgressGatewayOn()) return (await ask(app, { operation: 'verify-token', token })).payload ?? null;
  const secret = localSecret(app);
  try {
    return verifyHs256(token, secret);
  } catch {
    return null;
  }
}
