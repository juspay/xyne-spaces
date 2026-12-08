// Every setting comes from the environment (see ../.env.example).
import { format } from 'node:util';

const env = (key: string, fallback = ''): string => process.env[key] || fallback;

export const CFG = {
  port: Number(env('CONTROL_PORT', '7700')),
  host: env('CONTROL_HOST', '127.0.0.1'),
  // Spaces' public keys `{ "<kid>": "<SPKI PEM>" }` (its CLAW_DELEGATION_PRIVATE_KEY): the control
  // API accepts only requests carrying Spaces' service assertion (./auth.ts).
  spacesPublicKeys: env('SPACES_PUBLIC_KEYS'),
  mingHost: env('MING_HOST'),                        // the Ming server, host:port with no scheme
  mingModel: env('MING_MODEL', 'Ming-3.0-audio-flash-NVFP4'),
  voice: env('MING_VOICE') || null,
  silenceMs: Number(env('SILENCE_MS', '900')),       // a pause this long ends a turn
  maxQuestionMs: Number(env('MAX_QUESTION_MS', '30000')),
  // The colleague's pinned transit key, for calls keyed by the encryption service (./keys.ts).
  transitClientKeyFile: env('COLLEAGUE_TRANSIT_CLIENT_KEY_FILE'),
  transitClientKey: env('COLLEAGUE_TRANSIT_CLIENT_KEY'),
  transitServerKeys: env('COLLEAGUE_TRANSIT_SERVER_KEYS'),
};

// Newlines are removed, so text from outside (requests, the call) can't forge log lines.
export const log = (...args: unknown[]): void =>
  console.log(`${new Date().toISOString().slice(11, 23)} ${format(...args).replace(/[\r\n]/g, '')}`);
