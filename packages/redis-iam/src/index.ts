import { GoogleAuth } from 'google-auth-library';

export interface RedisIamAuthOptions {
  /** The server's own CA, as base64 of its PEM. The token is only sent to a server it signed. */
  tlsCa: string | undefined;
  /** Called each time a token cannot be fetched; the client waits and tries again. */
  onTokenError?: (error: Error) => void;
}

/** The fields of an ioredis 5 client that the hook reads or writes. */
interface RedisClient {
  status: string;
  manuallyClosing?: boolean;
  condition?: { select?: number | undefined; subscriber: unknown };
  options: {
    db?: number | undefined;
    username?: string | undefined;
    password?: string | undefined;
    connectTimeout?: number | undefined;
    maxRetriesPerRequest?: number | null | undefined;
    tls?: object | undefined;
  };
  connect(): Promise<void>;
  flushQueue(error: Error): void;
  on(event: 'connect', listener: () => void): unknown;
  once(event: 'end', listener: () => void): unknown;
  off(event: 'end', listener: () => void): unknown;
}

/** Where a service reads its Redis settings from is up to the service; these are the values. */
export interface RedisSettings {
  host: string;
  port: number;
  tls: boolean;
  password?: string | undefined;
  /** Valkey: authenticate with an IAM access token instead of the password. */
  iamAuth: boolean;
  /** The server's own CA, as base64 of its PEM (redisTls). Required with `iamAuth`. */
  tlsCa?: string | undefined;
}

/** TLS options for a Redis client; always with the server's certificate checked. */
export interface RedisTls {
  rejectUnauthorized: true;
  ca?: string;
  checkServerIdentity?: () => undefined;
}

export interface RedisConnectionOptions {
  host: string;
  port: number;
  password?: string;
  tls?: RedisTls;
}

export interface RedisAuthLogger {
  info(message: string): void;
  error(message: string): void;
}

/**
 * TLS to a server that `tlsCa` signed (base64 of the PEM; it may hold several CAs, for a rotation),
 * or without one to a server whose certificate a public CA signed for its host name.
 */
export function redisTls(tlsCa?: string): RedisTls {
  if (!tlsCa) return { rejectUnauthorized: true };
  const ca = Buffer.from(tlsCa, 'base64').toString('utf8');
  if (!ca.includes('BEGIN CERTIFICATE')) throw new Error('REDIS_TLS_CA must be base64 of the CA PEM');
  // The CA signs this one instance only, so its signature is the check. The name isn't compared:
  // clients connect by IP, and Google doesn't document IPv4 addresses in the certificate.
  return { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined };
}

/**
 * Host, port, TLS and auth for an ioredis client.
 * With `iamAuth`, installs the IAM hook on `RedisClass`, which sets the login and TLS on each connect.
 */
export function redisConnectionOptions(
  settings: RedisSettings,
  RedisClass: { prototype: object },
  logger: RedisAuthLogger,
): RedisConnectionOptions {
  if (settings.iamAuth) {
    useIamAuth(RedisClass, settings, logger);
    return { host: settings.host, port: settings.port };
  }

  const connection: RedisConnectionOptions = {
    host: settings.host,
    port: settings.port,
    ...(settings.tls ? { tls: redisTls(settings.tlsCa) } : {}),
  };
  if (settings.password) {
    return { ...connection, password: settings.password };
  }
  return connection;
}

/** Every client created from `RedisClass`, including Bull's and BullMQ's, connects with a fresh access token. */
function useIamAuth(RedisClass: { prototype: object }, settings: RedisSettings, logger: RedisAuthLogger): void {
  const installed = installRedisIamAuth(RedisClass, {
    tlsCa: settings.tlsCa,
    onTokenError: (error) => logger.error(`[redis] failed to fetch IAM access token: ${error.message}`),
  });
  if (installed) logger.info('[redis] auth: IAM access token (Valkey)');
}

const patchedClasses = new WeakSet<object>();

/**
 * Makes every client created from `RedisClass` (ioredis 5) log in as this workload's service account,
 * with a fresh access token on each connect and reconnect, over TLS to a server `tlsCa` signed,
 * including the clients Bull and BullMQ create. The client's own username, password and TLS options
 * are replaced.
 * Returns true when it installs the hook, false when it was already installed.
 */
