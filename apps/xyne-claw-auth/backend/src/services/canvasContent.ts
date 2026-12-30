// TODO(claw-enc): move to the claw encryption service
// Interim: claw-auth holds CanvasContentKey only as a grant wrapped to its own pinned key (role `claw-auth` in the
// encryption service), which it asks the backend for (/api/internal/claw-canvas-key): it never calls the
// encryption service. It opens SDLC hub knowledge, twin memory and search hits; canvases are read and written
// through Spaces.
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { openCanvasContentKeys, type CanvasContentKeys } from "@xyne/crypto/canvasKeys";
import {
  isCanvasChunk,
  openCanvasChunk,
  openCanvasContent,
  type CanvasBlob,
  type CanvasDbContent,
} from "@xyne/crypto/canvasBlob";
import { CONFIG } from "../config.js";
import { HttpError } from "../lib/http.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { serviceAuthHeaders } from "../lib/service-assertion.js";
import { CLAW_USER_TOKEN_HEADER } from "../lib/spaces-request-auth.js";
import { createLogger } from "../logger.js";

// ── Pinned key and grant  ──

interface PinnedKey { version: number; privateKey: Buffer; point: Buffer; servers: Map<number, Buffer> }
let pinned: PinnedKey | null | undefined;

function pinnedKey(): PinnedKey | null {
  if (pinned !== undefined) return pinned;
  if (!CONFIG.canvasClientKey || !CONFIG.encProxyServerKeys) return (pinned = null);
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

/** The backend route that hands claw-auth a canvas's key, sealed to its pinned key. */
const CANVAS_KEY_PATH = "/api/internal/claw-canvas-key";

/**
 * CanvasContentKey as non-extractable keys. null = no key:
 * a legacy plaintext canvas, or a deployment without claw canvas encryption.
 * Spaces gives a key only to the person `clawUserToken` names, so work no person started gets none.
 */
export async function getCanvasContentKey(workspaceId: string, canvasId: string, clawUserToken?: string): Promise<CanvasContentKeys | null> {
  const pin = pinnedKey();
  if (!pin) return null;
  if (!clawUserToken) throw new HttpError(401, "A canvas key needs a Claw user token");
  // `workspaceId` is read only by a Spaces that predates the token.
  const body = JSON.stringify({ workspaceId, canvasId });
  // The backend asks the encryption service and relays the grant, sealed to this key: it can't open it.
  const res = await internalFetch(
    `${CONFIG.spacesInternalUrl}${CANVAS_KEY_PATH}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...serviceAuthHeaders("xyne-spaces", "POST", CANVAS_KEY_PATH, body),
        [CLAW_USER_TOKEN_HEADER]: clawUserToken,
      },
      body,
    },
    { timeoutMs: 10_000 },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 404 && text.includes("CANVAS_KEY_NOT_FOUND")) return null;
    throw new HttpError(502, `Spaces claw-canvas-key answered ${res.status}`);
  }
  const { grant, keyVersion } = (await res.json()) as { grant: string; keyVersion: number };
  const serverPoint = pin.servers.get(keyVersion);
  if (!serverPoint) throw new HttpError(502, `Encryption service key ${keyVersion} is not pinned`);
  const { key } = openCanvasGrant(pin, serverPoint, canvasId, grant, Date.now());
  return openCanvasContentKeys(JSON.stringify({ canvasId, key }), canvasId);
}

const noKey = (): HttpError => new HttpError(409, "Canvas is encrypted but no key is available", "CANVAS_KEY_NOT_FOUND");

export async function decryptCanvasBlob(
  workspaceId: string,
  canvasId: string,
  blob: CanvasBlob,
  clawUserToken?: string,
): Promise<CanvasDbContent> {
  const keys = await getCanvasContentKey(workspaceId, canvasId, clawUserToken);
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
