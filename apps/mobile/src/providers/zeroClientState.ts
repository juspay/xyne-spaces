import { getRetryDelay } from './initialStateLoaderUtils';

/** Zero serializes `ClientNotFound` as this phrase on the connection error. */
const CLIENT_NOT_FOUND_PATTERN = /client\s*not\s*found/i;
const FATAL_COOKIE_PATTERN =
  /InvalidConnectionRequest(BaseCookie|LastMutationID|ClientDeleted)|UnexpectedBaseCookie/i;

const REFRESH_COOLDOWN_MS = 2000;

let lastZeroClientRefreshAt = 0;

const reasonText = (reason: unknown): string => {
  if (reason === null || reason === undefined) return '';
  if (typeof reason === 'string') return reason;
  if (typeof reason !== 'object') return String(reason);
  const record = reason as { kind?: unknown; message?: unknown; name?: unknown };
  return [record.kind, record.message, record.name]
    .filter(value => typeof value === 'string')
    .join(' ');
};

/**
 * After `ClientNotFound` the server has disabled this client group.
 * `connection.connect()` with the same clientID always fails — mint a new Zero.
 */
export const isZeroClientStateNotFoundReason = (reason: unknown): boolean =>
  CLIENT_NOT_FOUND_PATTERN.test(reasonText(reason));

/** Cookie / client-deleted errors also require a new Zero instance, not connect(). */
export const isFatalZeroClientResetReason = (reason: unknown): boolean => {
  const text = reasonText(reason);
  return CLIENT_NOT_FOUND_PATTERN.test(text) || FATAL_COOKIE_PATTERN.test(text);
};

/**
 * Zero's `connection.connect()` only resumes terminal states (`error`, `needs-auth`).
 * Calling it while `connecting` / `connected` / `disconnected` is a no-op or can
 * abort an in-flight handshake (WS 1000).
 */
export const shouldRequestZeroConnect = (connectionName: string): boolean =>
  connectionName === 'error' || connectionName === 'needs-auth';

export const requestZeroClientRefresh = (): boolean => {
  const now = Date.now();
  if (now - lastZeroClientRefreshAt < REFRESH_COOLDOWN_MS) return false;
  lastZeroClientRefreshAt = now;
  return true;
};

/**
 * RN often polyfills `document` with `visibilityState === 'hidden'`. Zero then
 * waits for `waitForVisible()` after disconnect and never reconnects. Force
 * visible so AppState owns backgrounding.
 */
export const ensureReactNativeDocumentVisibleForZero = (): void => {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc || typeof doc !== 'object') return;
  try {
    Object.defineProperty(doc, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    Object.defineProperty(doc, 'hidden', {
      configurable: true,
      get: () => false,
    });
  } catch {
    // ignore non-configurable polyfills
  }
};

const MAX_QUICK_RETRIES = 4;
/** Chat V3: after the quick retries, keep trying at this pace (live sync is never given up). */
export const SLOW_RETRY_MS = 30_000;
/** Chat V3 off: after the quick retries, the "Unable to connect" alert shows this much later. */
export const GIVE_UP_ALERT_MS = 60_000;

/**
 * What a Zero `error` state does after `retries` retries: retry after a delay, or (Chat V3 off,
 * retries spent) give up and show the alert. With `keepTrying` (Chat V3) it never gives up.
 */
export const nextZeroRetry = (
  retries: number,
  keepTrying: boolean,
): { retryInMs: number } | { alertInMs: number } => {
  if (retries < MAX_QUICK_RETRIES) return { retryInMs: getRetryDelay(retries) };
  return keepTrying ? { retryInMs: SLOW_RETRY_MS } : { alertInMs: GIVE_UP_ALERT_MS };
};

/**
 * NetInfo (Chat V3): reconnect at once when the network comes back from offline while Zero is in
 * error. Only a change from offline counts: NetInfo also reports the current state on subscribe.
 */
export const reconnectOnNetChange = (
  wasOffline: boolean,
  net: { isConnected: boolean | null; isInternetReachable?: boolean | null | undefined },
  connectionName: string,
): { wasOffline: boolean; reconnect: boolean } => {
  const online = net.isConnected === true && net.isInternetReachable !== false;
  if (!online) return { wasOffline: true, reconnect: false };
  return { wasOffline: false, reconnect: wasOffline && connectionName === 'error' };
};

/**
 * Chat V3: whether a list shows its "loading more" footer. A page asked for while Zero is not
 * connected waits for the connection, so offline the list ends at what is stored, and the footer
 * (and the page) come back once Zero reconnects. With V3 off, `loadingMore` as before.
 */
export const showsLoadingMore = (
  loadingMore: boolean,
  isV3: boolean,
  connectionName: string,
): boolean => loadingMore && (!isV3 || connectionName === 'connected');
