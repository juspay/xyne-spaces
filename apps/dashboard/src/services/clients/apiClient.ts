import axios, {
  AxiosInstance,
  InternalAxiosRequestConfig,
  AxiosRequestConfig,
  AxiosResponse,
  AxiosError,
} from 'axios';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { reactNativeBridge } from '../../utils/reactNativeBridge';
import { API_BASE_URL, isExternalApp } from '../../config';
import { logger, Logger, getWebDeviceKey, WEB_DEVICE_KEY_STORAGE_KEY } from '../../utils/logger';
import {
  httpRequestDuration,
  httpRequestTotal,
  httpRequestErrors,
  safeRecordMetric,
  clearAuthTokenTotal,
} from '../otel';
import { clearDynamicHeaders, getDynamicHeaders } from './dynamicHeaders';
import {
  claimAxiosRetry,
  clearAccessTokenExpiry,
  ensureFreshSession,
  isRefreshSessionUrl,
  refreshSessionOnce,
  type RetryableRequestConfig,
} from './sessionRefresh';
import { stateMachineActor } from '../../machines/stateMachine';
import { noteCertificateMismatch } from '../../stores/certificateMismatchStore';
import {
  fileEncryptionRequestInterceptor,
  fileEncryptionResponseInterceptor,
} from '../fileEncryptionInterceptors';
import {
  encryptRequestBody,
  encryptionRequestInterceptor,
  encryptionResponseInterceptor,
  isStaleClientManifest,
  refreshStaleClientManifest,
  retryOnStaleClientManifest,
} from '../encryptionInterceptors';

// Define the base URL
export const BASE_URL = API_BASE_URL;

/** Range-capable media endpoint; the element must use `crossOrigin='use-credentials'`. */
export const getAttachmentStreamUrl = (attachmentId: string): string =>
  `${BASE_URL}/attachments/${attachmentId}/stream`;

// Cache regex patterns to avoid recompilation on each call
const URL_SANITIZATION_PATTERNS = [
  {
    regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    replacement: '{uuid}',
  },
  { regex: /\/\d+(?=\/|$|\?)/g, replacement: '/{id}' },
  { regex: /\b[a-zA-Z0-9_-]{20,}\b/g, replacement: '{token}' },
  { regex: /([?&][^=]+=)[^&]+/g, replacement: '$1{param}' },
];

function sanitizeUrl(url: string): string {
  return URL_SANITIZATION_PATTERNS.reduce(
    (sanitized, { regex, replacement }) => sanitized.replace(regex, replacement),
    url,
  );
}

// Session refresh (401 → /auth/refresh-session once → retry) is shared with the bare-axios
// and fetch transports: see services/clients/sessionRefresh.ts. This instance adds one thing
// on top — a refresh that reports the session dead logs the user out.

// Logout runs once even when many requests 401 together.
let loggingOut = false;

// Create the main Axios instance with interceptors
const apiConfig: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  withCredentials: true,
});

// Add encryption request interceptor (must be first to encrypt before other transformations)
apiConfig.interceptors.request.use(encryptionRequestInterceptor);

// Files to and from the client-file-encryption routes travel as transit containers.
apiConfig.interceptors.request.use(fileEncryptionRequestInterceptor);

/**
 * The workspace this tab is in, which every request names (x-workspace-id). Main routes are
 * /:workspaceId/...; standalone /newWindow/* windows carry it as a query param (then fall back to
 * lastActiveWorkspaceId).
 */
export function tabWorkspaceId(): string | undefined {
  const firstPathSegment = window.location.pathname.match(/^\/([^/]+)/)?.[1];
  let workspaceId: string | undefined = firstPathSegment;
  if (firstPathSegment === 'newWindow') {
    const search = new URLSearchParams(window.location.search);
    const userEmail = logger.emailId || localStorage.getItem('user_email');
    workspaceId =
      search.get('workspaceId') ||
      (userEmail
        ? localStorage.getItem(`lastActiveWorkspaceId_${userEmail}`) || undefined
        : undefined);
  }
  return workspaceId &&
    !['auth', 'sdk-sso', 'approve-device', 'connect-finish'].includes(workspaceId)
    ? workspaceId
    : undefined;
}

