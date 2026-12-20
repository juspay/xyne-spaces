import type { TransitKeyring } from './keyring.js';
import { decryptField, encryptField, isTransitCiphertextValue } from './field-decrypt.js';
import { getCryptoLogger } from './crypto-logger.js';
import { getClientManifest } from './client-manifest.js';
import type { ClientManifestRule } from './client-manifest.js';
import { encryptBodyWithRule, findMutatorRule } from './manifest-encrypt.js';
import { Event as LogEvent } from '../logger/events.js';
import type { EncryptedTableConfig } from '../zero/query-validation.js';
import { type StoredPaths, isStoredPath, mapStoredPaths, storedPaths } from '@xyne/spec';

/**
 * Decrypt-on-ingest for Zero's sync socket.
 *
 * The encryption proxy re-encrypts fields for the client (`ENC:v1|tk-N|…`). Zero
 * stores rows and evaluates every `useQuery` against its local store, so a `where` on such a
 * field would compare ciphertext. Decrypting each `pokePart` before Zero reads it keeps the
 * local store, and therefore every client-side filter, in plaintext. The wire (and the
 * Network tab) still carries ciphertext.
 *
 * The outgoing direction mirrors it: the args of the mutations in Zero's push frames are
 * encrypted per the client manifest just before the frame is sent (`createEncryptingWebSocket`).
 */

/** Zero's sync socket, e.g. `wss://host/sync/v51/connect?...`. Other sockets pass untouched. */
const ZERO_SYNC_PATH = /\/sync\/v\d+\/connect/;

/** `null` while the keys are not ready yet; `'disabled'` when client encryption is off. */
export type SyncKeyring = TransitKeyring | null | 'disabled';
type KeyringSource = () => SyncKeyring;
/** The encrypted-fields config by table (`/transit/config`); `{}` until it is loaded. */
type EncryptedFields = Readonly<Record<string, EncryptedTableConfig>>;
type EncryptedFieldsSource = () => EncryptedFields;

/**
 * Set by the proxy on every row it rewrote; not a column. Dropped from rows that are fully
 * decrypted here and kept on rows that still hold ciphertext, which `useQuery` decrypts by it.
 */
const TABLE_NAME_KEY = '__tableName';

/** Every transit ciphertext value in a frame starts with this (Zero's frames are compact JSON). */
const TRANSIT_VALUE_MARKER = '"ENC:v1|tk-';

/** How many times in a row an undecryptable message closes the socket for a resync before it is let through. */
const MAX_RESYNC_ATTEMPTS = 3;
/** A frame whose decrypt hasn't settled by then counts as failed, so it can't hold up sync. */
const DECRYPT_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 300;

// A key lookup that failed (e.g. the refetch after a rotation) is retried once. A failed AES-GCM
// check (OperationError) is final: retrying can't change it.
const decryptValue = async (ciphertext: string, keyring: TransitKeyring): Promise<string> => {
  try {
    return await decryptField(ciphertext, keyring);
  } catch (error) {
    if (error instanceof Error && error.name === 'OperationError') throw error;
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
    return decryptField(ciphertext, keyring);
  }
};

const NESTED = new WeakMap<readonly string[], StoredPaths>();
const NO_PATHS: StoredPaths = new Map();

/**
 * The paths `encryptedFields` names inside `table`'s json columns (`actions[].label`, `tags[]`), by
 * column; built once per config snapshot. A column listed by name needs no config: its value is
 * transit ciphertext or not.
 */
export function nestedPathsOf(encryptedFields: EncryptedFields, table: string | undefined): StoredPaths {
  const fields = table === undefined ? undefined : encryptedFields[table]?.fields;
  if (!fields) return NO_PATHS;
  let paths = NESTED.get(fields);
  if (!paths) {
    paths = storedPaths(fields.filter(isStoredPath));
    NESTED.set(fields, paths);
  }
  return paths;
}

/** The transit ciphertext values of a row's column: the value itself, or those at its configured paths. */
function unreadableIn(paths: StoredPaths, column: string, value: unknown): string[] {
  if (isTransitCiphertextValue(value)) return [value];
  const found: string[] = [];
  if (value && typeof value === 'object') {
    mapStoredPaths(paths, column, value, leaf => {
      if (isTransitCiphertextValue(leaf)) found.push(leaf);
      return leaf;
    });
  }
  return found;
}

