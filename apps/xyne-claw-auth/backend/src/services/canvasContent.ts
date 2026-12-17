// TODO(claw-enc): move to the claw encryption service
// Interim: claw-auth holds CanvasContentKey only as a grant wrapped to its pinned key (role `claw`).
// The backend serves and stores ciphertext only. There is no decrypt route.
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import * as Y from "yjs";
import { openCanvasContentKeys, type CanvasContentKeys } from "@xyne/shared/crypto/canvasKeys";
import {
  isCanvasChunk,
  isEncryptedBlob,
  openCanvasChunk,
  openCanvasContent,
  sealCanvasContent,
  stateHash,
  type CanvasBlob,
  type CanvasDbContent,
} from "@xyne/shared/crypto/canvasBlob";
import { makeCanvasContentCipher } from "@xyne/shared/crypto/canvasContentCipher";
import { CONFIG } from "../config.js";
import { HttpError } from "../lib/http.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { serviceAuthHeaders } from "../lib/service-assertion.js";
import { createLogger } from "../logger.js";
import type { SectionAction } from "@xyne/shared/canvas/markdownSection";
import type { LooseBlock } from "./canvasMarkdown.js";

// ── Pinned key and grant  ──

interface PinnedKey { version: number; privateKey: Buffer; point: Buffer; servers: Map<number, Buffer> }
let pinned: PinnedKey | null | undefined;

function pinnedKey(): PinnedKey | null {
  if (pinned !== undefined) return pinned;
  if (!CONFIG.canvasClientKey || !CONFIG.encProxyServerKeys || !CONFIG.encryptionServiceUrl) return (pinned = null);
  const [v, hex] = CONFIG.canvasClientKey.trim().split(":");
  if (!v || !/^\d+$/.test(v) || !hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("CLAW_CANVAS_CLIENT_KEY must be <version>:<64 hex P-256 scalar>");
  }
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(hex, "hex"));
  const servers = new Map<number, Buffer>();
  for (const entry of CONFIG.encProxyServerKeys.split(",").map((e) => e.trim()).filter(Boolean)) {
    const [sv, b64] = entry.split(":");
    const point = Buffer.from(b64 ?? "", "base64");
    if (!sv || !/^\d+$/.test(sv) || point.length !== 65) throw new Error("ENC_PROXY_SERVER_KEYS must be <version>:<base64 point>,...");
    servers.set(Number(sv), point);
  }
  return (pinned = { version: Number(v), privateKey: ecdh.getPrivateKey(), point: ecdh.getPublicKey(), servers });
}

/** grantKey = HKDF-SHA256(ECDH, salt clientPoint‖serverPoint, info "canvas-content/v1"‖canvasId); grant = iv‖ct‖tag. */
function openCanvasGrant(
  key: { privateKey: Buffer; point: Buffer },
  serverPoint: Buffer,
  canvasId: string,
  grant: string,
  now = Date.now(),
): { key: string; exp: number } {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(key.privateKey);
  const shared = ecdh.computeSecret(serverPoint);
  const grantKey = Buffer.from(
    hkdfSync("sha256", shared, Buffer.concat([key.point, serverPoint]), Buffer.from(`canvas-content/v1${canvasId}`), 32),
  );
  shared.fill(0);
  const raw = Buffer.from(grant, "base64");
  try {
    const d = createDecipheriv("aes-256-gcm", grantKey, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(raw.length - 16));
    const g = JSON.parse(Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8")) as {
      k?: unknown; canvas?: unknown; exp?: unknown;
    };
    if (g.canvas !== canvasId || typeof g.k !== "string" || typeof g.exp !== "number" || g.exp <= now) {
      throw new Error("Canvas grant is for another canvas or has expired");
    }
    return { key: g.k, exp: g.exp };
  } finally {
    grantKey.fill(0);
  }
}

/**
 * CanvasContentKey as non-extractable keys. null = no key:
 * a legacy plaintext canvas, or a deployment without claw canvas encryption.
 */
