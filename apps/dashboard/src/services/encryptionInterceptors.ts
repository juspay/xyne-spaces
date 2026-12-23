import { AxiosHeaders, InternalAxiosRequestConfig, AxiosResponse, AxiosError } from 'axios';
import {
  encryptField,
  decryptTransitFields,
  getClientManifest,
  refetchClientManifest,
  CLIENT_MANIFEST_STALE_CODE,
  findRequestRule,
  encryptBodyWithRule,
  ruleSkipsTransform,
  encryptFormDataWithRule,
} from '@xyne/shared';
import type { ClientManifestRule } from '@xyne/shared';
import { getEncryptionState, isEncryptionReady } from '../machines/encryptionMachine';
import { fileEncryptionActive, uploadFileContainer } from './fileEncryptionInterceptors';
import { logger } from '../utils/logger';

/** Per-request state for the stale-manifest retry. */
export type ClientManifestRetryConfig = InternalAxiosRequestConfig & {
  _encManifestRetried?: boolean;
  /** Body as the caller passed it, before encryption, so a retry re-encrypts from plaintext. */
  _encOriginalData?: unknown;
};

/**
 * Recursively encrypt all string fields in an object.
 * Mirrors encryptMutationArgs from shared/src/hooks/useZero.ts
 */
async function encryptObject(obj: unknown): Promise<unknown> {
  if (!isEncryptionReady()) {
    return obj;
  }

  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  if (Array.isArray(obj)) {
    return Promise.all(obj.map(item => encryptObject(item)));
  }

  const keyring = getEncryptionState().keyring!;
  const record = obj as Record<string, unknown>;
  const encrypted: Record<string, unknown> = {};

  for (const [fieldName, value] of Object.entries(record)) {
    if (typeof value === 'string' && value.length > 0) {
      encrypted[fieldName] = await encryptField(value, keyring, fieldName);
    } else if (typeof value === 'object' && value !== null) {
      encrypted[fieldName] = await encryptObject(value);
    } else {
      encrypted[fieldName] = value;
    }
  }

  return encrypted;
}

async function decryptObject(obj: unknown): Promise<unknown> {
  if (!isEncryptionReady()) return obj;
  return decryptTransitFields(obj, getEncryptionState().keyring!);
}

// Routes whose unknown body keys have already been logged, so each warns once.
const loggedUnknownKeyRoutes = new Set<string>();

function warnUnknownKeys(rule: ClientManifestRule, unknownKeys: string[]): void {
  if (unknownKeys.length === 0 || loggedUnknownKeyRoutes.has(rule.value)) return;
  loggedUnknownKeyRoutes.add(rule.value);
  logger.warn('[encryption] Request body has keys missing from the client manifest rule', {
    route: rule.value,
    unknownKeys,
  });
}

function cloneFormData(source: FormData): FormData {
  const clone = new FormData();
  source.forEach((value, key) => clone.append(key, value));
  return clone;
}

/**
 * Encrypt a request body by its manifest rule: only `client: true` fields are encrypted.
 * The caller's body is never mutated (FormData is cloned), so `_encOriginalData` stays
 * plaintext for the stale-manifest retry.
 */
async function encryptWithRule(
  config: ClientManifestRetryConfig,
  rule: ClientManifestRule,
): Promise<void> {
  // Before the skip below: a stale-manifest retry re-encrypts from this, should the server's rule
  // for the route no longer skip.
  if (config._encOriginalData === undefined) {
    config._encOriginalData = config.data;
  }
  // A skipTransform route does not go through the encryption service: its body is sent as it is.
  if (ruleSkipsTransform(rule)) return;
  const keyring = getEncryptionState().keyring!;
  const encrypt = (value: string, fieldName: string) => encryptField(value, keyring, fieldName);

  if (config.data instanceof FormData) {
    const formData = cloneFormData(config.data);
    // Files of the fields the rule encrypts go as transit containers (a route with no rule never gets here).
    const encryptFile = fileEncryptionActive() ? uploadFileContainer : undefined;
    const { unknownKeys } = await encryptFormDataWithRule(formData, rule, encrypt, encryptFile);
    warnUnknownKeys(rule, unknownKeys);
    config.data = formData;
  } else {
    const { body, unknownKeys } = await encryptBodyWithRule(
      config.data as Record<string, unknown>,
      rule,
      encrypt,
    );
    warnUnknownKeys(rule, unknownKeys);
    config.data = body;
  }

  logger.info('[encryption] Encrypted request body by manifest rule', {
    url: config.url,
    method: config.method,
    route: rule.value,
  });
}

