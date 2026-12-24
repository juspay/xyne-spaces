import { createDecryptingWebSocket } from '@xyne/shared';
import type { SyncKeyring } from '@xyne/shared';

type EncryptedFieldsSource = NonNullable<Parameters<typeof createDecryptingWebSocket>[2]>;
type EncryptedFields = ReturnType<EncryptedFieldsSource>;

type SocketConstructor = new (
  url: string | URL,
  protocols?: string | string[],
  options?: { headers?: Record<string, string> },
) => WebSocket;

/** Zero's sync socket, e.g. `wss://host/sync/v51/connect?...`. */
const ZERO_SYNC_PATH = /\/sync\/v\d+\/connect/;
const CLOSE_NORMAL = 1000;

let installed = false;
let currentKeyring: SyncKeyring = null;
let currentEncryptedFields: EncryptedFields = {};

/** The one part of the DOM's MessageEvent the shared socket needs; React Native has no global one. */
class SyncMessageEvent extends Event {
  readonly data: unknown;

  constructor(type: string, init: { data?: unknown } = {}) {
    super(type);
    this.data = init.data;
  }
}

/**
 * The app's socket (the native mTLS one, or React Native's own) as the EventTarget the shared
 * decrypting socket extends, which neither can be: the mTLS socket passes plain objects to its
 * listeners, so they cannot be held back until a message is decrypted.
 */
const syncSocketOver = (Socket: SocketConstructor): typeof WebSocket =>
  class SyncSocket extends EventTarget {
    /** Zero reads its connection id from it on every open and close. */
    readonly url: string;
    readonly #socket: WebSocket;
    #closed = false;

    constructor(url: string | URL, protocols?: string | string[]) {
      super();
      this.url = String(url);
      this.#socket = new Socket(url, protocols);
      this.#socket.addEventListener('open', () => this.dispatchEvent(new Event('open')));
      this.#socket.addEventListener('error', () => this.dispatchEvent(new Event('error')));
      this.#socket.addEventListener('message', ({ data }) => {
        if (!this.#closed) this.dispatchEvent(new SyncMessageEvent('message', { data }));
      });
      this.#socket.addEventListener('close', ({ code, reason, wasClean }) =>
        this.#dispatchClose({ code, reason, wasClean }),
      );
    }

    get readyState(): number {
      return this.#socket.readyState;
    }

    send(data: string): void {
      this.#socket.send(data);
    }

    close(code = CLOSE_NORMAL, reason = ''): void {
      this.#socket.close(code, reason);
      // A native socket may not report a close the app asked for, and Zero reconnects on it.
      setTimeout(() => this.#dispatchClose({ code, reason, wasClean: true }), 0);
    }

    #dispatchClose(detail: { code: number; reason: string; wasClean: boolean }): void {
      if (this.#closed) return;
      this.#closed = true;
      this.dispatchEvent(Object.assign(new Event('close'), detail));
    }
  } as unknown as typeof WebSocket;

/** The keys and field list the sync socket decrypts with; `'disabled'` lets messages through as they are. */
export function setSyncDecryption(keyring: SyncKeyring, encryptedFields: EncryptedFields): void {
  currentKeyring = keyring;
  currentEncryptedFields = encryptedFields;
}

/**
 * Decrypts Zero's rows as they arrive, as the dashboard does: a message that fails is retried,
 * then fetched again over a new connection, and only then stored encrypted, which the chat shows
 * as a placeholder. Call it after the mTLS transport is set up, which replaces the global
 * WebSocket too, and before Zero is created. Mutations are still encrypted by `useZero`.
 */
export function installSyncDecryption(): void {
  if (installed) return;
  installed = true;

  const Socket = globalThis.WebSocket as unknown as SocketConstructor;
  globalThis.MessageEvent ??= SyncMessageEvent as unknown as typeof MessageEvent;
  const DecryptingSocket = createDecryptingWebSocket(
    syncSocketOver(Socket),
    () => currentKeyring,
    () => currentEncryptedFields,
  );

  const AppWebSocket = function (
    url: string | URL,
    protocols?: string | string[],
    options?: { headers?: Record<string, string> },
  ): WebSocket {
    return ZERO_SYNC_PATH.test(String(url))
      ? new DecryptingSocket(url, protocols)
      : new Socket(url, protocols, options);
  };
  const { CONNECTING, OPEN, CLOSING, CLOSED, prototype } = globalThis.WebSocket;
  globalThis.WebSocket = Object.assign(AppWebSocket, {
    CONNECTING,
    OPEN,
    CLOSING,
    CLOSED,
    prototype,
  }) as unknown as typeof WebSocket;
}