export async function getCanvasContentKey(workspaceId: string, canvasId: string): Promise<CanvasContentKeys | null> {
  const pin = pinnedKey();
  if (!pin) return null;
  const res = await internalFetch(
    `${CONFIG.encryptionServiceUrl}/internal/encryption/canvas/service-key`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, canvasId, proxyClient: { role: "claw", version: pin.version } }),
    },
    { timeoutMs: 10_000 },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 404 && text.includes("CANVAS_KEY_NOT_FOUND")) return null;
    throw new HttpError(502, `Encryption service canvas/service-key answered ${res.status}`);
  }
  const { grant, keyVersion } = (await res.json()) as { grant: string; keyVersion: number };
  const serverPoint = pin.servers.get(keyVersion);
  if (!serverPoint) throw new HttpError(502, `Encryption service key ${keyVersion} is not pinned`);
  const { key } = openCanvasGrant(pin, serverPoint, canvasId, grant, Date.now());
  return openCanvasContentKeys(JSON.stringify({ canvasId, key }), canvasId);
}

/** Spaces' transit field: `ENC:v1|tk-<server key version>|base64(iv || ct || tag)`. */
const TRANSIT_FIELD = /^ENC:v1\|tk-(\d{1,9})\|([A-Za-z0-9+/]+={0,2})$/;

/** The header that asks Spaces to seal an answer to claw-auth's pinned key: the `claw` lane of its version. */
export function clawLaneHeaders(): Record<string, string> {
  const pin = pinnedKey();
  return pin ? { "x-claw-transit-lane": String(pin.version) } : {};
}

/**
 * A field Spaces sealed to claw-auth's lane, opened: key = HKDF-SHA256(ECDH, salt clientPoint‖serverPoint,
 * info "transit/v1"), as encryption-rust's transit keys. Anything else comes back as it is.
 */
export function openLaneField(value: unknown): unknown {
  const m = typeof value === "string" ? TRANSIT_FIELD.exec(value) : null;
  const pin = pinnedKey();
  if (!m || !pin) return value;
  const serverPoint = pin.servers.get(Number(m[1]));
  if (!serverPoint) throw new HttpError(502, `Encryption service key ${m[1]} is not pinned`);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(pin.privateKey);
  const shared = ecdh.computeSecret(serverPoint);
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([pin.point, serverPoint]), Buffer.from("transit/v1"), 32));
  shared.fill(0);
  const raw = Buffer.from(m[2]!, "base64");
  try {
    const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8");
  } finally {
    key.fill(0);
  }
}

/** A keyed canvas's content as Spaces answers a reader: the blob as JSON sealed to claw-auth's lane, `rev` beside it. */
export function openSealedCanvasContent(content: unknown, rev?: number): CanvasBlob | null {
  if (typeof content !== "string") return (content ?? null) as CanvasBlob | null;
  const blob = JSON.parse(openLaneField(content) as string) as CanvasBlob;
  return typeof rev === "number" ? { ...blob, rev } : blob;
}

const noKey = (): HttpError => new HttpError(409, "Canvas is encrypted but no key is available", "CANVAS_KEY_NOT_FOUND");

export async function decryptCanvasBlob(
  workspaceId: string,
  canvasId: string,
  blob: CanvasBlob,
): Promise<CanvasDbContent> {
  const keys = await getCanvasContentKey(workspaceId, canvasId);
  if (!keys) throw noKey();
  return openCanvasContent(keys, canvasId, blob);
}

const log = createLogger("canvas-content");
const CANVAS_CHUNK_FIELDS = ["chunks", "claw_chunks", "chunks_summary"];

/**
 * Opens the canvas-key chunks (`CC:v1|…`) of the hits in a Vespa search response, in place, with one key fetch per
 * canvas. A chunk that does not open is dropped, never returned as ciphertext.
 */