export function installRedisIamAuth(RedisClass: { prototype: object }, options: RedisIamAuthOptions): boolean {
  const proto = RedisClass.prototype as RedisClient;
  if (patchedClasses.has(proto)) return false;

  if (!options.tlsCa) throw new Error('REDIS_IAM_AUTH needs REDIS_TLS_CA: base64 of the CA PEM');
  const tls = redisTls(options.tlsCa);

  patchedClasses.add(proto);

  // google-auth-library probes the metadata server once and remembers a failure for good, so a pod
  // that starts before it answers would never get a token. A credentials file still comes first.
  process.env['METADATA_SERVER_DETECTION'] ??= 'assume-present';
  const auth = new GoogleAuth({ scopes: 'https://www.googleapis.com/auth/cloud-platform' });
  let email: string | undefined;
  const originalConnect = proto.connect;

  // When each client last reached the server, and how many of its logins in a row were cut short.
  const logins = new WeakMap<RedisClient, { at: number; short: number }>();

  // A client stays in status 'wait' while its token loads, so ioredis (on construction) and
  // Bull/BullMQ (on seeing 'wait') can both call connect(); they share one attempt.
  const connecting = new WeakMap<RedisClient, Promise<void>>();

  proto.connect = function (this: RedisClient) {
    const inFlight = connecting.get(this);
    if (inFlight) return inFlight;
    // Already open or opening: ioredis refuses the call. Going on would open a second connection.
    if (OPEN_STATUSES.has(this.status)) return originalConnect.call(this);

    const attempt = connectWithToken(this).finally(() => connecting.delete(this));
    connecting.set(this, attempt);
    return attempt;
  };

  async function connectWithToken(client: RedisClient): Promise<void> {
    // In 'wait', closing the client ends it at once, whatever state it was in before.
    client.status = 'wait';
    client.manuallyClosing = false;
    prepareOfflineQueue(client);
    client.options.tls = tls;

    await pauseAfterShortLogin(client);
    // Never connect without a login: Bull skips the ready check, so its clients would look ready and stay stuck.
    for (let failures = 1; client.status === 'wait'; failures++) {
      try {
        const login = await withTimeout(fetchLogin(), client.options.connectTimeout || 10_000);
        client.options.username = login.email;
        client.options.password = login.token;
        break;
      } catch (error) {
        options.onTokenError?.(toError(error));
        failWaitingCommandsAtLimit(client, failures);
        await pause(client, retryDelay(failures));
      }
    }

    if (client.status !== 'wait') throw new Error('Connection is closed.');
    return originalConnect.call(client);
  }

  /** A server that refuses the login closes at once, and Bull would try again within milliseconds. */
  async function pauseAfterShortLogin(client: RedisClient): Promise<void> {
    const last = logins.get(client);
    if (!last) {
      const login = { at: 0, short: 0 };
      logins.set(client, login);
      client.on('connect', () => (login.at = Date.now()));
      return;
    }
    last.short = Date.now() - last.at < 1_000 ? last.short + 1 : 0;
    if (last.short > 0) await pause(client, retryDelay(last.short));
  }

  /** The server's ACL rules are per user, and the user is the service account's email. */
  async function fetchLogin(): Promise<{ email: string; token: string }> {
    const token = await auth.getAccessToken();
    email ??= (await auth.getCredentials()).client_email;
    if (!token || !email) throw new Error('no access token or service account email');
    return { email, token };
  }

  return true;
}

const OPEN_STATUSES = new Set(['connecting', 'connect', 'ready']);

function failWaitingCommandsAtLimit(client: RedisClient, failures: number): void {
  const limit = client.options.maxRetriesPerRequest;
  if (typeof limit !== 'number' || limit < 0 || failures % (limit + 1) !== 0) return;
  const error = new Error(`Reached the max retries per request limit (which is ${limit}): no access token for Redis.`);
  error.name = 'MaxRetriesPerRequestError';
  client.flushQueue(error);
}

/** ioredis sets `condition` inside connect(); commands queued while the token loads read it. */
function prepareOfflineQueue(client: RedisClient): void {
  client.condition ??= { select: client.options.db, subscriber: false };
}

/** 0.5 s, doubling up to 5 s, and up to half less so that clients don't all retry together. */
function retryDelay(attempt: number): number {
  return Math.min(500 * 2 ** (attempt - 1), 5_000) * (1 - Math.random() / 2);
}

/** Waits, or returns as soon as the client is closed. */
function pause(client: RedisClient, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      client.off('end', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    client.once('end', done);
  });
}

/** A token request has no timeout of its own, and commands wait for it. */
async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no access token after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