// Add a request interceptor
apiConfig.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    // Tokens are now in HTTP-only cookies and sent automatically by the browser
    // No need to manually set Authorization header - backend reads from cookie

    // Refresh ahead of the JWT's expiry (no-op unless it is about to expire), so most
    // requests never see a 401 at all and cookie-only loads keep working.
    if (!isRefreshSessionUrl(config.url)) await ensureFreshSession();

    const requestId = uuidv4();

    // Capture request start time for latency tracking
    (
      config as InternalAxiosRequestConfig & { metadata?: { startTime: number; requestId: string } }
    ).metadata = {
      startTime: Date.now(),
      requestId,
    };

    if (config.headers) {
      config.headers.Accept = '*/*';
      config.headers['Access-Control-Allow-Credentials'] = 'true';
      config.headers['x-request-id'] = requestId;

      const workspaceId = tabWorkspaceId();
      if (workspaceId) config.headers['x-workspace-id'] = workspaceId;

      const zeroClientId = logger.zeroClientId;
      if (zeroClientId) {
        config.headers['x-client-id'] = zeroClientId;
      }
      const zeroClientGroupId = logger.zeroClientGroupId;
      if (zeroClientGroupId) {
        config.headers['x-zero-client-group-id'] = zeroClientGroupId;
      }
      const userEmail = logger.emailId;
      if (userEmail) {
        config.headers['x-user-email'] = userEmail;
      }
      // The persistent device key must exist in localStorage (`xd`) before any API
      // call: seed it from the logger's id (Electron/native id when available) so a
      // cleared storage mid-session is restored and header + storage always agree.
      const clientSessionId = logger.clientSessionId || getWebDeviceKey();
      if (clientSessionId) {
        try {
          if (!localStorage.getItem(WEB_DEVICE_KEY_STORAGE_KEY)) {
            localStorage.setItem(WEB_DEVICE_KEY_STORAGE_KEY, clientSessionId);
          }
        } catch {
          /* Storage unavailable — the header still carries the id. */
        }
        config.headers['x-device-id'] = clientSessionId;
      }
      for (const [name, value] of Object.entries(getDynamicHeaders())) {
        config.headers[name] = value;
      }
    }
    return config;
  },
  (error: unknown) =>
    Promise.reject(new Error(error instanceof Error ? error.message : 'Request interceptor error')),
);

// Add a response interceptor
apiConfig.interceptors.response.use(encryptionResponseInterceptor);
apiConfig.interceptors.response.use(fileEncryptionResponseInterceptor);

