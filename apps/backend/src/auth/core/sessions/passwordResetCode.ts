import crypto from 'crypto';
import { config } from '@/config/env';
import { keysMatch } from '@/auth/core/secrets';

/** Redis keeps only this keyed hash of a reset code, never the code: a 6-digit code's plain hash is guessed at once. */
export const resetCodeHash = (email: string, code: string): string =>
  crypto.createHmac('sha256', config.jwt.secret).update(`pwdreset:${email}:${code}`).digest('hex');

/** Whether `presented` is the code whose hash is `expectedHash`, compared in constant time. */
export const resetCodeMatches = (email: string, expectedHash: unknown, presented: unknown): boolean => {
  if (typeof expectedHash !== 'string' || typeof presented !== 'string') return false;
  return keysMatch(expectedHash, resetCodeHash(email, presented));
};
