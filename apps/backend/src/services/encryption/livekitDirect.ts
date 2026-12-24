/**
 * LiveKit work done here with a plain API key pair, for an install with no egress gateway and no
 * encryption (local, the test stack, the public build). Only sendLivekit calls it, and never when
 * encryption is on. What a token may allow is livekitClaims, the same rules the transformer runs for
 * the encryption service, so what works here is not refused there.
 */
import jwt from 'jsonwebtoken';
import { TokenVerifier } from 'livekit-server-sdk';
import { livekitClaims } from '@xyne/transform/utils/livekitClaims';
import { config } from '@/config/env';
import type { LivekitAnswer, LivekitOperation } from '@/services/encryption/types';

export interface LivekitDirectAnswer {
  status: number;
  body: unknown;
}

/** Where LiveKit's API is: ws:// and wss:// are its signalling URLs, the API is at the same host over http(s). */
export function livekitOrigin(): string {
  return config.livekit.url.replace(/^ws/, 'http').replace(/\/+$/, '');
}

/** Does the operation; `body` is an `api` call's JSON. */
export async function livekitDirect(operation: LivekitOperation, body: string, signal: AbortSignal): Promise<LivekitDirectAnswer> {
  if (operation.type === 'verify-webhook') return { status: 200, body: { signedBodySha256: await signedBodySha256(operation.token) } satisfies LivekitAnswer };
  const { claims, ttlSecs, path } = livekitClaims(operation, body);
  const now = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ ...claims, iss: config.livekit.apiKey, nbf: now, exp: now + ttlSecs }, config.livekit.apiSecret, { algorithm: 'HS256', noTimestamp: true });
  return path === undefined ? { status: 200, body: { token } satisfies LivekitAnswer } : callApi(path, token, body, signal);
}

/** The hash of the body LiveKit signed this token for; null when LiveKit did not sign it. */
async function signedBodySha256(token: string): Promise<string | null> {
  try {
    return (await new TokenVerifier(config.livekit.apiKey, config.livekit.apiSecret).verify(token)).sha256 || null;
  } catch {
    return null;
  }
}

async function callApi(path: string, token: string, body: string, signal: AbortSignal): Promise<LivekitDirectAnswer> {
  const response = await fetch(`${livekitOrigin()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body,
    redirect: 'manual',
    signal,
  });
  const text = await response.text();
  try {
    return { status: response.status, body: text ? JSON.parse(text) : null };
  } catch {
    // Not LiveKit's JSON (a proxy's error page): its status is what counts.
    return { status: response.status, body: text };
  }
}
