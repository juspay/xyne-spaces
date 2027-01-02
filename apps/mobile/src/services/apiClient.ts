import {
  isMtlsRequestError,
  MtlsRequestError,
  MtlsRequestOptions,
  mtlsRequestJson,
  mtlsRequestText,
} from './MtlsApiService';
import {
  CLIENT_MANIFEST_STALE_CODE,
  decryptTransitFields,
  encryptBodyWithRule,
  encryptField,
  findRequestRule,
  getClientManifest,
  refetchClientManifest,
  refreshClientManifest,
} from '@xyne/shared';
import type { ClientEncryptionManifest, TransitKeyring } from '@xyne/shared';
import {
  getActiveKeyring,
  getApiEncryptionState,
  waitForApiEncryption,
} from './encryption/activeKeyring';

type RequestExtras = {
  token?: string;
  headers?: Record<string, string>;
  /** Aborts the request down to the native socket. */
  signal?: AbortSignal;
  /** Overrides the default request deadline. */
  timeoutMs?: number;
  /**
   * The workspace the request is for, when it can be made while the app's encryption setup is not
   * running (a reply sent from a push while the app is closed): its body is then encrypted from
   * that workspace's saved setup, or not sent.
   */
  workspaceId?: string;
};

function withAuthHeaders(token?: string, headers?: Record<string, string>): Record<string, string> {
  if (!token) return { ...(headers ?? {}) };
  return {
    ...(headers ?? {}),
    Authorization: `Bearer ${token}`,
  };
}

type RequestBody = Exclude<MtlsRequestOptions['body'], undefined>;

/** How long a body that may need encrypting waits for the encryption setup before it fails. */
const ENCRYPTION_WAIT_MS = 10_000;

/**
 * Requests that end a session. Their bodies hold at most an account id, and the setup they would
 * wait for may never finish, which is often why the member is signing out.
 */
const SESSION_END_PATHS = new Set(['/v2/auth/logout', '/notifications/mobile/unregister']);

/** A body that may need encrypting could not be: it is not sent, rather than sent in plaintext. */
export class EncryptionNotReadyError extends Error {
  constructor() {
    super('Encryption is still setting up. Try again in a moment.');
    this.name = 'EncryptionNotReadyError';
  }
}

/**
 * The keyring to encrypt a body for `method path` with, or null when it goes as written: API
 * client encryption is off, or the route has no rule. Never null just because the keyring is not
 * set yet: then it waits for the setup, and throws EncryptionNotReadyError rather than letting a
 * body that may need encrypting go out in plaintext. Without the app's setup (signed out, or a
 * push handled while the app is closed) a request naming its workspace uses that workspace's saved
 * setup; one that names none goes as written, as nothing can encrypt it there.
 */
/**
 * The rules to encrypt by once encryption is on. With encryption on, no rules is not "nothing to
 * encrypt": they may not have loaded yet, or the server left them out. Fetched once more, and with
 * none still, the body is not sent, rather than sent in plaintext.
 */
async function manifestForKeyring(): Promise<ClientEncryptionManifest> {
  const current = getClientManifest();
  if (current) return current;
  const fetched = await refreshClientManifest().catch(() => null);
  if (fetched) return fetched;
  throw new EncryptionNotReadyError();
}

async function keyringForBody(
  path: string,
  method: 'POST' | 'PUT' | 'PATCH',
  workspaceId: string | undefined,
): Promise<TransitKeyring | null> {
  const active = getActiveKeyring();
  if (active) return active;
  const state = getApiEncryptionState();
  if (state === 'off') return null;
  if (state === 'unset') {
    if (!workspaceId) return null;
    // Loaded here: only a request made without the app's setup needs the native key store.
    const { savedApiEncryption } = await import('./encryption/savedKeyring');
    const saved = await savedApiEncryption(workspaceId);
    if (saved === 'off') return null;
    if (!saved) throw new EncryptionNotReadyError();
    return saved;
  }
  // The manifest from the last setup, while the next one runs: a route it has no rule for has
  // nothing to encrypt, so it need not wait.
  const manifest = getClientManifest();
  if (manifest && !findRequestRule(manifest, method, path)) return null;
  if (SESSION_END_PATHS.has(path)) return null;
  const keyring = await waitForApiEncryption(ENCRYPTION_WAIT_MS);
  if (keyring === 'timeout') throw new EncryptionNotReadyError();
  return keyring;
}

function isMutating(method: MtlsRequestOptions['method']): method is 'POST' | 'PUT' | 'PATCH' {
  return method === 'POST' || method === 'PUT' || method === 'PATCH';
}

/** Encrypts the body's `client: true` fields by the route's manifest rule, as the dashboard does. */
async function encryptBodyByRule(
  path: string,
  method: MtlsRequestOptions['method'],
  body: RequestBody,
  workspaceId?: string,
): Promise<RequestBody> {
  if (!isMutating(method)) return body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const keyring = await keyringForBody(path, method, workspaceId);
  if (!keyring) return body;
  const manifest = await manifestForKeyring();
  const rule = findRequestRule(manifest, method, path);
  if (!rule) return body;
  const encrypted = await encryptBodyWithRule(body, rule, (value, field) =>
    encryptField(value, keyring, field),
  );
  return encrypted.body as RequestBody;
}

/**
 * A multipart upload's text fields, encrypted by the route's manifest rule as apiRequest encrypts
 * a JSON body (mtlsMultipartUpload sends them as they are).
 */
