import * as Y from 'yjs';
import type { CanvasContentKeys } from './canvasKeys.js';
import { fromBase64, toBase64 } from './keyring.js';

// Canvas content encryption: letters and content values of a Yjs v1 update are encrypted with
// the canvas key, ids and layout unchanged, so Y-Sweet merges without reading them.
// Must match the encryption service's canvas cipher exactly.

const N = 0x10000 - 0x800;

const mixUnit = (u: number, p: number, dir: 1 | -1): number => {
  if (u >= 0xd800 && u <= 0xdfff) {
    const base = u < 0xdc00 ? 0xd800 : 0xdc00;
    return base + ((u - base + dir * (p % 1024) + 1024) % 1024);
  }
  const idx = u < 0xd800 ? u : u - 0x800;
  const o = (idx + dir * (p % N) + N) % N;
  return o < 0xd800 ? o : o + 0x800;
};

export interface CanvasContentCipher {
  encryptUpdate: (update: Uint8Array) => Promise<Uint8Array>;
  decryptUpdate: (update: Uint8Array) => Promise<Uint8Array>;
  keys: CanvasContentKeys;
  /** The `_migrating` state vector this cipher passes through, if any. */
  legacySv: Uint8Array | undefined;
}

// The keys of the canvases this tab has open, per holder (provider): one holder's cleanup must not
// drop the key another still uses. In memory only, non-extractable.
const openedCanvases = new Map<string, Map<object, CanvasContentCipher>>();
export const rememberCanvasCipher = (
  docId: string,
  holder: object,
  cipher: CanvasContentCipher,
): void => {
  const held = openedCanvases.get(docId) ?? new Map<object, CanvasContentCipher>();
  held.set(holder, cipher);
  openedCanvases.set(docId, held);
};
export const canvasCipherFor = (docId: string): CanvasContentCipher | undefined =>
  [...(openedCanvases.get(docId)?.values() ?? [])].pop();
export const forgetCanvasCipher = (docId: string, holder: object): void => {
  const held = openedCanvases.get(docId);
  held?.delete(holder);
  if (held && !held.size) openedCanvases.delete(docId);
};

/**
 * `legacySv` (the `_migrating` marker's state vector): items it covers are legacy plaintext and
 * pass through both ways.
 */
export async function makeCanvasContentCipher(
  keys: CanvasContentKeys,
  legacySv?: Uint8Array,
): Promise<CanvasContentCipher> {
  const { canvasId: docId, ctr: ctrKey, gcm: gcmKey } = keys;
  const legacy = legacySv ? Y.decodeStateVector(legacySv) : new Map<number, number>();
  const plainBelow = (client: number): number => legacy.get(client) ?? 0;
  const docTag = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(docId)),
  ).slice(0, 8);

  // WebCrypto has no AES-ECB. AES-CTR over zeros with the pad block as counter gives AES(block),
  // and the clock is the counter's low 32 bits: one call gives the pads of n letters.
  const pads = async (client: number, clock: number, n: number): Promise<DataView> => {
    const counter = new Uint8Array(16);
    counter.set(docTag, 0);
    const view = new DataView(counter.buffer);
    view.setUint32(8, client >>> 0);
    view.setUint32(12, clock >>> 0);
    const out = await crypto.subtle.encrypt(
      { name: 'AES-CTR', counter, length: 32 },
      ctrKey,
      new Uint8Array(16 * n),
    );
    return new DataView(out);
  };

  const mixStr = async (
    str: string,
    client: number,
    clock: number,
    dir: 1 | -1,
  ): Promise<string> => {
    if (!str.length) return str;
    const p = await pads(client, clock, str.length);
    const units = new Array<number>(str.length);
    for (let i = 0; i < str.length; i++)
      units[i] = mixUnit(str.charCodeAt(i), p.getUint32(16 * i), dir);
    let out = '';
    for (let i = 0; i < units.length; i += 4096)
      out += String.fromCharCode(...units.slice(i, i + 4096));
    return out;
  };

  const aadOf = (aad: string): Uint8Array<ArrayBuffer> =>
    new TextEncoder().encode(`${docId}|${aad}`);

  const seal = async (v: string, aad: string): Promise<string> => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: aadOf(aad) },
        gcmKey,
        new TextEncoder().encode(v),
      ),
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return `ENC:${toBase64(out)}`;
  };

  // A plain string in an encrypted canvas is refused: Y-Sweet could have put it there.
  const open = async (v: string, aad: string): Promise<string> => {
    if (!v.startsWith('ENC:')) throw new Error('Canvas value is not encrypted');
    const b = fromBase64(v.slice(4));
    const pt = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b.slice(0, 12), additionalData: aadOf(aad) },
      gcmKey,
      b.slice(12),
    );
    return new TextDecoder().decode(pt);
  };

  const deep = async (
    v: unknown,
    fn: (s: string, aad: string) => Promise<string>,
    aad: string,
  ): Promise<unknown> => {
    if (typeof v === 'string') return fn(v, aad);
    if (Array.isArray(v)) return Promise.all(v.map((x, i) => deep(x, fn, `${aad}/${i}`)));
    if (v && typeof v === 'object') {
      const entries = await Promise.all(
        Object.entries(v).map(async ([k, x]) => [k, await deep(x, fn, `${aad}/${k}`)] as const),
      );
      return Object.fromEntries(entries);
    }
    return v;
  };

  const transform =
    (dir: 1 | -1) =>
    async (item: Y.Item): Promise<void> => {
      const c = item.content;
      const { client, clock } = item.id;
      const fn = dir > 0 ? seal : open;
      const skip = Math.max(0, plainBelow(client) - clock);
      // the letter cipher has no form for these, as in the encryption service.
      const opaque =
        c instanceof Y.ContentEmbed || c instanceof Y.ContentBinary || c instanceof Y.ContentJSON;
      if (dir > 0 && opaque && skip < c.getLength())
        throw new Error('Canvas content of this kind cannot be encrypted');
      if (c instanceof Y.ContentString)
        c.str = c.str.slice(0, skip) + (await mixStr(c.str.slice(skip), client, clock + skip, dir));
      else if (c instanceof Y.ContentAny)
        c.arr = await Promise.all(
          c.arr.map((v, i) => (i < skip ? v : deep(v, fn, `${client}:${clock + i}`))),
        );
      else if (c instanceof Y.ContentFormat && !skip)
        c.value = (await deep(c.value, fn, `${client}:${clock}`)) as object;
    };

  return {
    encryptUpdate: u => rewriteUpdate(u, transform(1)),
    decryptUpdate: u => rewriteUpdate(u, transform(-1)),
    keys,
    legacySv,
  };
}