apiConfig.interceptors.response.use(
  (response: AxiosResponse) => {
    // Token refresh is now handled by backend via HTTP-only cookies
    // No need to manually update tokens from frontend

    const config = response.config as InternalAxiosRequestConfig & {
      metadata?: { startTime: number; requestId: string };
    };
    const fullUrl = config.baseURL ? `${config.baseURL}${config.url}` : config.url || 'unknown';
    const latency = config.metadata?.startTime ? Date.now() - config.metadata.startTime : 0;
    const sanitizedUrl = sanitizeUrl(fullUrl);
    const method = config.method?.toUpperCase() || 'unknown';

    logger.info(Logger.Event.API_CALL_SUCCESSFUL, {
      api_url: sanitizedUrl,
      method,
      status_code: response.status,
      latency,
      requestId: config.metadata?.requestId,
    });

    safeRecordMetric(() => {
      httpRequestDuration.record(latency, {
        method,
        route: sanitizedUrl,
        status_code: String(response.status),
      });
      httpRequestTotal.add(1, {
        method,
        route: sanitizedUrl,
        status_code: String(response.status),
      });
    });

    return response;
  },
  async (error: unknown) => {
    // Cancelled by the caller — it moved on, e.g. the user typed on. Not a failure, so
    // it is neither logged nor counted as one.
    if (axios.isCancel(error)) {
      return Promise.reject(error);
    }

    // Type guard to ensure error has the expected structure
    if (!error || typeof error !== 'object' || !('config' in error)) {
      logger.error(Logger.Event.API_CALL_FAILED, {
        errorMessage: 'Unknown error structure in response interceptor',
      });
      return Promise.reject(new Error('Unknown error occurred'));
    }

    const axiosError = error as AxiosError & {
      config: InternalAxiosRequestConfig & { _retry?: boolean };
      response?: {
        status: number;
        data?: {
          error?: string;
          message?: string;
        };
      };
    };

    logger.debug(Logger.Event.API_ERROR_INTERCEPTOR_CAUGHT, {
      message: axiosError.message,
      code: axiosError.code,
      url: axiosError.config?.url,
    });

    const config = axiosError.config as InternalAxiosRequestConfig & {
      metadata?: { startTime: number; requestId: string };
    };
    const fullUrl = config.baseURL ? `${config.baseURL}${config.url}` : config.url || 'unknown';
    const latency = config.metadata?.startTime ? Date.now() - config.metadata.startTime : 0;
    const sanitizedUrl = sanitizeUrl(fullUrl);
    const method = config.method?.toUpperCase() || 'unknown';
    const statusCode = axiosError.response?.status || 0;
    const responseData = axiosError.response?.data;

    logger.error(Logger.Event.API_CALL_FAILED, {
      api_url: sanitizedUrl,
      method,
      status_code: statusCode,
      latency,
      error_message: axiosError.message,
      requestId: config.metadata?.requestId,
      serverError: responseData?.error,
      serverMessage: responseData?.message,
    });

    safeRecordMetric(() => {
      httpRequestDuration.record(latency, {
        method,
        route: sanitizedUrl,
        status_code: String(statusCode),
      });
      httpRequestTotal.add(1, {
        method,
        route: sanitizedUrl,
        status_code: String(statusCode),
      });
      httpRequestErrors.add(1, {
        method,
        route: sanitizedUrl,
        status_code: String(statusCode),
        error_type: axiosError.code || 'unknown',
      });
    });

    // Over a rate limit. One id, so a burst of refused calls shows one toast; the call still fails.
    if (statusCode === 429) {
      toast.error('Too many requests', {
        id: 'api-rate-limited',
        description: 'Please wait a minute and try again.',
      });
    }

    // Stale client encryption manifest (409): refresh it and re-send once.
    const manifestRetry = await retryOnStaleClientManifest(axiosError, retryConfig =>
      apiInstance(retryConfig),
    );
    if (manifestRetry) {
      return manifestRetry;
    }

    // External guests have no session to lose, so a 401 must not log them out of the call.
    if (
      axiosError.response?.status === 401 &&
      !isExternalApp &&
      !axiosError.config?.url?.includes('/auth/email/login')
    ) {
      const originalConfig = axiosError.config as
        | (InternalAxiosRequestConfig & RetryableRequestConfig)
        | undefined;
      const isRefreshCall = isRefreshSessionUrl(originalConfig?.url);

      // Only a missing/expired JWT is worth a refresh; TOKEN_INVALID, SESSION_REVOKED,
      // USER_REMOVED and EMAIL_DOMAIN_NOT_ALLOWED fall straight through to logout.
      if (claimAxiosRetry(401, originalConfig, axiosError.response?.data) && originalConfig) {
        const outcome = await refreshSessionOnce();
        if (outcome === 'ok') {
          logger.info(Logger.Event.AUTH_REFRESH_SUCCESS, {
            url: sanitizedUrl,
            message: 'Session refresh succeeded after 401. Retrying original request.',
          });
          return apiInstance(originalConfig);
        }
        if (outcome === 'transient') {
          // Refresh failed for a non-auth reason — keep the session, surface the error.
          return Promise.reject(axiosError);
        }
        // outcome === 'dead' → fall through to logout.
      } else if (originalConfig?._retry === true && !isRefreshCall) {
        // Refresh already succeeded; a 2nd 401 is not session death (permission/workspace) — don't log out.
        return Promise.reject(axiosError);
      }

      if (loggingOut) {
        return Promise.reject(new Error('Session refresh failed - please re-authenticate'));
      }
      loggingOut = true;
      logger.warn(Logger.Event.AUTH_SESSION_EXPIRED, {
        url: sanitizedUrl,
        message: 'Received 401 Unauthorized. Logging out.',
        serverError: responseData?.error,
        serverMessage: responseData?.message,
      });

      clearAuthTokens();

      window.location.replace('/auth');

      return Promise.reject(new Error('Session refresh failed - please re-authenticate'));
    } else if (!axiosError.response) {
      // Network error (backend down) - log but don't redirect
      logger.warn(Logger.Event.API_NETWORK_ERROR, {
        message: axiosError.message,
        code: axiosError.code,
        description: 'Network error - backend server may be down.',
      });
      // console.error('🌐 [AUTH] Network error - backend server may be down:', error);
    }

    // Create a custom error with status code preservation for important HTTP codes.
    // Also attaches the original response body when present so downstream callers
    // that need structured info (e.g. previewService reads `code` + `message`
    // separately to drive UI badges) can still recover it. Without this, the
    // interceptor was silently turning every API error into a bare Error and
    // hiding the real diagnosis behind a one-line message string.
    const createErrorWithStatus = (message: string, status: number, responseData?: unknown) => {
      const errorWithStatus = new Error(message) as Error & {
        status?: number;
        responseData?: unknown;
      };
      errorWithStatus.status = status;
      if (responseData !== undefined) {
        errorWithStatus.responseData = responseData;
      }
      return errorWithStatus;
    };

    if (axios.isAxiosError(error) && error.response) {
      const status = error.response.status;
      noteCertificateMismatch(status, error.response.data);

      logger.info(Logger.Event.API_OPERATIONAL_ERROR, {
        url: sanitizedUrl,
        status,
        message: `Handling operational error for status ${status}`,
      });

      // Handle specific error responses with custom data
      if (error.response.data) {
        const data = error.response.data as {
          error?: string | { message?: string; code?: string };
          message?: string;
          errors?: { message?: string }[];
        };

        if (typeof data.error === 'string') {
          // Backends standardized on { error: "<code>", message: "<text>" }.
          // Prefer the user-facing `message` so toasts / tile bodies show
          // the diagnosis ("type mismatch in JOIN ON clause"), not the
          // category code ("ServerError"). Fall back to the code when no
          // message is supplied (older endpoints, generic 500s).
          const userMsg =
            typeof data.message === 'string' && data.message ? data.message : data.error;
          return Promise.reject(createErrorWithStatus(userMsg, status, data));
        }
        if (typeof data.error === 'object' && data.error?.message) {
          return Promise.reject(createErrorWithStatus(data.error.message, status, data));
        }
        if (Array.isArray(data.errors) && data.errors[0]?.message) {
          return Promise.reject(createErrorWithStatus(data.errors[0].message, status, data));
        }
      }

      // Always preserve status codes for important HTTP errors (429, 403, etc.)
      const errorMessage = error.message || `HTTP ${status} error`;
      return Promise.reject(createErrorWithStatus(errorMessage, status));
    }

    return Promise.reject(new Error(error instanceof Error ? error.message : 'API request failed'));
  },
);

