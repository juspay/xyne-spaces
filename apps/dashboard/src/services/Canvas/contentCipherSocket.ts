import { waitFor } from 'xstate';
import {
  canvasCipherFor,
  forgetCanvasCipher,
  makeCanvasContentCipher,
  rememberCanvasCipher,
  rewriteSyncMessage,
  type CanvasContentCipher,
} from '@xyne/shared/crypto/canvasContentCipher';
import { unwrapCanvasContentKey, type CanvasContentKeys } from '@xyne/shared/crypto/canvasKeys';
import { fromBase64 } from '@xyne/shared';
import { encryptionActor, getEncryptionState } from '../../machines/encryptionMachine';
import { canvasService, type CanvasOpenRequest, type YSweetAuthToken } from './canvasService';

const { CONNECTING, OPEN, CLOSING, CLOSED } = WebSocket;

export interface CanvasSession {
  token: YSweetAuthToken;
  /** CanvasContentKey as non-extractable keys; null for a legacy plaintext canvas. */
  keys: CanvasContentKeys | null;
  /** The backend runs lazy migrations (CANVAS_CONTENT_ENCRYPTION_ENABLED). */
  migrationEnabled: boolean;
  /** The marker's state vector at ticket time; the Zero row can lag behind it. */
  legacySv?: string;
}

export async function unwrapCanvasContentKeys(
  canvasContentKey: string,
  docId: string,
): Promise<CanvasContentKeys> {
  const { keyring } = getEncryptionState();
  if (!keyring) throw new Error('Transit keys are not ready for this canvas key');
  return unwrapCanvasContentKey(canvasContentKey, docId, keyring);
}

// The transit key opens `canvasContentKey`. A failed bootstrap still lets legacy canvases open.
export const encryptionReady = (): Promise<unknown> =>
  waitFor(encryptionActor, s => s.matches('ready'), { timeout: 10_000 }).catch(() => undefined);

async function fetchCanvasSession(request: CanvasOpenRequest): Promise<CanvasSession> {
  const { canvasContentKey, migrationEnabled, legacySv, ...token } =
    await canvasService.openCanvas(request);
  return {
    token,
    keys: canvasContentKey ? await unwrapCanvasContentKeys(canvasContentKey, token.docId) : null,
    migrationEnabled: migrationEnabled === true,
    ...(legacySv ? { legacySv } : {}),
  };
}

// Tickets live 30 s. Keyed on the keyring too, so a session never outlives the user who opened it.
const SESSION_TTL_MS = 25_000;
const sessions = new Map<string, { keyring: unknown; session: Promise<CanvasSession> }>();
const claimedTickets = new WeakSet<CanvasSession>();

/**
 * `POST /api/canvas/open`, shared by every caller for the same canvas for 25 s; `fresh` skips
 * the share (a socket attempt whose ticket is spent).
 */
export async function openCanvasSession(
  request: CanvasOpenRequest,
  fresh = false,
): Promise<CanvasSession> {
  await encryptionReady();
  const { keyring } = getEncryptionState();
  const cached = sessions.get(request.docId);
  if (!fresh && cached && cached.keyring === keyring) return cached.session;
  const session = fetchCanvasSession(request);
  sessions.set(request.docId, { keyring, session });
  const drop = (): void => {
    if (sessions.get(request.docId)?.session === session) sessions.delete(request.docId);
  };
  session.then(() => setTimeout(drop, SESSION_TTL_MS), drop);
  return session;
}

const fetchedKeys = new Map<
  string,
  { keyring: unknown; keys: Promise<CanvasContentKeys | null> }
>();

/** The key of a canvas this tab has open, else `POST /api/canvas/key`. Null = legacy plaintext. */
export async function canvasKeysFor(canvasId: string): Promise<CanvasContentKeys | null> {
  const open = canvasCipherFor(canvasId);
  if (open) return open.keys;
  await encryptionReady();
  const { keyring } = getEncryptionState();
  const cached = fetchedKeys.get(canvasId);
  if (cached && cached.keyring === keyring) return cached.keys;
  const keys = canvasService
    .getCanvasContentKey(canvasId)
    .then(wrapped => (wrapped ? unwrapCanvasContentKeys(wrapped, canvasId) : null));
  fetchedKeys.set(canvasId, { keyring, keys });
  const drop = (): void => {
    if (fetchedKeys.get(canvasId)?.keys === keys) fetchedKeys.delete(canvasId);
  };
  // A canvas can get its key later: null and failures are not kept.
  void keys.then(k => {
    if (!k) drop();
  }, drop);
  return keys;
}