/**
 * Axios request interceptor for encrypting request bodies.
 * Applies to POST, PUT, PATCH methods with JSON data.
 */
export async function encryptionRequestInterceptor(
  config: InternalAxiosRequestConfig,
): Promise<InternalAxiosRequestConfig> {
  if (!isEncryptionReady() || !getEncryptionState().apiClientEncryptionEnabled) {
    return config;
  }

  // Only encrypt request bodies for mutating methods
  const method = config.method?.toLowerCase();
  if (!method || !['post', 'put', 'patch', 'delete'].includes(method)) {
    return config;
  }

  const manifest = getClientManifest();

  // Only encrypt request bodies for POST, PUT and PATCH
  if (method === 'delete') {
    return config;
  }

  // Only encrypt JSON content
  if (!config.data || typeof config.data !== 'object') {
    return config;
  }

  // Routes listed in the manifest are encrypted field-by-field from their rule, multipart
  // included. Everything else keeps the behaviour below.
  const rule =
    manifest && !Array.isArray(config.data)
      ? findRequestRule(manifest, method, new URL(config.url ?? '', 'http://localhost').pathname)
      : undefined;
  if (rule) {
    await encryptWithRule(config as ClientManifestRetryConfig, rule);
    return config;
  }

  // Preserve multipart uploads; encrypting FormData as a plain object drops fields/files.
  if (config.data instanceof FormData) {
    return config;
  }

  const retryConfig = config as ClientManifestRetryConfig;
  if (retryConfig._encOriginalData === undefined) {
    retryConfig._encOriginalData = config.data;
  }

  const encryptedData = await encryptObject(config.data);

  if (encryptedData !== config.data) {
    logger.info('[encryption] Encrypted request body', {
      url: config.url,
      method: config.method,
    });
  }

  config.data = encryptedData;

  return config;
}

/**
 * A JSON request body encrypted exactly as `encryptionRequestInterceptor` encrypts an axios
 * request's, for a request that cannot go through axios: an event stream, read with
 * `res.body.getReader()` (apiClient.ts apiFetch). `path` is below BASE_URL, as the manifest matches it.
 */
export async function encryptRequestBody(
  method: string,
  path: string,
  data: unknown,
): Promise<unknown> {
  const config = await encryptionRequestInterceptor({
    method,
    url: path,
    data,
    headers: new AxiosHeaders(),
  });
  return config.data;
}

/**
 * Axios response interceptor for decrypting response bodies.
 * Recursively scans for encrypted fields and decrypts them.
 */
export async function encryptionResponseInterceptor(
  response: AxiosResponse<unknown>,
): Promise<AxiosResponse<unknown>> {
  if (!isEncryptionReady() || !getEncryptionState().apiClientEncryptionEnabled) {
    return response;
  }

  // A Blob/ArrayBuffer response has `typeof === 'object'` but no enumerable
  // own properties, so decryptObject's Object.entries() walk would silently
  // replace it with `{}` instead of leaving it alone — skip binary response
  // types outright rather than only guarding on the value's shape.
  const responseType = response.config.responseType;
  if (responseType === 'blob' || responseType === 'arraybuffer' || responseType === 'stream') {
    return response;
  }

  // Only decrypt JSON responses
  if (!response.data || typeof response.data !== 'object') {
    return response;
  }

  const decryptedData: unknown = await decryptObject(response.data);

  if (decryptedData !== response.data) {
    logger.info('[encryption] Decrypted response body', {
      url: response.config.url,
      status: response.status,
    });
  }

  response.data = decryptedData;

  return response;
}

