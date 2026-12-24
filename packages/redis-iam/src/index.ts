import { GoogleAuth } from 'google-auth-library';

export interface RedisIamAuthOptions {
  /** Called when a token cannot be fetched; the connect goes ahead with the previous password. */
  onTokenError?: (error: Error) => void;
}

/** The fields of an ioredis 5 client that the hook reads or writes. */
interface RedisClient {
  status: string;
  manuallyClosing?: boolean;
  condition?: { select?: number | undefined; subscriber: unknown };
  options: { db?: number | undefined; password?: string | undefined };
  connect(): Promise<void>;
}

/** Where a service reads its Redis settings from is up to the service; these are the values. */
export interface RedisSettings {
  host: string;
  port: number;
  tls: boolean;
  password?: string | undefined;
  /** Memorystore for Valkey: authenticate with an IAM access token instead of the password. */
  iamAuth: boolean;
}

export interface RedisConnectionOptions {
  host: string;
  port: number;
  password?: string;
  tls?: { rejectUnauthorized: boolean };
}

export interface RedisAuthLogger {
  info(message: string): void;
  error(message: string): void;
}

/**
 * Host, port, TLS and auth for an ioredis client.
 * With `iamAuth`, installs the IAM hook on `RedisClass` and sends no password.
 */
export function redisConnectionOptions(
  settings: RedisSettings,
  RedisClass: { prototype: object },
  logger: RedisAuthLogger,
): RedisConnectionOptions {
  const connection: RedisConnectionOptions = {
    host: settings.host,
    port: settings.port,
    ...(settings.tls ? { tls: { rejectUnauthorized: false } } : {}),
  };

  if (settings.iamAuth) {
    useIamAuth(RedisClass, logger);
    return connection;
  }
  if (settings.password) {
    return { ...connection, password: settings.password };
  }
  return connection;
}

/** Every client created from `RedisClass`, including Bull's and BullMQ's, connects with a fresh access token. */
function useIamAuth(RedisClass: { prototype: object }, logger: RedisAuthLogger): void {
  const installed = installRedisIamAuth(RedisClass, {
    onTokenError: (error) => logger.error(`[redis] failed to fetch IAM access token: ${error.message}`),
  });
  if (installed) logger.info('[redis] auth: IAM access token (Memorystore for Valkey)');
}

const patchedClasses = new WeakSet<object>();

/**
 * Makes every client created from `RedisClass` (ioredis 5) use a fresh access token as its
 * password on each connect and reconnect, including the clients Bull and BullMQ create.
 * Returns true when it installs the hook, false when it was already installed.
 */
export function installRedisIamAuth(RedisClass: { prototype: object }, options: RedisIamAuthOptions = {}): boolean {
  const proto = RedisClass.prototype as RedisClient;
  if (patchedClasses.has(proto)) return false;
  patchedClasses.add(proto);

  // google-auth-library probes the metadata server once and remembers a failure for good, so a pod
  // that starts before it answers would never get a token. A credentials file still comes first.
  process.env['METADATA_SERVER_DETECTION'] ??= 'assume-present';
  const auth = new GoogleAuth({ scopes: 'https://www.googleapis.com/auth/cloud-platform' });
  const originalConnect = proto.connect;

  // A client stays in status 'wait' while its token loads, so ioredis (on construction) and
  // Bull/BullMQ (on seeing 'wait') can both call connect(); they share one attempt.
  const connecting = new WeakMap<RedisClient, Promise<void>>();

  proto.connect = function (this: RedisClient) {
    const inFlight = connecting.get(this);
    if (inFlight) return inFlight;

    const attempt = connectWithToken(this).finally(() => connecting.delete(this));
    connecting.set(this, attempt);
    return attempt;
  };

  async function connectWithToken(client: RedisClient): Promise<void> {
    const endedBefore = client.status === 'end';
    // Left over when a client was closed between reconnects; from here on it means closed during this attempt.
    client.manuallyClosing = false;
    prepareOfflineQueue(client);

    try {
      client.options.password = await fetchToken();
    } catch (error) {
      options.onTokenError?.(toError(error));
    }

    const closedWhileWaiting = client.manuallyClosing || (client.status === 'end' && !endedBefore);
    if (closedWhileWaiting) throw new Error('Connection is closed.');

    return originalConnect.call(client);
  }

  async function fetchToken(): Promise<string> {
    const token = await auth.getAccessToken();
    if (!token) throw new Error('empty access token');
    return token;
  }

  return true;
}

/** ioredis sets `condition` inside connect(); commands queued while the token loads read it. */
function prepareOfflineQueue(client: RedisClient): void {
  client.condition ??= { select: client.options.db, subscriber: false };
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