class ContentCipherSocket {
  binaryType: BinaryType = 'arraybuffer';
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  private readonly ws: WebSocket;
  private readonly cipher: CanvasContentCipher;
  // The rewrite is async: both chains keep messages in order.
  private sendChain = Promise.resolve();
  private recvChain = Promise.resolve();

  constructor(url: string | URL, cipher: CanvasContentCipher) {
    this.cipher = cipher;
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = (ev): void => this.onopen?.(ev);
    this.ws.onmessage = (ev: MessageEvent<ArrayBuffer>): void => {
      this.recvChain = this.recvChain
        .then(async () => {
          const msg = await rewriteSyncMessage(new Uint8Array(ev.data), this.cipher.decryptUpdate);
          this.onmessage?.(new MessageEvent('message', { data: msg.buffer }));
        })
        .catch(() => this.ws.close());
    };
    this.ws.onclose = (ev): void => this.onclose?.(ev);
    this.ws.onerror = (ev): void => this.onerror?.(ev);
  }

  get readyState(): number {
    return this.ws.readyState;
  }

  send(data: Uint8Array<ArrayBuffer>): void {
    this.sendChain = this.sendChain
      .then(async () => {
        const msg = await rewriteSyncMessage(data, this.cipher.encryptUpdate);
        if (this.ws.readyState === OPEN) this.ws.send(msg);
      })
      .catch(() => this.ws.close());
  }

  close(code?: number, reason?: string): void {
    this.ws.close(code, reason);
  }
}

/**
 * Plain frames; only SYNC step2 / update letters and values go through the canvas content cipher.
 * `getLegacySv` is the `_migrating` marker's state vector: items it covers stay plaintext.
 */
export function withContentCipher(
  getTicket: () => Promise<CanvasSession>,
  getLegacySv: () => Uint8Array | undefined,
): {
  getAuthToken: () => Promise<YSweetAuthToken>;
  WebSocketPolyfill: typeof WebSocket;
  /** Drops this provider's hold on the canvas key. */
  forget: () => void;
} {
  const ciphers = new Map<string, CanvasContentCipher>();
  const holder = {};
  let keyed = false;
  let heldDocId: string | null = null;

  // @y-sweet/client calls `new WebSocketPolyfill(url)` with the ticket that getAuthToken returned.
  function WebSocketPolyfill(url: string | URL): unknown {
    const ticket = new URL(url).searchParams.get('token') ?? '';
    const cipher = ciphers.get(ticket);
    ciphers.delete(ticket);
    if (cipher) return new ContentCipherSocket(url, cipher);
    // Plain letters must never reach the doc of a content-encrypted canvas.
    if (keyed) throw new Error('A content-encrypted canvas got a plain socket');
    return new WebSocket(url);
  }
  Object.assign(WebSocketPolyfill, { CONNECTING, OPEN, CLOSING, CLOSED });

  return {
    getAuthToken: async (): Promise<YSweetAuthToken> => {
      let session = await getTicket();
      // The ticket is single use: only the first socket gets it, a later one fetches its own.
      if (claimedTickets.has(session)) session = await getTicket();
      claimedTickets.add(session);
      const { token, keys } = session;
      ciphers.clear();
      if (!keys) {
        if (keyed) throw new Error('A content-encrypted canvas got a ticket without its key');
        return token;
      }
      keyed = true;
      const cipher = await makeCanvasContentCipher(
        keys,
        session.legacySv ? fromBase64(session.legacySv) : getLegacySv(),
      );
      heldDocId = token.docId;
      rememberCanvasCipher(token.docId, holder, cipher);
      if (token.token) ciphers.set(token.token, cipher);
      return token;
    },
    WebSocketPolyfill: WebSocketPolyfill as unknown as typeof WebSocket,
    forget: (): void => {
      if (heldDocId) forgetCanvasCipher(heldDocId, holder);
    },
  };
}
