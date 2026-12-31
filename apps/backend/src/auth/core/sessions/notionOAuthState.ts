import crypto from 'crypto';
import { config } from '@/config/env';
import { keysMatch } from '@/auth/core/secrets';
import type { OAuthState } from '@/api/notion-migration/notion-migration.jobs';

const signingKey = () => config.jwt.secret || config.encryptionKey;

/** The Notion consent's `state`: the base64url JSON of `state` and its HMAC-SHA256. */
export function signState(state: OAuthState): string {
  const body = Buffer.from(JSON.stringify(state)).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', signingKey()).update(body).digest('base64url')}`;
}

/** Anything malformed is just "invalid" — this runs without sign-in, so it must never throw. */
export function verifyState(raw: string): OAuthState | null {
  const [body, mac] = raw.split('.');
  if (!body || !mac) return null;
  if (!keysMatch(crypto.createHmac('sha256', signingKey()).update(body).digest('base64url'), mac)) return null;
  try {
    const state = JSON.parse(Buffer.from(body, 'base64url').toString()) as OAuthState;
    return typeof state.x === 'number' && state.x > Date.now() ? state : null;
  } catch {
    return null;
  }
}