/**
 * Clear all authentication tokens and user data
 */
export function clearAuthTokens(): void {
  if (typeof window.electronAPI?.clearAllCookies === 'function') {
    window.electronAPI.clearAllCookies();
  } else {
    document.cookie = 'user_email=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
    document.cookie = 'user_name=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
    document.cookie = 'user_data=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
  }
  clearDynamicHeaders();
  logger.info(Logger.Event.CLEAR_AUTH_TOKEN_CALLED);
  clearAccessTokenExpiry();
  // The composer's saved related-context chips quote other people's messages; a
  // session that ends this way (a 401, say) must not leave them behind.
  stateMachineActor.send({ type: 'CLEAR_RELATED_CONTEXT' });

  safeRecordMetric(() => {
    clearAuthTokenTotal.add(1, {
      platformName: logger.platformName,
    });
  });

  localStorage.removeItem('user_id');

  reactNativeBridge.notifySignOut('Session cleared by API client');
}

// Export the configured Axios instance
export const apiInstance: AxiosInstance = apiConfig;

/**
 * `apiInstance` as a fetch function, for clients that must be handed one (such as the workflow
 * SDK's `createWorkflowClient`). Each call goes through `apiInstance` and so gets everything above:
 * the session cookie, request encryption, response decryption, session refresh and metrics. The
 * result is returned as a fetch `Response`; an HTTP error keeps its status and body.
 *
 * Event streams (`Accept: text/event-stream`) are the one exception: their readers need
 * `res.body.getReader()`, which axios cannot provide in the browser, so they use fetch with the
 * session cookie. Their JSON body is still encrypted as the request interceptor encrypts any other
 * (encryptRequestBody); their events are the caller's to read.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  const headers = new Headers(init.headers);
  // apiInstance adds BASE_URL itself, and the encryption manifest matches the path below it.
  const path = url.startsWith(BASE_URL) ? url.slice(BASE_URL.length) : url;
  const isJsonBody =
    typeof init.body === 'string' &&
    (headers.get('content-type') ?? '').includes('application/json');

  if ((headers.get('accept') ?? '').includes('text/event-stream'))
    return fetchEventStream(url, path, init, isJsonBody);

  return requestAsResponse({
    url: path,
    method: init.method ?? 'GET',
    headers: Object.fromEntries(headers.entries()),
    // A parsed body, so the request interceptor can encrypt it like any other call's.
    data: isJsonBody ? (JSON.parse(init.body as string) as unknown) : init.body,
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

/**
 * An event stream, read with `res.body.getReader()`, so not through axios: what apiInstance does
 * for any request, done here. The session refreshed ahead of its expiry, the JSON body encrypted
 * by the request interceptor's rule (encryptRequestBody), and sent again once, encrypted afresh
 * from the caller's body, when the backend rejects it for a stale client manifest.
 */