export async function openCanvasChunks(
  res: unknown,
  workspaceId: string | undefined,
  getKeys: typeof getCanvasContentKey = getCanvasContentKey,
): Promise<void> {
  const hits: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const { fields, children } = node as { fields?: Record<string, unknown>; children?: unknown };
    if (fields && CANVAS_CHUNK_FIELDS.some((k) => Array.isArray(fields[k]) && fields[k].some(isCanvasChunk))) hits.push(fields);
    if (Array.isArray(children)) children.forEach(walk);
  };
  walk((res as { root?: unknown } | null)?.root);

  const keys = new Map<string, Promise<CanvasContentKeys | null>>();
  await Promise.all(hits.map(async (f) => {
    const canvasId = String(f["docId"] ?? "");
    let pending = keys.get(canvasId);
    if (!pending) {
      pending = workspaceId && canvasId ? getKeys(workspaceId, canvasId).catch(() => null) : Promise.resolve(null);
      keys.set(canvasId, pending);
    }
    const key = await pending;
    let dropped = 0;
    for (const name of CANVAS_CHUNK_FIELDS) {
      const v = f[name];
      if (!Array.isArray(v)) continue;
      const opened = await Promise.all(v.map(async (c: unknown) => {
        if (!isCanvasChunk(c)) return c;
        if (key) {
          try { return await openCanvasChunk(key, canvasId, c); } catch { /* dropped below */ }
        }
        dropped++;
        return undefined;
      }));
      f[name] = opened.filter((c) => c !== undefined);
    }
    if (dropped > 0) log.warn(`canvas ${canvasId}: ${dropped} search chunk(s) did not open, dropped`);
  }));
}

// ── Backend: claw-auth's service assertion + acting user ──

/** `null` acts as the canvas creator (`?as=creator`), as the backend desk callback did. `undefined`: no user. */
type Actor = string | null | undefined;

/** Authorizes forEdit reads and edits by the SDLC rules of the old section routes instead of canvas ACL. */
export type SdlcScope =
  | { artifact: true }
  | { wiki: { workspaceId?: string; channelId: string; repoId?: string; generationCommit?: string } };

interface BackendCanvas {
  id: string;
  workspaceId: string;
  title: string;
  url: string;
  content: CanvasBlob | null;
  /** Beside a sealed `content` (a string on the wire): a write's baseRev. */
  rev?: number;
  /** Legacy plaintext only. */
  markdown?: string;
  /** forEdit: base64 Y-Sweet as-update, letter cipher when keyed. */
  state?: string;
}

