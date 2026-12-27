/**
 * A file kept in the data plane's file store (xyne-claw-encryption src/plane/file_store.rs), opened
 * in this browser: signed for by its device, relayed by claw-auth encrypted to this browser's key,
 * and decrypted here piece by piece. Browser-only, like transit.ts; the dashboard and Claw's web
 * app both use it.
 *
 *   reply header  `x-claw-file`: base64url JSON { keyId, epk, about }; `about` is the sealed
 *                 { name?, mimeType, size }
 *   reply body    "XEF1" ‖ key id length ‖ key id ‖ piece size ‖ file id, then per piece
 *                 iv ‖ ciphertext ‖ tag with AAD header ‖ index ‖ whether it is the last
 */
import { z } from "zod";
import { fileOpenSignature } from "./device";
import { openingKey, aesOpen } from "./sealed-box";
import { browserKey, publicKey } from "./transit";
import { b64url, enc, Failure, HttpError, unb64url, type Bytes } from "./util";

const FILE_INFO = "claw-file-open/v1";
const PIECE = 1024 * 1024;
const PIECE_OVERHEAD = 12 + 16;
/** One below what the data plane opens at once for one person (OWNER_MAX_OPEN). */
const AT_ONCE = 3;
/** Waits before asking again when the data plane is busy with other files. */
const BUSY_WAITS_MS = [500, 1500, 4000];

const Reply = z.object({ keyId: z.string(), epk: z.string(), about: z.string() });
const About = z.object({ name: z.string().nullish(), mimeType: z.string(), size: z.number() });
const readJson = <S extends z.ZodType>(schema: S, bytes: Bytes): z.output<S> => schema.parse(JSON.parse(new TextDecoder().decode(bytes)));

/** A file of one's own by its id; a published app's file with `app`, a shared design's with `design` (the link's token). */
export interface ClawFileAsk {
  /** claw-auth's `…/api/v1`. */
  baseUrl: string;
  headers?: Record<string, string>;
  id: string;
  app?: string | undefined;
  design?: string | undefined;
  signal?: AbortSignal | undefined;
}
export interface ClawFile {
  /** Absent when the file was stored without one. */
  name?: string | undefined;
  mimeType: string;
  blob: Blob;
}

let open = 0;
const waiting: Array<() => void> = [];

/** `work` once fewer than AT_ONCE others run. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (open >= AT_ONCE) await new Promise<void>((next) => waiting.push(next));
  else open += 1;
  try {
    return await work();
  } finally {
    // The place goes straight to the next in line, if any.
    const next = waiting.shift();
    if (next) next();
    else open -= 1;
  }
}

/** The header of file `id`'s container under the answer key. */
function containerHeader(id: string): Bytes {
  const fileId = (id.slice(2).match(/../g) ?? []).map((pair) => parseInt(pair, 16));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, PIECE);
  return new Uint8Array([...enc.encode("XEF1"), 4, ...enc.encode("bk-1"), ...size, ...fileId]);
}

const broken = () => new Error("The file could not be opened. Try again.");

/** Reads exactly as many bytes as asked for; fewer only at the end. */
function reader(body: ReadableStream<Bytes>) {
  const from = body.getReader();
  let held: Bytes[] = [];
  let length = 0;
  return {
    async take(n: number): Promise<Bytes> {
      while (length < n) {
        const { done, value } = await from.read();
        if (done) break;
        held.push(value);
        length += value.length;
      }
      const all = new Uint8Array(length);
      let at = 0;
      for (const part of held) {
        all.set(part, at);
        at += part.length;
      }
      const rest = all.slice(n);
      held = [rest];
      length = rest.length;
      return all.slice(0, n);
    },
    cancel: () => from.cancel().catch(() => undefined),
  };
}

/** The container's plain bytes: only whole, in order, and of `size`. */
async function openPieces(body: ReadableStream<Bytes>, key: CryptoKey, id: string, size: number): Promise<Bytes[]> {
  const header = containerHeader(id);
  const from = reader(body);
  try {
    if ((await from.take(header.length)).some((b, i) => b !== header[i])) throw broken();
    const pieces: Bytes[] = [];
    const count = Math.max(1, Math.ceil(size / PIECE));
    for (let index = 0; index < count; index++) {
      const last = index === count - 1;
      const length = (last ? size - index * PIECE : PIECE) + PIECE_OVERHEAD;
      const sealed = await from.take(length);
      if (sealed.length !== length) throw broken();
      const aad = new Uint8Array(header.length + 5);
      aad.set(header);
      new DataView(aad.buffer).setUint32(header.length, index);
      aad[header.length + 4] = last ? 1 : 0;
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.slice(0, 12), additionalData: aad }, key, sealed.slice(12)).catch(() => Promise.reject(broken()));
      pieces.push(new Uint8Array(plain));
    }
    if ((await from.take(1)).length > 0) throw broken();
    return pieces;
  } finally {
    void from.cancel();
  }
}

/**
 * Opens a stored file. Rejects with HttpError ("device-not-approved" when this browser has no
 * approved device, "file-unavailable" when the person may not open it or it is gone).
 */
export function openClawFile(ask: ClawFileAsk): Promise<ClawFile> {
  return inTurn(async () => {
    const own = await browserKey();
    if (!own) throw new Error("This browser can't open encrypted files. Use Chrome, Safari or Edge.");
    const request = async () => {
      const deviceSignature = await fileOpenSignature(ask.id, publicKey(own));
      const { id, app, design } = ask;
      return fetch(`${ask.baseUrl}/files/open`, {
        method: "POST",
        credentials: "include",
        headers: { ...ask.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ id, app, design, key: { id: own.id, publicKey: b64url(own.point) }, deviceSignature }),
        ...(ask.signal ? { signal: ask.signal } : {}),
      });
    };
    let res = await request();
    for (const wait of BUSY_WAITS_MS) {
      if (res.status !== 429 && res.status !== 503) break;
      await new Promise((r) => setTimeout(r, wait));
      res = await request();
    }
    if (!res.ok) throw new HttpError(res.status, Failure.safeParse(await res.json().catch(() => ({}))).data?.error ?? "failed");
    const header = res.headers.get("x-claw-file");
    if (!header || !res.body) throw broken();
    const reply = readJson(Reply, unb64url(header));
    if (reply.keyId !== own.id) throw broken();
    const key = await openingKey(own.privateKey, own.point, unb64url(reply.epk), FILE_INFO);
    // Bound to the file's id, as the container's header is: another file's answer doesn't open.
    const about = readJson(About, await aesOpen(key, `${FILE_INFO}|${ask.id}`, unb64url(reply.about)).catch(() => Promise.reject(broken())));
    const pieces = await openPieces(res.body as ReadableStream<Bytes>, key, ask.id, about.size);
    return { name: about.name ?? undefined, mimeType: about.mimeType, blob: new Blob(pieces, { type: about.mimeType }) };
  });
}