/**
 * A row's column with each transit ciphertext in it (the value itself, or one at its configured
 * paths) replaced by what `open` gives, or kept when it gives `undefined`. The value itself when
 * nothing is replaced.
 */
export function mapUnreadable(
  paths: StoredPaths,
  column: string,
  value: unknown,
  open: (ciphertext: string) => string | undefined,
): unknown {
  if (isTransitCiphertextValue(value)) return open(value) ?? value;
  if (!value || typeof value !== 'object' || !paths.has(column)) return value;
  let replaced = false;
  const out = mapStoredPaths(paths, column, value, leaf => {
    if (!isTransitCiphertextValue(leaf)) return leaf;
    const plaintext = open(leaf);
    if (plaintext === undefined) return leaf;
    replaced = true;
    return plaintext;
  });
  return replaced ? out : value;
}

interface PokeDecryption {
  /** The message with its fields decrypted, or null when nothing changed. */
  message: unknown | null;
  /** Fields that are still ciphertext: decryption failed, or there was no keyring. */
  failed: number;
}

async function decryptPoke(
  message: unknown,
  keyring: TransitKeyring | null,
  encryptedFields: EncryptedFields,
): Promise<PokeDecryption> {
  if (!Array.isArray(message) || message[0] !== 'pokePart') return { message: null, failed: 0 };
  const body = message[1] as { rowsPatch?: unknown } | undefined;
  if (!body || !Array.isArray(body.rowsPatch)) return { message: null, failed: 0 };

  let changed = false;
  let failed = 0;
  const rowsPatch = await Promise.all(
    body.rowsPatch.map(async (patch: unknown) => {
      if (!patch || typeof patch !== 'object') return patch;
      const op = patch as Record<string, unknown>;
      const key = op.value && typeof op.value === 'object' ? 'value' : op.merge && typeof op.merge === 'object' ? 'merge' : null;
      if (!key) return patch;
      const row = op[key] as Record<string, unknown>;
      const tagged = TABLE_NAME_KEY in row;
      const paths = nestedPathsOf(encryptedFields, typeof op.tableName === 'string' ? op.tableName : undefined);
      const fields = Object.entries(row)
        .map(([field, value]) => [field, value, unreadableIn(paths, field, value)] as const)
        .filter(([, , ciphertexts]) => ciphertexts.length > 0);
      if (fields.length === 0 && !tagged) return patch;

      const decrypted = { ...row };
      let rowFailed = keyring ? 0 : fields.reduce((count, [, , ciphertexts]) => count + ciphertexts.length, 0);
      if (keyring) {
        await Promise.all(
          fields.map(async ([field, value, ciphertexts]) => {
            const opened = new Map<string, string>();
            await Promise.all(
              ciphertexts.map(async ciphertext => {
                try {
                  opened.set(ciphertext, await decryptValue(ciphertext, keyring));
                  changed = true;
                } catch (error) {
                  rowFailed += 1;
                  getCryptoLogger().warn(LogEvent.ENCRYPTION_WS_MESSAGE_DECRYPT, {
                    outcome: 'failed',
                    table: String(op.tableName ?? 'unknown'),
                    field,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              }),
            );
            decrypted[field] = mapUnreadable(paths, field, value, ciphertext => opened.get(ciphertext));
          }),
        );
      }
      failed += rowFailed;
      if (rowFailed > 0 && typeof op.tableName === 'string') {
        if (decrypted[TABLE_NAME_KEY] !== op.tableName) {
          decrypted[TABLE_NAME_KEY] = op.tableName;
          changed = true;
        }
      } else if (tagged) {
        delete decrypted[TABLE_NAME_KEY];
        changed = true;
      }
      return { ...op, [key]: decrypted };
    }),
  );

  return { message: changed ? [message[0], { ...body, rowsPatch }, ...message.slice(2)] : null, failed };
}

/**
 * Returns the message with the transit-encrypted fields of its `pokePart` rows decrypted and
 * the proxy's `__tableName` tag dropped; null when it carries neither.
 * A field that fails to decrypt is left as ciphertext.
 */
export async function decryptPokeMessage(
  message: unknown,
  keyring: TransitKeyring,
  encryptedFields: EncryptedFields = {},
): Promise<unknown | null> {
  return (await decryptPoke(message, keyring, encryptedFields)).message;
}

interface FrameDecryption {
  data: string;
  failed: number;
}

async function decryptFrame(
  data: string,
  keyring: TransitKeyring | null,
  encryptedFields: EncryptedFields,
): Promise<FrameDecryption> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { data, failed: 0 };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<PokeDecryption>(resolve => {
    timer = setTimeout(() => resolve({ message: null, failed: 1 }), DECRYPT_TIMEOUT_MS);
  });
  const { message, failed } = await Promise.race([decryptPoke(parsed, keyring, encryptedFields), timedOut]).finally(() => clearTimeout(timer));
  return { data: message === null ? data : JSON.stringify(message), failed };
}

function closeEventLike(event: CloseEvent): Event {
  const init = { code: event.code, reason: event.reason, wasClean: event.wasClean };
  if (typeof CloseEvent === 'function') return new CloseEvent('close', init);
  return Object.assign(new Event('close'), init);
}

/**
 * A WebSocket class that hands Zero's sync messages to its listeners only after their
 * encrypted fields are decrypted. Messages keep their arrival order: one that needs no
 * decryption still waits behind any earlier message that is being decrypted.
 */
export function createDecryptingWebSocket(
  Base: typeof WebSocket,
  getKeyring: KeyringSource,
  getEncryptedFields: EncryptedFieldsSource = () => ({}),
): typeof WebSocket {
  const released = new WeakSet<Event>();
  // Counted across sockets: each resync is a new connection.
  let resyncAttempts = 0;

  return class DecryptingWebSocket extends Base {
    #pending = 0;
    #tail: Promise<void> = Promise.resolve();
    #resyncing = false;

    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      if (!ZERO_SYNC_PATH.test(String(url))) return;
      // Registered before any caller's listener, so these run first and can hold an event back.
      super.addEventListener('message', event => this.#interceptMessage(event as MessageEvent));
      super.addEventListener('close', event => this.#interceptClose(event as CloseEvent));
    }

    #interceptMessage(event: MessageEvent): void {
      if (released.has(event)) return;
      if (this.#resyncing) {
        event.stopImmediatePropagation();
        return;
      }
      const data: unknown = event.data;
      // A pong carries no rows and must not wait: Zero drops the connection if it is late.
      if (typeof data === 'string' && data.startsWith('["pong"')) return;
      const keyring = getKeyring();
      const rewrite =
        keyring !== 'disabled' &&
        typeof data === 'string' &&
        (data.includes(`"${TABLE_NAME_KEY}"`) || data.includes(TRANSIT_VALUE_MARKER));
      // Only a whole poke applied counts as recovered; a part that decrypts fine says nothing
      // about the part after it.
      const pokeEnd = typeof data === 'string' && data.startsWith('["pokeEnd"');
      if (!rewrite && !pokeEnd && this.#pending === 0) return;
      if (!rewrite && this.#pending === 0) {
        resyncAttempts = 0;
        return;
      }

      event.stopImmediatePropagation();
      // Decrypts start at once (frames overlap); delivery stays in arrival order.
      const ready: Promise<FrameDecryption> = rewrite
        ? decryptFrame(data as string, keyring, getEncryptedFields()).catch(() => ({ data: data as string, failed: 1 }))
        : Promise.resolve({ data: data as string, failed: 0 });
      this.#deliverInOrder(async () => {
        const frame = await ready;
        if (this.#resyncing) return null;
        if (frame.failed > 0 && this.#resync(frame.failed)) return null;
        if (pokeEnd) resyncAttempts = 0;
        return new MessageEvent('message', { data: frame.data, origin: event.origin, lastEventId: event.lastEventId });
      });
    }

    /**
     * Ciphertext written to Zero's store stays there until the row next changes, and no filter
     * can match it. So a message that can't be decrypted is not delivered: the socket closes,
     * Zero reconnects from the last poke it applied and the server sends the rows again.
     * Returns false once the attempts are used up; the message is then delivered as it is.
     */
    #resync(failed: number): boolean {
      if (resyncAttempts >= MAX_RESYNC_ATTEMPTS) {
        getCryptoLogger().error(LogEvent.ENCRYPTION_WS_MESSAGE_DECRYPT, { outcome: 'left_encrypted', failed, attempts: resyncAttempts });
        return false;
      }
      resyncAttempts += 1;
      this.#resyncing = true;
      getCryptoLogger().warn(LogEvent.ENCRYPTION_WS_MESSAGE_DECRYPT, { outcome: 'resync', failed, attempt: resyncAttempts });
      this.close();
      return true;
    }

    // A close behind held messages waits for them, as it would on a plain socket; otherwise Zero
    // would reconnect first and then apply the old connection's messages.
    #interceptClose(event: CloseEvent): void {
      if (released.has(event) || this.#pending === 0) return;
      event.stopImmediatePropagation();
      this.#deliverInOrder(async () => closeEventLike(event));
    }

    #deliverInOrder(build: () => Promise<Event | null>): void {
      this.#pending += 1;
      // A step that throws must not block the events queued behind it.
      this.#tail = this.#tail
        .then(async () => {
          const next = await build().finally(() => {
            this.#pending -= 1;
          });
          if (!next) return;
          released.add(next);
          this.dispatchEvent(next);
        })
        .catch(error => {
          getCryptoLogger().warn(LogEvent.ENCRYPTION_WS_MESSAGE_DECRYPT, {
            outcome: 'dropped',
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
  };
}

/** `WebSocket.OPEN`; the base class may be a stand-in without the static constants. */
const SOCKET_OPEN = 1;
const KEYRING_POLL_MS = 100;

/** An entry of a push frame's `mutations`; a custom mutation's `args` is a one-element array. */
interface PushMutation {
  name?: unknown;
  args?: unknown;
  [key: string]: unknown;
}

/**
 * Every non-empty string in `value`, nested objects and arrays included, encrypted; the rest as
 * it is. What the REST interceptor does for a route with no manifest rule.
 */
async function encryptAllStrings(value: unknown, keyring: TransitKeyring, fieldName?: string): Promise<unknown> {
  if (typeof value === 'string') return value.length > 0 ? encryptField(value, keyring, fieldName) : value;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return Promise.all(value.map(item => encryptAllStrings(item, keyring)));
  const encrypted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    encrypted[key] = await encryptAllStrings(item, keyring, key);
  }
  return encrypted;
}

/**
 * Encrypts the fields of the mutation's args that the rule has the client encrypt; the rest stays
 * as it is. With no rule, every string in the args is encrypted.
 */
async function encryptMutation(
  mutation: PushMutation,
  rule: ClientManifestRule | undefined,
  keyring: TransitKeyring,
): Promise<PushMutation> {
  if (!Array.isArray(mutation.args)) return mutation;
  const [first, ...rest] = mutation.args as unknown[];
  if (!rule) return { ...mutation, args: [await encryptAllStrings(first, keyring), ...rest] };
  if (Array.isArray(first) || (first !== null && first !== undefined && typeof first !== 'object')) return mutation;
  const { body } = await encryptBodyWithRule((first ?? {}) as Record<string, unknown>, rule, value =>
    encryptField(value, keyring),
  );
  return { ...mutation, args: [body, ...rest] };
}

/**
 * A WebSocket class that encrypts the args of the mutations in Zero's push frames before the
 * frame is sent: by the mutator's client manifest rule, or every string when it has none. Frames leave in the
 * order `send` was called: one that needs no encryption still waits behind an earlier one that
 * is being encrypted. Pings never wait.
 *
 * A frame that cannot be encrypted is not sent: the socket closes and the frames still queued
 * are dropped. Zero reconnects and sends again every mutation the server has not acknowledged,
 * in order, from its own store.
 */
export function createEncryptingWebSocket(Base: typeof WebSocket, getKeyring: KeyringSource): typeof WebSocket {
  return class EncryptingWebSocket extends Base {
    readonly #syncSocket: boolean;
    #pending = 0;
    #tail: Promise<void> = Promise.resolve();
    #closed = false;

    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.#syncSocket = ZERO_SYNC_PATH.test(String(url));
      if (this.#syncSocket) super.addEventListener('close', () => (this.#closed = true));
    }

    send(data: Parameters<WebSocket['send']>[0]): void {
      // A ping must not wait: Zero drops the connection if the pong is late.
      if (!this.#syncSocket || typeof data !== 'string' || data.startsWith('["ping"') || this.readyState !== SOCKET_OPEN) {
        super.send(data);
        return;
      }
      const encrypting = this.#encryptPush(data);
      if (!encrypting && this.#pending === 0) {
        super.send(data);
        return;
      }
      this.#sendInOrder(encrypting ?? Promise.resolve(data));
    }

    /** The frame with its mutations' args encrypted; null when no mutation in it needs that. */
    #encryptPush(data: string): Promise<string> | null {
      if (!data.startsWith('["push"') || getKeyring() === 'disabled') return null;
      const manifest = getClientManifest();
      if (!manifest) return null;
      let frame: [string, { mutations?: PushMutation[] }];
      try {
        frame = JSON.parse(data);
      } catch {
        return null;
      }
      const mutations = frame[1]?.mutations;
      if (!Array.isArray(mutations)) return null;
      if (!mutations.some(mutation => Array.isArray(mutation?.args))) return null;
      const rules = mutations.map(mutation =>
        typeof mutation?.name === 'string' && Array.isArray(mutation.args) ? findMutatorRule(manifest, mutation.name) : undefined,
      );

      // Encryption starts at once (frames overlap); sending stays in call order.
      return (async () => {
        const keyring = await this.#keyringWhenReady();
        if (!keyring || keyring === 'disabled') return data;
        const encrypted = await Promise.all(mutations.map((mutation, index) => encryptMutation(mutation, rules[index], keyring)));
        return JSON.stringify([frame[0], { ...frame[1], mutations: encrypted }, ...frame.slice(2)]);
      })();
    }

    /** The keyring once there is one; null if the socket closes first. */
    async #keyringWhenReady(): Promise<TransitKeyring | 'disabled' | null> {
      for (;;) {
        const keyring = getKeyring();
        if (keyring !== null) return keyring;
        if (this.#closed) return null;
        await new Promise(resolve => setTimeout(resolve, KEYRING_POLL_MS));
      }
    }

    #sendInOrder(ready: Promise<string>): void {
      this.#pending += 1;
      // Awaited by its step below; this keeps an early rejection from being reported as unhandled meanwhile.
      ready.catch(() => undefined);
      this.#tail = this.#tail.then(async () => {
        try {
          const data = await ready;
          if (this.#closed || this.readyState !== SOCKET_OPEN) return;
          Base.prototype.send.call(this, data);
        } catch (error) {
          getCryptoLogger().error(LogEvent.ENCRYPTION_MUTATION_ENCRYPT, {
            outcome: 'failed',
            error: error instanceof Error ? error.message : String(error),
          });
          // A later frame sent without this one would leave a gap in the mutation sequence.
          this.#closed = true;
          this.close();
        } finally {
          this.#pending -= 1;
        }
      });
    }
  };
}

let installed = false;
let currentKeyring: KeyringSource = () => null;
let currentMutationKeyring: KeyringSource | null = null;
let currentEncryptedFields: EncryptedFieldsSource = () => ({});

/**
 * Whether Zero's sync socket encrypts the args of outgoing mutations: the WebSocket is swapped
 * and `installSyncDecryption` got a mutation keyring source. Mutations are then handed to Zero
 * as plaintext.
 */
export function isSyncEncryptionInstalled(): boolean {
  return installed && currentMutationKeyring !== null;
}

/**
 * Swaps the browser's WebSocket for one that decrypts Zero's sync messages and, given
 * `getMutationKeyring`, encrypts the args of its outgoing mutations. That source returns
 * `'disabled'` when mutation args are not encrypted and `null` while the keys are not ready,
 * which holds the mutations that need them. Zero looks up the global WebSocket each time it
 * connects, so call this before the Zero instance is created. Each call replaces the sources;
 * the WebSocket is swapped only once. `getEncryptedFields` gives the paths into json columns to
 * decrypt at; a column's own value is decrypted without it.
 */
export function installSyncDecryption(
  getKeyring: KeyringSource,
  getMutationKeyring?: KeyringSource,
  getEncryptedFields?: EncryptedFieldsSource,
): void {
  currentKeyring = getKeyring;
  currentMutationKeyring = getMutationKeyring ?? null;
  currentEncryptedFields = getEncryptedFields ?? (() => ({}));
  if (installed || typeof globalThis.WebSocket !== 'function') return;
  globalThis.WebSocket = createEncryptingWebSocket(
    createDecryptingWebSocket(globalThis.WebSocket, () => currentKeyring(), () => currentEncryptedFields()),
    () => currentMutationKeyring?.() ?? 'disabled',
  );
  installed = true;
}