async function backend<T>(path: string, actor: Actor, init: { method: "GET" | "POST"; body?: unknown; lane?: boolean } = { method: "GET" }): Promise<T> {
  const url = new URL(path, `${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}/`);
  if (actor === null) url.searchParams.set("as", "creator");
  const res = await internalFetch(
    url.toString(),
    {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        ...serviceAuthHeaders("xyne-spaces", init.method, url.pathname),
        ...(actor ? { "x-user-id": actor } : {}),
        ...(init.lane ? clawLaneHeaders() : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    },
    { timeoutMs: 30_000, maxResponseBytes: 64 * 1024 * 1024 },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    throw new HttpError(res.status < 500 ? res.status : 502, body.error ?? `Spaces ${path.split("?")[0]} answered ${res.status}`, body.code);
  }
  return (await res.json()) as T;
}

/** The content route, sealed to claw-auth's lane: `title` and `content` opened, the blob carrying its `rev` again. */
async function readContent(path: string, actor: Actor): Promise<BackendCanvas> {
  const c = await backend<BackendCanvas>(path, actor, { method: "GET", lane: true });
  return { ...c, title: openLaneField(c.title) as string, content: openSealedCanvasContent(c.content, c.rev) };
}

function contentPath(canvasId: string, q: { versionId?: string | undefined; forEdit?: boolean; sdlc?: SdlcScope | undefined }): string {
  const params = new URLSearchParams();
  if (q.versionId) params.set("versionId", q.versionId);
  if (q.forEdit) params.set("forEdit", "1");
  if (q.sdlc && "artifact" in q.sdlc) params.set("sdlc", "artifact");
  if (q.sdlc && "wiki" in q.sdlc) {
    params.set("sdlc", "wiki");
    params.set("channelId", q.sdlc.wiki.channelId);
    if (q.sdlc.wiki.repoId) params.set("repoId", q.sdlc.wiki.repoId);
  }
  const qs = params.toString();
  return `/api/internal/canvas/${encodeURIComponent(canvasId)}/content${qs ? `?${qs}` : ""}`;
}

// ── Read ──

export interface CanvasMarkdown { id: string; title: string; markdown: string; url: string }

export async function readCanvasMarkdown(canvasId: string, userId: string, versionId?: string): Promise<CanvasMarkdown> {
  const c = await readContent(contentPath(canvasId, { versionId }), userId);
  // the blob's own markdown is the browser's lossy export: the edit parses blocksToMarkdown's form.
  let markdown = c.markdown ?? "";
  if (isEncryptedBlob(c.content)) {
    const doc = await decryptCanvasBlob(c.workspaceId, c.id, c.content);
    markdown = doc.blocks ? await (await import("./canvasMarkdown.js")).blocksToMarkdown(doc.blocks as LooseBlock[]) : doc.markdown;
  }
  return { id: c.id, title: c.title, markdown, url: c.url };
}

// ── Edit: Yjs diff under the letter cipher + whole-doc blob, one backend write ──

/** A failure whose message is safe to show to the agent or in a canvas body. */
export class CanvasFailure extends HttpError {
  constructor(message: string) {
    super(422, message);
  }
}

export interface LiveCanvas { blocks: LooseBlock[]; markdown: () => Promise<string> }

export interface EditOptions { title?: string | undefined; sdlc?: SdlcScope | undefined }

export interface EditResult { id: string; title: string; url: string; persisted: boolean; [k: string]: unknown }

const WRITE_TRIES = 3;
// the `data` prefix (random IV) of the reply the doc holds; the dashboard uses the same map.
const APPLIED = "canvasDb";

/**
 * `next` returns the new markdown, or null to leave the canvas as it is. On
 * CANVAS_REV_CONFLICT the backend wrote nothing, so the edit runs again on the new state.
 * A conflict after the live doc took the edit comes back as `persisted: false`, not as an error.
 */
async function editCanvas(
  canvasId: string,
  actor: Actor,
  next: (live: LiveCanvas) => Promise<string | null>,
  opts: EditOptions = {},
): Promise<EditResult> {
  for (let tries = 1; ; tries++) {
    try {
      return await editCanvasOnce(canvasId, actor, next, opts);
    } catch (error) {
      if (tries >= WRITE_TRIES || !(error instanceof HttpError) || error.code !== "CANVAS_REV_CONFLICT") throw error;
    }
  }
}

async function editCanvasOnce(
  canvasId: string,
  actor: Actor,
  next: (live: LiveCanvas) => Promise<string | null>,
  opts: EditOptions,
): Promise<EditResult> {
  const c = await readContent(contentPath(canvasId, { forEdit: true, sdlc: opts.sdlc }), actor);
  // Asked even for a plaintext row: a keyed doc must never get a plaintext update.
  const keys = await getCanvasContentKey(c.workspaceId, c.id);
  if (!keys && isEncryptedBlob(c.content)) throw noKey();
  const cipher = keys ? await makeCanvasContentCipher(keys) : undefined;
  const md = await import("./canvasMarkdown.js");

  const doc = new Y.Doc();
  const state = Buffer.from(c.state ?? "", "base64");
  if (state.length > 0) Y.applyUpdate(doc, cipher ? await cipher.decryptUpdate(state) : state);
  const sv = Y.encodeStateVector(doc);
  // a markdown reply sits in the DB only; edit on top of it, not on the older doc.
  const reply = keys && isEncryptedBlob(c.content) && c.content.apply === "markdown" ? c.content : null;
  const applied = doc.getMap<string>(APPLIED);
  if (keys && reply && applied.get("reply") !== reply.data.slice(0, 16)) {
    const { markdown: replyMarkdown } = await openCanvasContent(keys, c.id, reply);
    const replyBlocks = await md.markdownToBlocks(replyMarkdown, md.yDocToBlocks(doc));
    doc.transact(() => {
      applied.set("reply", reply.data.slice(0, 16));
      md.replaceDocBlocks(doc, replyBlocks);
    });
  }
  const existing = md.yDocToBlocks(doc);
  const markdown = await next({ blocks: existing, markdown: () => md.blocksToMarkdown(existing) });
  if (markdown === null) return { id: c.id, title: c.title, url: c.url, persisted: false };

  const blocks = await md.markdownToBlocks(markdown, existing);
  if (blocks.length === 0 && markdown.trim()) throw new CanvasFailure("Markdown produced no blocks");
  md.replaceDocBlocks(doc, blocks);
  const diff = Y.encodeStateAsUpdate(doc, sv);
  const after = md.yDocToBlocks(doc);
  const afterMarkdown = await md.blocksToMarkdown(after);
  const title = opts.title ? { title: opts.title } : {};
  const rev = c.content?.rev;
  const baseRev = typeof rev === "number" ? rev : 0;

  let payload: Record<string, unknown>;
  if (keys && cipher) {
    // hash a fresh doc built from the full state, as a reader of Y-Sweet would.
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(doc));
    payload = {
      update: Buffer.from(await cipher.encryptUpdate(diff)).toString("base64"),
      // the backend copies this blob as a wiki version; the keyed hash dedupes it.
      content: await sealCanvasContent(keys, c.id, after, afterMarkdown, await stateHash(fresh)),
    };
  } else {
    // Legacy plaintext canvas: the backend already sees this text.
    payload = { update: Buffer.from(diff).toString("base64"), content: after, markdown: afterMarkdown };
  }
  const body = { ...payload, baseRev, ...title, ...(opts.sdlc ? { sdlc: opts.sdlc } : {}) };
  const written = await backend<{ id: string; title: string; url: string; persisted?: boolean }>(`/api/internal/canvas/${encodeURIComponent(c.id)}/write`, actor, {
    method: "POST",
    body,
  });
  return { ...written, persisted: written.persisted !== false };
}