/**
 * Rewrites every item's content of a v1 update, ids unchanged, with yjs exports only
 * (decodeUpdate + Item.write + UpdateEncoderV1, the layout of yjs's convertUpdateFormat).
 * The result drops the 0x20 parentSub hint bit on items with an origin, which yjs and yrs ignore.
 */
export async function rewriteUpdate(
  update: Uint8Array,
  fn: (item: Y.Item) => Promise<void>,
): Promise<Uint8Array> {
  const { structs, ds } = Y.decodeUpdate(update);
  await Promise.all(structs.flatMap(s => (s instanceof Y.Item ? [fn(s)] : [])));
  const enc = new Y.UpdateEncoderV1();
  const groups = new Map<number, typeof structs>();
  for (const s of structs) {
    const g = groups.get(s.id.client);
    if (g) g.push(s);
    else groups.set(s.id.client, [s]);
  }
  enc.writeLen(groups.size);
  for (const [client, ss] of groups) {
    enc.writeLen(ss.length);
    enc.writeClient(client);
    enc.writeLen(ss[0]?.id.clock ?? 0);
    for (const s of ss) s.write(enc, 0);
  }
  enc.writeLen(ds.clients.size);
  [...ds.clients.entries()]
    .sort((a, b) => b[0] - a[0])
    .forEach(([client, items]) => {
      enc.resetDsCurVal();
      enc.writeLen(client);
      enc.writeLen(items.length);
      for (const it of items) {
        enc.writeDsClock(it.clock);
        enc.writeDsLen(it.len);
      }
    });
  return enc.toUint8Array();
}

const readVarUint = (b: Uint8Array, pos: number): [number, number] => {
  let n = 0;
  let mult = 1;
  for (;;) {
    const byte = b[pos++];
    if (byte === undefined) throw new Error('Truncated sync message');
    n += (byte & 0x7f) * mult;
    if (byte < 0x80) return [n, pos];
    mult *= 128;
  }
};

const writeVarUint = (out: number[], n: number): void => {
  while (n > 0x7f) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
};

const MESSAGE_SYNC = 0;
const SYNC_STEP2 = 1;
const SYNC_UPDATE = 2;

/**
 * Applies `fn` to the update inside a y-protocols SyncStep2 (0/1) or update (0/2) message.
 * Every other message (SyncStep1, awareness, query awareness, 102 sync status) passes through.
 */
export async function rewriteSyncMessage(
  msg: Uint8Array<ArrayBuffer>,
  fn: (update: Uint8Array) => Promise<Uint8Array>,
): Promise<Uint8Array<ArrayBuffer>> {
  const [type, p1] = readVarUint(msg, 0);
  if (type !== MESSAGE_SYNC) return msg;
  const [sub, p2] = readVarUint(msg, p1);
  if (sub !== SYNC_STEP2 && sub !== SYNC_UPDATE) return msg;
  const [len, p3] = readVarUint(msg, p2);
  if (p3 + len !== msg.length) throw new Error('Unexpected sync message length');
  const update = await fn(msg.subarray(p3));
  const head: number[] = [MESSAGE_SYNC, sub];
  writeVarUint(head, update.length);
  const out = new Uint8Array(head.length + update.length);
  out.set(head, 0);
  out.set(update, head.length);
  return out;
}