async function fetchEventStream(
  url: string,
  path: string,
  init: RequestInit,
  isJsonBody: boolean,
  retried = false,
): Promise<Response> {
  await ensureFreshSession();
  const sent = isJsonBody
    ? {
        ...init,
        body: JSON.stringify(
          await encryptRequestBody(init.method ?? 'GET', path, JSON.parse(init.body as string)),
        ),
      }
    : init;
  // eslint-disable-next-line local-rules/no-fetch-use-axios
  const response = await globalThis.fetch(url, { ...sent, credentials: 'include' });
  if (retried || !isJsonBody || response.status !== 409) return response;
  const data: unknown = await response
    .clone()
    .json()
    .catch(() => undefined);
  if (
    !isStaleClientManifest(response.status, data) ||
    !(await refreshStaleClientManifest(path, data))
  )
    return response;
  return fetchEventStream(url, path, init, isJsonBody, true);
}

/**
 * A file download through `apiInstance`, as a fetch `Response` holding its bytes: like `apiFetch`,
 * but read as a blob, so the file encryption interceptors can ask for it as a transit container and
 * open it, and the bytes are never read as text.
 */
export async function apiFetchFile(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  return requestAsResponse({
    url: url.startsWith(BASE_URL) ? url.slice(BASE_URL.length) : url,
    method: 'GET',
    responseType: 'blob',
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

/** `config` sent through `apiInstance`, its answer as a fetch `Response`; an HTTP error keeps its status and body. */
async function requestAsResponse(config: AxiosRequestConfig): Promise<Response> {
  try {
    const response = await apiConfig.request<unknown>(config);
    return toFetchResponse(response.status, response.data, response);
  } catch (error) {
    // The response interceptor rejects HTTP errors as an Error carrying `status` (and
    // `responseData`, the body, when it named an error). Anything without a status (network
    // failure, abort) is rethrown, as fetch would.
    if (axios.isAxiosError(error) && error.response) {
      return toFetchResponse(error.response.status, error.response.data, error.response);
    }
    const failed = error as { status?: unknown; responseData?: unknown };
    if (typeof failed.status !== 'number') throw error;
    const message = error instanceof Error ? error.message : '';
    return toFetchResponse(failed.status, failed.responseData ?? { error: message });
  }
}

function toFetchResponse(status: number, data: unknown, source?: AxiosResponse<unknown>): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries((source?.headers ?? {}) as Record<string, unknown>)) {
    if (typeof value === 'string') headers.set(name, value);
  }
  headers.delete('content-length');
  const statusText = source?.statusText ?? '';

  const empty =
    status === 204 || status === 304 || data === undefined || data === null || data === '';
  if (empty) return new Response(null, { status, statusText, headers });
  if (typeof data === 'string' || data instanceof Blob)
    return new Response(data, { status, statusText, headers });
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(data), { status, statusText, headers });
}
