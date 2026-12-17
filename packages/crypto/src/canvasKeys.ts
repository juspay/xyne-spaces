import { fromBase64, type TransitKeyring } from './keyring.js';
import { getTransitPlatform } from './transit-platform.js';

/** CanvasContentKey as non-extractable keys, plus the keys derived from it. */
export interface CanvasContentKeys {
  canvasId: string;
  ctr: CryptoKey;
  gcm: CryptoKey;
  /** HKDF(CanvasContentKey, "canvas-hash/v1"), for version contentHash. */
  hmac: CryptoKey;
  /** HKDF(CanvasContentKey, "canvas-offline/v1"), for the y-sweet IndexedDB cache. */
  offline: CryptoKey;
}

const derive = (
  base: CryptoKey,
  info: string,
  alg: HmacImportParams | AesKeyAlgorithm,
  usages: KeyUsage[],
): Promise<CryptoKey> =>
  crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      info: new TextEncoder().encode(info),
    },
    base,
    alg,
    false,
    usages,
  );

/** `opened` is the transit-opened `{"canvasId","key"}`. No raw key bytes leave this function. */
export async function openCanvasContentKeys(opened: string, canvasId: string): Promise<CanvasContentKeys> {
  const { canvasId: id, key } = JSON.parse(opened) as {
    canvasId?: string;
    key?: string;
  };
  if (id !== canvasId || !key) throw new Error('Canvas key is not for this canvas');
  const raw = fromBase64(key);
  try {
    const [ctr, gcm, base] = await Promise.all([
      crypto.subtle.importKey('raw', raw, 'AES-CTR', false, ['encrypt']),
      crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']),
      crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']),
    ]);
    const [hmac, offline] = await Promise.all([
      derive(base, 'canvas-hash/v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
      derive(base, 'canvas-offline/v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
    ]);
    return { canvasId, ctr, gcm, hmac, offline };
  } finally {
    raw.fill(0);
  }
}

const CANVAS_OPEN_KEY = /^CK:v1\|(tk-\d+)\|([A-Za-z0-9+/]+={0,2})$/;

/** opens `canvasContentKey` (`CK:v1|tk-N|iv‖ct‖tag`, AAD canvasId) with the session's transit pair. */
export async function unwrapCanvasContentKey(
  wrapped: string,
  canvasId: string,
  keyring: TransitKeyring,
): Promise<CanvasContentKeys> {
  const m = CANVAS_OPEN_KEY.exec(wrapped);
  if (!m) throw new Error('Not a canvas open key');
  const key = await keyring.canvasOpenKey(m[1]!, canvasId);
  const b = fromBase64(m[2]!);
  const pt = await getTransitPlatform().crypto.decrypt(
    key,
    b.slice(0, 12),
    b.slice(12),
    new TextEncoder().encode(canvasId),
  );
  try {
    return await openCanvasContentKeys(new TextDecoder().decode(pt), canvasId);
  } finally {
    pt.fill(0);
  }
}
