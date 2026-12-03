import { config } from '@/config/env';
import { getEncryptionProvider } from './provider';
import type { TransitCaller, TransitEncryptResult } from './types';

// Storage ciphertext (`ENC:v1|<dekId>|…`); transit ciphertext (`ENC:v1|tk-…|…`) is excluded.
const SERVER_CIPHERTEXT_PATTERN = /^ENC:v1\|(?!tk-)[^|]+\|/;

/** True when any string in `value` (searched recursively) is storage ciphertext. */
export function containsServerCiphertext(value: unknown): boolean {
  if (typeof value === 'string') return SERVER_CIPHERTEXT_PATTERN.test(value);

  if (Array.isArray(value)) return value.some(containsServerCiphertext);

  if (value && typeof value === 'object') {
    return Object.values(value).some(containsServerCiphertext);
  }

  return false;
}

/**
 * Storage ciphertext in `payload` becomes transit ciphertext for one recipient: the
 * client of `caller` (its session's registered transit key).
 */
export async function transformPayloadForClient<T>(payload: T, caller: TransitCaller): Promise<TransitEncryptResult<T>> {
  return getEncryptionProvider().transformResponse(payload, caller);
}

/**
 * Whether search documents are built behind the encryption service: client encryption is on and the Vespa gateway has
 * a key to open what is built there. Text the indexer would otherwise read (file content, RCA and transcript fields)
 * then reaches it only as ciphertext. Without the gateway key, the Vespa workers index as before.
 */
export function indexesBehindEncryption(): boolean {
  const gatewayHasKey = Boolean(config.vespa.gatewayTransitKeyVersion);
  return config.enc.apiClientEncryptionEnabled && gatewayHasKey;
}

/**
 * Storage ciphertext in an index document becomes transit ciphertext for the Vespa encryption
 * gateway's pinned key, which opens it before hashing: with client encryption on, the indexing
 * orchestrator writes documents it cannot read. A document without storage ciphertext is
 * returned as it is, without a call. Without VESPA_GATEWAY_TRANSIT_KEY_VERSION such a document
 * is refused, unless `required` is false (the Vespa workers' writes, which then go as before).
 */
export async function sealForVespaGateway<T>(doc: T, { required = true }: { required?: boolean } = {}): Promise<T> {
  if (!containsServerCiphertext(doc)) {
    return doc;
  }
  const version = config.vespa.gatewayTransitKeyVersion;
  if (!version) {
    if (!required) {
      return doc;
    }
    throw new Error('VESPA_GATEWAY_TRANSIT_KEY_VERSION is not set, so an encrypted document cannot be indexed');
  }
  const gateway = { proxyClient: { role: 'vespa-gateway' as const, version } };
  const { body } = await getEncryptionProvider().transformResponse(doc, gateway);
  return body;
}
