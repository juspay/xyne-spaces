import crypto from 'crypto';
import { redisService } from '@/services/redisService';

/**
 * How the Xyne Oats app signs in: OAuth 2.0 for native apps (RFC 8252) with PKCE (RFC 7636).
 *
 * 1. The app opens `authorize` in the browser with a loopback callback and a code challenge.
 * 2. The user, signed in to Spaces, lets it in on the consent page.
 * 3. The browser goes back to the app with a one-use code, which the app trades, with the
 *    verifier only it knows, for a session (sdkSsoService.startRefreshSession).
 *
 * Both steps live in Redis: a request for five minutes, a code for one.
 */

export const OATS_CLIENT_ID = 'xyne-oats';
const REQUEST_TTL_SECONDS = 300;
const CODE_TTL_SECONDS = 60;
const REQUEST_KEY = 'oats:signin:request:';
const CODE_KEY = 'oats:signin:code:';
const CALLBACK_PATH = '/oauth/callback';
/** A SHA-256 as base64url. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

const TAKE_LUA = `
  local value = redis.call('GET', KEYS[1])
  if value then redis.call('DEL', KEYS[1]) end
  return value
`;

/** What `authorize` was asked, as far as it was understood. */
export interface SignInAsk {
  redirectUri: string;
  codeChallenge: string;
  state: string;
  deviceName: string | null;
}

export interface SignInRequest extends SignInAsk {
  ip: string | null;
  createdAt: number;
}

interface SignInGrant {
  redirectUri: string;
  codeChallenge: string;
  deviceName: string | null;
  userId: string;
  workspaceId: string;
}

export interface SignedInUser {
  userId: string;
  workspaceId: string;
  deviceName: string | null;
}

/** The app listens on its own machine, on a port it picks: nothing else may get the code. */
function isLoopbackCallback(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  return (
    url.protocol === 'http:' &&
    url.hostname === '127.0.0.1' &&
    url.port !== '' &&
    url.pathname === CALLBACK_PATH &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password
  );
}

const textOf = (value: unknown, max: number): string => (typeof value === 'string' && value.length <= max ? value : '');

/** The request in the query of `authorize`, or what is wrong with it. */
export function readSignInAsk(query: Record<string, unknown>): SignInAsk | { problem: string } {
  const redirectUri = textOf(query.redirect_uri, 200);
  const codeChallenge = textOf(query.code_challenge, 100);
  const state = textOf(query.state, 500);
  if (query.client_id !== OATS_CLIENT_ID) return { problem: 'This app is not one that can sign in here.' };
  if (!isLoopbackCallback(redirectUri)) return { problem: 'The app asked to be answered at an address that is not its own.' };
  if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !CHALLENGE.test(codeChallenge) || !state) {
    return { problem: 'The app sent an incomplete sign-in request.' };
  }
  const deviceName = textOf(query.device_name, 500).replace(/\p{C}/gu, '').trim().slice(0, 100);
  return { redirectUri, codeChallenge, state, deviceName: deviceName || null };
}

const newSecret = (): string => crypto.randomBytes(32).toString('base64url');
const sha256 = (value: string, encoding: 'hex' | 'base64url'): string => crypto.createHash('sha256').update(value).digest(encoding);

const read = <T>(raw: unknown): T | null => {
  try {
    return typeof raw === 'string' ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};
const take = async <T>(key: string): Promise<T | null> => read<T>(await redisService.getClient().eval(TAKE_LUA, 1, key));

function callbackWith(request: SignInRequest, answer: Record<string, string>): string {
  const url = new URL(request.redirectUri);
  for (const [name, value] of Object.entries({ ...answer, state: request.state })) url.searchParams.set(name, value);
  return url.toString();
}

/** Keeps a request until its user decides. Answers its id. */
export async function startSignIn(ask: SignInAsk, ip: string | null): Promise<string> {
  const id = newSecret();
  const request: SignInRequest = { ...ask, ip, createdAt: Date.now() };
  await redisService.set(`${REQUEST_KEY}${id}`, JSON.stringify(request), REQUEST_TTL_SECONDS);
  return id;
}

export async function pendingSignIn(id: string): Promise<SignInRequest | null> {
  return read<SignInRequest>(await redisService.get(`${REQUEST_KEY}${id}`));
}

/**
 * Decides a request, once. Answers the app's callback with a code for `user`, or with
 * `access_denied` when there is none; null when the request is gone.
 */
export async function decideSignIn(id: string, user: { userId: string; workspaceId: string } | null): Promise<string | null> {
  const request = await take<SignInRequest>(`${REQUEST_KEY}${id}`);
  if (!request) return null;
  if (!user) return callbackWith(request, { error: 'access_denied' });
  const code = newSecret();
  const { redirectUri, codeChallenge, deviceName } = request;
  const grant: SignInGrant = { redirectUri, codeChallenge, deviceName, ...user };
  await redisService.set(`${CODE_KEY}${sha256(code, 'hex')}`, JSON.stringify(grant), CODE_TTL_SECONDS);
  return callbackWith(request, { code });
}

/**
 * Who a code signs in, when it comes from the app that asked for it. A code is spent by the first
 * try, right or wrong.
 */
export async function redeemCode(given: { code: string; verifier: string; redirectUri: string }): Promise<SignedInUser | null> {
  const grant = await take<SignInGrant>(`${CODE_KEY}${sha256(given.code, 'hex')}`);
  if (!grant || grant.redirectUri !== given.redirectUri || !VERIFIER.test(given.verifier)) return null;
  const challenge = Buffer.from(sha256(given.verifier, 'base64url'));
  const expected = Buffer.from(grant.codeChallenge);
  if (challenge.length !== expected.length || !crypto.timingSafeEqual(challenge, expected)) return null;
  return { userId: grant.userId, workspaceId: grant.workspaceId, deviceName: grant.deviceName };
}
