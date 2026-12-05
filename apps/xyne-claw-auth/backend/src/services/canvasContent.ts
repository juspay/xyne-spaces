// TODO(claw-enc): move to the claw encryption service
// Interim: claw-auth holds CanvasContentKey only as a grant wrapped to its pinned key (role `claw`).
// The backend serves and stores ciphertext only. There is no decrypt route.
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import * as Y from "yjs";
import { openCanvasContentKeys, type CanvasContentKeys } from "@xyne/shared/crypto/canvasKeys";
import {
  canvasContentAad,
  contentHash,
  isEncryptedBlob,
  openBlob,
  sealBlob,
  stateHash,
  type CanvasBlob,
} from "@xyne/shared/crypto/canvasBlob";
import { makeCanvasContentCipher } from "@xyne/shared/crypto/canvasContentCipher";
import { CONFIG } from "../config.js";
import { HttpError } from "../lib/http.js";
import { internalFetch } from "../lib/safe-fetch.js";
import type { LooseBlock, SectionAction } from "./canvasMarkdown.js";

// ── Pinned key and grant  ──

interface PinnedKey { version: number; privateKey: Buffer; point: Buffer; servers: Map<number, Buffer> }
let pinned: PinnedKey | null | undefined;

// TODO(claw-enc): move to the claw encryption service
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

// TODO(claw-enc): move to the claw encryption service
/** grantKey = HKDF-SHA256(ECDH, salt clientPoint‖serverPoint, info "canvas-content/v1"‖canvasId); grant = iv‖ct‖tag. */
export function openCanvasGrant(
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

const keyCache = new Map<string, { keys: CanvasContentKeys; exp: number }>();

// TODO(claw-enc): move to the claw encryption service
/**
 * CanvasContentKey as non-extractable keys, cached until the grant expires. null = no key:
 * a legacy plaintext canvas, or a deployment without claw canvas encryption.
 */
export async function getCanvasKey(workspaceId: string, canvasId: string): Promise<CanvasContentKeys | null> {
  const now = Date.now();
  const hit = keyCache.get(canvasId);
  if (hit && hit.exp - 30_000 > now) return hit.keys;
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
  const { key, exp } = openCanvasGrant(pin, serverPoint, canvasId, grant, now);
  const keys = await openCanvasContentKeys(JSON.stringify({ canvasId, key }), canvasId);
  for (const [id, entry] of keyCache) if (entry.exp <= now) keyCache.delete(id);
  keyCache.set(canvasId, { keys, exp });
  return keys;
}

/** plaintext of a content blob; a version is a copy of one. */
export interface CanvasDoc { v: 1; blocks: LooseBlock[] | null; markdown: string }

// TODO(claw-enc): move to the claw encryption service
export async function decryptCanvasBlob(
  workspaceId: string,
  canvasId: string,
  blob: CanvasBlob,
): Promise<CanvasDoc> {
  const keys = await getCanvasKey(workspaceId, canvasId);
  if (!keys) throw new HttpError(409, "Canvas is encrypted but no key is available", "CANVAS_KEY_NOT_FOUND");
  return JSON.parse(await openBlob(keys, canvasContentAad(canvasId), blob)) as CanvasDoc;
}

// ── Backend: INTERNAL_S2S_KEY + acting user ──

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
  /** Legacy plaintext only. */
  markdown?: string;
  /** forEdit: base64 Y-Sweet as-update, letter cipher when keyed. */
  state?: string;
  /** The DB holds the `_migrating` migration marker. */
  migrating?: boolean;
}