export function editCanvasMarkdown(
  canvasId: string,
  userId: string,
  input: { markdown?: string; section?: { action: SectionAction; heading: string } | undefined } & EditOptions,
): Promise<EditResult> {
  const { section, markdown = "" } = input;
  return editCanvas(
    canvasId,
    userId,
    async (live) => {
      if (!section) return markdown;
      const { mutateMarkdownSection } = await import("@xyne/shared/canvas/markdownSection");
      const current = await live.markdown();
      try {
        return mutateMarkdownSection({
          markdown: current,
          action: section.action,
          heading: section.heading,
          ...(section.action === "remove_section" ? {} : { sectionMarkdown: markdown }),
        });
      } catch (error) {
        throw new HttpError((error as { status: number }).status, (error as Error).message);
      }
    },
    { title: input.title, sdlc: input.sdlc },
  );
}

// ── Desk canvas: result of a claw run dispatched by the backend ──

const GENERATING_TEXT = "Generating canvas from thread…";
const isUnfilled = (blocks: LooseBlock[]): boolean => blocks.length === 0 || JSON.stringify(blocks).includes(GENERATING_TEXT);

/** Writes only over the placeholder. */
export function fillDeskCanvas(canvasId: string, markdown: string): Promise<EditResult> {
  return editCanvas(canvasId, null, async (live) => (isUnfilled(live.blocks) ? markdown : null));
}

export function reportDeskCanvasStatus(canvasId: string, payload: { status?: string; error?: string }): Promise<unknown> {
  return backend(`/api/internal/desk-canvas/callback/${encodeURIComponent(canvasId)}`, undefined, { method: "POST", body: payload });
}
