import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import axios from 'axios';
import { setTransitPlatform } from '@xyne/shared';
import type { TransitCrypto, TransitHttp, TransitResponse } from '@xyne/shared';
import { isMtlsRequestError, mtlsRequestJson } from '../MtlsApiService';
import { isChatV3Enabled } from '@/src/features/chat/v3/flag';
import { isLikelyNetworkErrorFromUnknown } from '@/src/utils/networkConnectivityErrors';
import { RequestTimeoutError } from '../http/request-errors';
import { deleteKeys, getAllKeys, getJson, getString, setJson, USER_ID_KEY } from '../localStorage';

/**
 * React Native has no WebCrypto, so HKDF and AES-GCM run in JS here. The derived AES key is in
 * JS memory; the ECDH private key stays in the Keystore (see transitKeyStores.ts).
 */
const nobleTransitCrypto: TransitCrypto = {
  deriveKey: async (secret, salt, info) => hkdf(sha256, new Uint8Array(secret), salt, info, 32),
  encrypt: async (key, iv, data, aad) => gcm(key as Uint8Array, iv, aad).encrypt(data),
  decrypt: async (key, iv, data, aad) => gcm(key as Uint8Array, iv, aad).decrypt(data),
};

const toResponse = (status: number, data?: unknown): TransitResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
});

/**
 * Chat V3: the setup calls the app cannot start without. The answer each last gave is kept per
 * user, and given again only when the server cannot be reached, so the app opens offline: the
 * device's key pair is the one the server registered for this session, and the sync proxy reads
 * it from the cookie when Zero connects. Any answer from the server, an error too, is used as it
 * is. With Chat V3 off nothing is kept or replayed.
 */
const REPLAYED = new Set(['/transit/config', '/transit/register', '/encryption-manifest']);
const REPLAY_PREFIX = '@lotus_transit_replay:';

/** Kept per signed-in user; none while signed out, with Chat V3 off, or for other calls. */
const replayKey = (path: string, body: unknown): string | null => {
  const userId = REPLAYED.has(path) && isChatV3Enabled() ? getString(USER_ID_KEY) : null;
  return userId
    ? `${REPLAY_PREFIX}${userId}:${path}:${body === undefined ? '' : JSON.stringify(body)}`
    : null;
};

/**
 * No HTTP answer at all: offline, or the server is unreachable. The mTLS client says so with
 * status 0, a timeout, or the native client's connection error; an HTTP error is an answer.
 */
const isNetworkFailure = (error: unknown): boolean =>
  isMtlsRequestError(error)
    ? error.statusCode === 0
    : error instanceof RequestTimeoutError ||
      // Without mTLS the client is axios: no response at all means the server never answered.
      (axios.isAxiosError(error) && error.response === undefined) ||
      isLikelyNetworkErrorFromUnknown(error);

/** Sign-out: every user's kept answers go. */
export function clearTransitReplays(): void {
  deleteKeys(getAllKeys().filter(key => key.startsWith(REPLAY_PREFIX)));
}

/** Transit and manifest calls over the app's mTLS client; the session cookie authenticates them. */
const mobileTransitHttp: TransitHttp = {
  async request(path, { method = 'GET', body } = {}): Promise<TransitResponse> {
    const key = replayKey(path, body);
    try {
      const data = await mtlsRequestJson<unknown>(path, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (key) setJson(key, { data });
      return toResponse(200, data);
    } catch (error) {
      const kept = key && isNetworkFailure(error) ? getJson<{ data: unknown }>(key) : null;
      if (kept) return toResponse(200, kept.data);
      if (isMtlsRequestError(error)) return toResponse(error.statusCode);
      throw error;
    }
  },
};

export function installMobileTransitPlatform(): void {
  setTransitPlatform({ crypto: nobleTransitCrypto, http: mobileTransitHttp });
}