async function backend<T>(path: string, actor: Actor, init: { method: "GET" | "POST"; body?: unknown } = { method: "GET" }): Promise<T> {
  const url = new URL(path, `${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}/`);
  if (actor === null) url.searchParams.set("as", "creator");
  const res = await internalFetch(
    url.toString(),
    {
      method: init.method,
      headers: {
        "Content-Type": "application/json",
        "x-s2s-key": process.env["INTERNAL_S2S_KEY"] ?? "",
        ...(actor ? { "x-user-id": actor } : {}),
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

// TODO(claw-enc): move to the claw encryption service
export async function readCanvasMarkdown(canvasId: string, userId: string, versionId?: string): Promise<CanvasMarkdown> {
  const c = await backend<BackendCanvas>(contentPath(canvasId, { versionId }), userId);
  // the blob's own markdown is the browser's lossy export: the edit parses blocksToMarkdown's form.
  let markdown = c.markdown ?? "";
  if (isEncryptedBlob(c.content)) {
    const doc = await decryptCanvasBlob(c.workspaceId, c.id, c.content);
    markdown = doc.blocks ? await (await import("./canvasMarkdown.js")).blocksToMarkdown(doc.blocks) : doc.markdown;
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

// TODO(claw-enc): move to the claw encryption service
/**
 * `next` returns the new markdown, or null to leave the canvas as it is. On
 * CANVAS_REV_CONFLICT the backend wrote nothing, so the edit runs again on the new state.
 */
export async function editCanvas(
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
  const c = await backend<BackendCanvas>(contentPath(canvasId, { forEdit: true, sdlc: opts.sdlc }), actor);
  if (c.migrating) throw new HttpError(409, "Canvas is being migrated to encryption; retry shortly", "CANVAS_MIGRATING");
  // Asked even for a plaintext row: a keyed doc must never get a plaintext update.
  const keys = await getCanvasKey(c.workspaceId, c.id);
  if (!keys && isEncryptedBlob(c.content)) {
    throw new HttpError(409, "Canvas is encrypted but no key is available", "CANVAS_KEY_NOT_FOUND");
  }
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
    const { markdown: replyMarkdown } = JSON.parse(await openBlob(keys, canvasContentAad(c.id), reply)) as CanvasDoc;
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

  let body: Record<string, unknown>;
  if (keys && cipher) {
    const plain = JSON.stringify({ v: 1, blocks: after, markdown: afterMarkdown });
    // hash a fresh doc built from the full state, as a reader of Y-Sweet would.
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(doc));
    body = {
      update: Buffer.from(await cipher.encryptUpdate(diff)).toString("base64"),
      // the backend copies this blob as a wiki version; the keyed hash dedupes it.
      content: {
        ...(await sealBlob(keys, canvasContentAad(c.id), plain)),
        contentHash: await contentHash(keys, plain),
        stateHash: await stateHash(fresh),
      },
      baseRev,
      ...title,
      ...(opts.sdlc ? { sdlc: opts.sdlc } : {}),
    };
  } else {
    // Legacy plaintext canvas: the backend already sees this text.
    body = {
      update: Buffer.from(diff).toString("base64"),
      content: after,
      markdown: afterMarkdown,
      baseRev,
      ...title,
      ...(opts.sdlc ? { sdlc: opts.sdlc } : {}),
    };
  }
  const written = await backend<{ id: string; title: string; url: string }>(`/api/internal/canvas/${encodeURIComponent(c.id)}/write`, actor, {
    method: "POST",
    body,
  });
  return { ...written, persisted: true };
}

// TODO(claw-enc): move to the claw encryption service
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
      const { mutateMarkdownSection } = await import("./canvasMarkdown.js");
      return mutateMarkdownSection({
        markdown: await live.markdown(),
        action: section.action,
        heading: section.heading,
        ...(section.action === "remove_section" ? {} : { sectionMarkdown: markdown }),
      });
    },
    { title: input.title, sdlc: input.sdlc },
  );
}

// ── Desk canvas: result of a claw run dispatched by the backend ──

const GENERATING_TEXT = "Generating canvas from thread…";
const isUnfilled = (blocks: LooseBlock[]): boolean => blocks.length === 0 || JSON.stringify(blocks).includes(GENERATING_TEXT);

// TODO(claw-enc): move to the claw encryption service
/** Writes only over the placeholder. */
export function fillDeskCanvas(canvasId: string, markdown: string): Promise<EditResult> {
  return editCanvas(canvasId, null, async (live) => (isUnfilled(live.blocks) ? markdown : null));
}

// TODO(claw-enc): move to the claw encryption service
export function reportDeskCanvasStatus(canvasId: string, payload: { status?: string; error?: string }): Promise<unknown> {
  return backend(`/api/internal/desk-canvas/callback/${encodeURIComponent(canvasId)}`, undefined, { method: "POST", body: payload });
}
