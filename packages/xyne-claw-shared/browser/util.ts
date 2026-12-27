/** 
 * 
 * Human explanation of this file : 
 * 
 * b64url -> convert bytes to url text 
 * unb64url -> text to bytes
 * randomB64url -> random ids
 * 
 * Why this is required : crypto library works on bytes but HTTP carries text 
 * 
 * keySlot function is used to store records in browser IndexedDB as it can store a CryptoKey directly 
 * non-extractable keys
 *
 * fetchData is used to call claw register and status apis  
 */

/** Helpers shared by transit.ts and device.ts (browser-only). */
import { z } from "zod";

export const enc = new TextEncoder();

/** Bytes WebCrypto accepts (an ArrayBuffer-backed view). */
export type Bytes = Uint8Array<ArrayBuffer>;
/** A non-extractable key as IndexedDB gives it back. */
export const CryptoKeySchema = z.custom<CryptoKey>((v) => typeof CryptoKey !== "undefined" && v instanceof CryptoKey);
/** Bytes as IndexedDB gives them back. */
export const BytesSchema = z.custom<Bytes>((v) => v instanceof Uint8Array);
/** claw-auth's reply to a call it refused. */
export const Failure = z.object({ error: z.string() });
const Envelope = z.object({ data: z.unknown() });

export function b64url(bytes: Bytes | ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(s: string): Bytes {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export const randomB64url = (n: number): string => b64url(crypto.getRandomValues(new Uint8Array(n)));

/**
 * One value kept in IndexedDB database `name` (store "keys", key "current"), checked against
 * `schema` when read: a record that doesn't match reads as none.
 */
export function keySlot<S extends z.ZodType>(name: string, schema: S) {
  const run = (mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<unknown> =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore("keys");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).then(
      (db) =>
        new Promise<unknown>((resolve, reject) => {
          const req = op(db.transaction("keys", mode).objectStore("keys"));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }),
    );
  return {
    get: async (): Promise<z.output<S> | undefined> => schema.safeParse(await run("readonly", (s) => s.get("current"))).data,
    put: async (value: z.input<S>): Promise<void> => {
      await run("readwrite", (s) => s.put(value, "current"));
    },
    clear: async (): Promise<void> => {
      await run("readwrite", (s) => s.delete("current"));
    },
  };
}

/** A claw-auth call that failed: its status and `error` (e.g. "no-passkey"). */
export class HttpError extends Error {
  readonly status: number;
  readonly reason: string;

  constructor(status: number, reason: string) {
    super(`HTTP ${status}: ${reason}`);
    this.status = status;
    this.reason = reason;
  }
}

/** claw-auth's `{ data }` reply for `url`, checked against `schema`; a JSON POST when `body` is given. */
export async function fetchData<S extends z.ZodType>(url: string, schema: S, body?: unknown, headers: Record<string, string> = {}): Promise<z.output<S>> {
  const res = await fetch(url, {
    credentials: "include",
    ...(body === undefined ? { headers } : { method: "POST", body: JSON.stringify(body), headers: { ...headers, "Content-Type": "application/json" } }),
  });
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, Failure.safeParse(json).data?.error ?? "failed");
  return schema.parse(Envelope.parse(json).data);
}