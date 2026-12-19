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
 * client of `caller` (its session's registered transit key), only under `workspaceId`'s keys.
 */
export async function transformPayloadForClient<T>(payload: T, caller: TransitCaller, workspaceId: string | undefined): Promise<TransitEncryptResult<T>> {
  return getEncryptionProvider().transformResponse(payload, caller, workspaceId);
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
 * orchestrator writes documents it cannot read. Only `workspaceId`'s keys are opened (the
 * workspace the document is written under). A document without storage ciphertext is
 * returned as it is, without a call. Without VESPA_GATEWAY_TRANSIT_KEY_VERSION such a document
 * is refused, unless `required` is false (the Vespa workers' writes, which then go as before).
 */
export async function sealForVespaGateway<T>(
  doc: T,
  { workspaceId, required = true }: { workspaceId: string | undefined; required?: boolean },
): Promise<T> {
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
  const { body } = await getEncryptionProvider().transformResponse(doc, gateway, workspaceId);
  return body;
}

/** Transit ciphertext (`ENC:v1|tk-<version>|…`). */
const TRANSIT_CIPHERTEXT_PREFIX = 'ENC:v1|tk-';
/** The rule of the encryption service's `vespa-gateway` manifest that turns the gateway's twins into workspace-DEK ciphertext. */
const GATEWAY_TWINS_OPERATION = 'vespaGateway.twins';
const GATEWAY_TWINS_RULE_PATH = '/internal/vespa-gateway/twins';
/** Values per transform-request call: the service parses at most 10 MB per body, and a file can have thousands of chunks. */
const GATEWAY_TWINS_BATCH = 500;

/** `value` with every string in it, at any depth, passed through `replace`. */
function mapStrings(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === 'string') {
    return replace(value);
  }
  if (Array.isArray(value)) {
    return value.map(item => mapStrings(item, replace));
  }
  if (value && typeof value === 'object') {
    const mapped: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      mapped[key] = mapStrings(item, replace);
    }
    return mapped;
  }
  return value;
}

/** The transit values in `fields`, in the order mapStrings visits them. */
function transitValuesIn(fields: unknown): string[] {
  const found: string[] = [];
  function collect(text: string): string {
    if (text.startsWith(TRANSIT_CIPHERTEXT_PREFIX)) {
      found.push(text);
    }
    return text;
  }
  mapStrings(fields, collect);
  return found;
}

/** One batch of the gateway's transit values as workspace-DEK ciphertext, in order. */
async function toWorkspaceDek(values: string[], workspaceId: string, version: number): Promise<string[]> {
  // One top-level field per value: the rule turns every top-level string into workspace-DEK ciphertext.
  const body: Record<string, string> = {};
  values.forEach((value, index) => {
    body[String(index)] = value;
  });
  // A variable, not a literal: the public and private TransformRequestInput differ in `environment`.
  const input = {
    proxyClient: { role: 'vespa-gateway' as const, version },
    method: 'POST',
    path: GATEWAY_TWINS_RULE_PATH,
    operation: GATEWAY_TWINS_OPERATION,
    body,
    environment: config.env === 'production' ? 'production' : 'development',
    entityId: workspaceId,
    entityType: 'WORKSPACE',
  };
  const { body: converted } = await getEncryptionProvider().transformRequest(input);

  const result: string[] = [];
  for (let index = 0; index < values.length; index++) {
    const value = (converted as Record<string, unknown>)[String(index)];
    // Anything else (plaintext, or transit ciphertext left as sent) must never reach Vespa.
    if (typeof value !== 'string' || !SERVER_CIPHERTEXT_PATTERN.test(value)) {
      throw new Error(
        'The encryption service did not return workspace-DEK ciphertext for the Vespa gateway twins: is the vespa-gateway manifest (rule vespaGateway.twins) active in CLIENT_MANIFEST_VERSIONS?',
      );
    }
    result.push(value);
  }
  return result;
}

/**
 * A document as the Vespa gateway built it, with its `_enc` twins turned into workspace-DEK ciphertext. The gateway
 * has no access to the encryption service: it seals each twin to the service's transit key (`ENC:v1|tk-…`), and the
 * service re-encrypts them here under the workspace's key, so the twins are stored as every other encrypted column is
 * and neither this process nor the gateway's caller ever holds their plaintext. A document without transit values
 * is returned as it is, without a call.
 */
export async function gatewayTwinsToDek<T>(fields: T, workspaceId: string | undefined): Promise<T> {
  const sealed = transitValuesIn(fields);
  if (sealed.length === 0) {
    return fields;
  }
  const version = config.vespa.gatewayTransitKeyVersion;
  if (!version) {
    throw new Error('VESPA_GATEWAY_TRANSIT_KEY_VERSION is not set, so the Vespa gateway twins cannot be stored');
  }
  if (!workspaceId) {
    throw new Error("The Vespa gateway twins need the document's workspace to be stored");
  }

  const converted: string[] = [];
  for (let start = 0; start < sealed.length; start += GATEWAY_TWINS_BATCH) {
    const batch = sealed.slice(start, start + GATEWAY_TWINS_BATCH);
    const batchConverted = await toWorkspaceDek(batch, workspaceId, version);
    converted.push(...batchConverted);
  }

  let next = 0;
  function replace(text: string): string {
    if (!text.startsWith(TRANSIT_CIPHERTEXT_PREFIX)) {
      return text;
    }
    const value = converted[next];
    next++;
    return value;
  }
  return mapStrings(fields, replace) as T;
}