export async function encryptFieldsByRule(
  path: string,
  method: 'POST' | 'PUT' | 'PATCH',
  fields: Record<string, string | string[]>,
): Promise<Record<string, string | string[]>> {
  const keyring = await keyringForBody(path, method, undefined);
  if (!keyring) return fields;
  const manifest = await manifestForKeyring();
  const rule = findRequestRule(manifest, method, path);
  if (!rule) return fields;
  const encrypted = await encryptBodyWithRule(fields, rule, (value, field) =>
    encryptField(value, keyring, field),
  );
  return encrypted.body as Record<string, string | string[]>;
}

/** The server's latest manifest when it rejected the body for a stale one (409). */
function staleManifest(error: unknown): { latestVersion?: number } | null {
  if (!isMtlsRequestError(error) || error.statusCode !== 409) return null;
  try {
    const data = JSON.parse(error.responseBody) as { code?: string; latestVersion?: number };
    return data.code === CLIENT_MANIFEST_STALE_CODE ? data : null;
  } catch {
    return null;
  }
}

export async function apiRequest<T>(
  path: string,
  options?: MtlsRequestOptions & { token?: string; workspaceId?: string },
): Promise<T> {
  const requestOptions: MtlsRequestOptions = {
    headers: withAuthHeaders(options?.token, options?.headers),
  };
  if (options?.signal !== undefined) {
    requestOptions.signal = options.signal;
  }
  if (options?.timeoutMs !== undefined) {
    requestOptions.timeoutMs = options.timeoutMs;
  }
  if (options?.method !== undefined) {
    requestOptions.method = options.method;
  }
  // Encrypted from the caller's plaintext on every send, so the stale-manifest retry re-encrypts.
  const send = async (): Promise<T> => {
    if (options?.body !== undefined) {
      requestOptions.body = await encryptBodyByRule(
        path,
        options.method,
        options.body,
        options.workspaceId,
      );
    }
    return mtlsRequestJson<T>(path, requestOptions);
  };
  let data: T;
  try {
    data = await send();
  } catch (error) {
    const stale = staleManifest(error);
    if (!stale || !(await refetchClientManifest(stale.latestVersion))) {
      throw error;
    }
    data = await send();
  }
  // Fields the backend encrypted for the workspace's transit key.
  const keyring = getActiveKeyring();
  return keyring ? ((await decryptTransitFields(data, keyring)) as T) : data;
}

export async function apiGet<T>(path: string, options?: RequestExtras): Promise<T> {
  const requestOptions: MtlsRequestOptions & { token?: string } = {
    method: 'GET',
  };
  if (options?.token !== undefined) {
    requestOptions.token = options.token;
  }
  if (options?.headers !== undefined) {
    requestOptions.headers = options.headers;
  }
  if (options?.signal !== undefined) {
    requestOptions.signal = options.signal;
  }
  if (options?.timeoutMs !== undefined) {
    requestOptions.timeoutMs = options.timeoutMs;
  }
  return apiRequest<T>(path, requestOptions);
}

export async function apiPost<T>(
  path: string,
  body?: MtlsRequestOptions['body'],
  options?: RequestExtras,
): Promise<T> {
  const requestOptions: MtlsRequestOptions & { token?: string; workspaceId?: string } = {
    method: 'POST',
  };
  if (options?.token !== undefined) {
    requestOptions.token = options.token;
  }
  if (options?.headers !== undefined) {
    requestOptions.headers = options.headers;
  }
  if (options?.signal !== undefined) {
    requestOptions.signal = options.signal;
  }
  if (options?.timeoutMs !== undefined) {
    requestOptions.timeoutMs = options.timeoutMs;
  }
  if (options?.workspaceId !== undefined) {
    requestOptions.workspaceId = options.workspaceId;
  }
  if (body !== undefined) {
    requestOptions.body = body;
  }
  return apiRequest<T>(path, requestOptions);
}

export async function apiPut<T>(
  path: string,
  body?: MtlsRequestOptions['body'],
  options?: RequestExtras,
): Promise<T> {
  const requestOptions: MtlsRequestOptions & { token?: string; workspaceId?: string } = {
    method: 'PUT',
  };
  if (options?.token !== undefined) {
    requestOptions.token = options.token;
  }
  if (options?.headers !== undefined) {
    requestOptions.headers = options.headers;
  }
  if (options?.signal !== undefined) {
    requestOptions.signal = options.signal;
  }
  if (options?.timeoutMs !== undefined) {
    requestOptions.timeoutMs = options.timeoutMs;
  }
  if (options?.workspaceId !== undefined) {
    requestOptions.workspaceId = options.workspaceId;
  }
  if (body !== undefined) {
    requestOptions.body = body;
  }
  return apiRequest<T>(path, requestOptions);
}

export async function apiGetText(
  path: string,
  options?: RequestExtras,
): Promise<{ data: string; contentType?: string }> {
  const headers = withAuthHeaders(options?.token, options?.headers);
  return mtlsRequestText(path, { method: 'GET', headers });
}

export async function apiPostText(
  path: string,
  options?: RequestExtras,
): Promise<{ data: string; contentType?: string }> {
  const headers = withAuthHeaders(options?.token, options?.headers);
  return mtlsRequestText(path, { method: 'POST', headers });
}

export { isMtlsRequestError, MtlsRequestError };
