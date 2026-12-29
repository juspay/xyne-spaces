/**
 * LiveKit work done here with a plain API key pair, for an install with no egress gateway and no
 * encryption (local, the test stack, the public build). Only sendLivekit calls it, and never when
 * encryption is on. It signs and checks with the same functions the transformer runs for the encryption
 * service, so what works here is not refused there.
 */
import { livekitToken, livekitWebhook } from '@xyne/transform/utils/livekit';
import { config } from '@/config/env';
import type { LivekitAnswer, LivekitOperation } from '@/services/encryption/types';

export interface LivekitDirectAnswer {
  status: number;
  body: unknown;
}

/** A LiveKit API key pair, as this process holds it: plain, or KMS ciphertext. */
export interface LivekitPair {
  apiKey: string;
  apiSecret: string;
}

/** Where LiveKit's API is: ws:// and wss:// are its signalling URLs, the API is at the same host over http(s). */
export function livekitOrigin(): string {
  return config.livekit.url.replace(/^ws/, 'http').replace(/\/+$/, '');
}

/** Does the operation; `body` is an `api` call's JSON. */
export async function livekitDirect(operation: LivekitOperation, body: string, signal: AbortSignal, { apiKey, apiSecret }: LivekitPair): Promise<LivekitDirectAnswer> {
  const pair = { apiKey, apiSecret, now: Math.floor(Date.now() / 1000) };
  if (operation.type === 'verify-webhook') return { status: 200, body: { signedBodySha256: livekitWebhook(operation.token, pair) } satisfies LivekitAnswer };
  const { token, path } = livekitToken(operation, body, pair);
  return path === undefined ? { status: 200, body: { token } satisfies LivekitAnswer } : callApi(path, token, body, signal);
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