/**
 * Decrypts the transit-encrypted fields of a JSON response body held as text, for
 * requests made outside axios (the artifact request bridge's raw fetch). Returns the
 * text unchanged when client encryption is off or not ready, the text is not JSON, or
 * nothing in it is encrypted. A field that fails to decrypt leaves the whole body as
 * received, so the caller still gets the response.
 */
export async function decryptResponseText(text: string): Promise<string> {
  if (!isEncryptionReady() || !getEncryptionState().apiClientEncryptionEnabled) {
    return text;
  }
  if (!text.includes('ENC:')) {
    return text;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  if (!parsed || typeof parsed !== 'object') {
    return text;
  }

  try {
    return JSON.stringify(await decryptObject(parsed));
  } catch (error) {
    logger.error('[encryption] Failed to decrypt response text', {
      error: error instanceof Error ? error.message : String(error),
    });
    return text;
  }
}

/**
 * Decrypts the transit ciphertext in a payload that arrived outside axios, over the socket
 * (e.g. an ephemeral message: the backend re-encrypts its stored ciphertext for this tab's
 * transit key, per socket). Returns the payload unchanged when client encryption is off or not
 * ready. Throws when a field cannot be decrypted, so the caller can drop the event instead of
 * showing ciphertext.
 */
export async function decryptSocketPayload<T>(payload: T): Promise<T> {
  if (!isEncryptionReady() || !getEncryptionState().apiClientEncryptionEnabled) {
    return payload;
  }
  return (await decryptObject(payload)) as T;
}

/** Whether a response is the backend's rejection of a write for a stale client manifest (409 ENC_MANIFEST_STALE). */
export function isStaleClientManifest(status: number | undefined, data: unknown): boolean {
  return (
    getEncryptionState().apiClientEncryptionEnabled &&
    status === 409 &&
    (data as { code?: unknown } | undefined)?.code === CLIENT_MANIFEST_STALE_CODE
  );
}

/** After a stale-manifest rejection (`data` its body): the manifest the server expects, fetched; false when it could not be. */
export async function refreshStaleClientManifest(
  url: string | undefined,
  data: unknown,
): Promise<boolean> {
  const latestVersion = (data as { latestVersion?: number } | undefined)?.latestVersion;
  if (await refetchClientManifest(latestVersion)) return true;
  logger.error('[encryption] Client manifest still not the one the server expects', {
    url,
    latestVersion,
  });
  return false;
}

/**
 * Retry once when the backend rejects a write for a stale client manifest (409
 * ENC_MANIFEST_STALE): refresh the manifest, then re-send through `resend` (the same
 * axios instance) so the request interceptor re-stamps the headers. Returns null when
 * the error is not a stale-manifest rejection or the request was already retried.
 */
export async function retryOnStaleClientManifest(
  error: AxiosError,
  resend: (config: InternalAxiosRequestConfig) => Promise<AxiosResponse>,
): Promise<AxiosResponse | null> {
  const config = error.config as ClientManifestRetryConfig | undefined;
  if (
    !config ||
    config._encManifestRetried ||
    !isStaleClientManifest(error.response?.status, error.response?.data)
  ) {
    return null;
  }
  config._encManifestRetried = true;

  if (!(await refreshStaleClientManifest(config.url, error.response?.data))) {
    return null;
  }

  // encryptObject does not skip already-encrypted strings, and axios has already
  // serialized config.data by now, so re-send the caller's original body and let the
  // request interceptor encrypt it afresh.
  if (config._encOriginalData !== undefined) {
    config.data = config._encOriginalData;
  }

  logger.info('[encryption] Retrying request after client manifest refresh', {
    url: config.url,
    method: config.method,
  });

  return resend(config);
}
