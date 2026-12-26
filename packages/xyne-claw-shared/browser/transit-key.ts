/** This browser's transit key (transit.ts): replies and opened history are encrypted to it. */
import { z } from "zod";
import { BytesSchema, CryptoKeySchema, keySlot, randomB64url } from "./util";

/** This profile's transit key as kept in IndexedDB; `point` is the uncompressed public point. */
const BrowserKey = z.object({ id: z.string(), privateKey: CryptoKeySchema, point: BytesSchema });
export type BrowserKey = z.infer<typeof BrowserKey>;

const NAME = "xyne-claw-transit";
const slot = keySlot(NAME, BrowserKey);
/** Used when IndexedDB is unavailable: one per page. */
let unstored: BrowserKey | undefined;
/** The keys this page or worker has used, by id: what was encrypted to one stays readable here when it is dropped. */
const used = new Map<string, BrowserKey>();
let last: Promise<unknown> = Promise.resolve();

/**
 * Reading, making and dropping the key happen one after the other, in this page and, with the
 * lock, in the profile's other tabs and workers: a key being made isn't stored after a drop.
 */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  const done = last.then((): Promise<T> => (locks ? (locks.request(NAME, work) as Promise<T>) : work()));
  last = done.catch(() => undefined);
  return done;
}

async function newKey(): Promise<BrowserKey> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])) as CryptoKeyPair;
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { id: randomB64url(12), privateKey: pair.privateKey, point };
}

/** This profile's key: from IndexedDB, else made and kept there. Read each time, as another tab or worker may have dropped it. */
export async function browserKey(): Promise<BrowserKey | null> {
  if (!globalThis.crypto?.subtle) return null;
  const key = await inTurn(async () => {
    try {
      const kept = await slot.get();
      if (kept) return kept;
      const key = await newKey();
      await slot.put(key);
      return key;
    } catch {
      unstored ??= await newKey().catch(() => undefined);
      return unstored ?? null;
    }
  });
  if (key) used.set(key.id, key);
  return key;
}

/** The key `id`, when this page or worker has used it. */
export const usedKey = (id: string): BrowserKey | undefined => used.get(id);

/** Drops the key together with the device (device.ts forgetDevice); the next use makes a new one. */
export function forgetTransitKey(): Promise<void> {
  return inTurn(async () => {
    unstored = undefined;
    await slot.clear();
  });
}
