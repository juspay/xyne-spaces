/**
 * HTTP client for the Spaces app API: the only place claw-auth calls /api/apps as an agent's bot.
 * Posts, updates and uploads go through spacesBot (the data plane seals them);
 * the zero-text routes (agentProgress, openDm, channel info/list, a conversation's existence) stay
 * on spacesAppFetch / spacesAppFetchGet. decryptStoredField unpacks the `ciphertext:iv:authTag` wire format.
 */
import { CONFIG } from "../../config.js";
import { errMsg } from "../../lib/errors.js";
import { decrypt } from "../../crypto.js";
import { createLogger } from "../../logger.js";
import { SpacesApiError, isFlowSchemaRejection } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { hasAnyMarker } from "xyne-claw-shared/text-refs";
import { botBearer, spacesBotUrl, type BotRef } from "../../lib/spaces-bot.js";
import { internalFetch } from "../../lib/safe-fetch.js";
import { DataPlaneError, spacesBotCall, SPACES_FILE_TIMEOUT_MS } from "../../lib/data-plane.js";
import type { DeliveredFile, RunAttachment } from "../../lib/delivered-files.js";

// Re-export so callers (webhook.ts) can branch on `err.status` / detect a
// flow-schema rejection from the same module they import the fetch helpers.
export { SpacesApiError, isFlowSchemaRejection };

const log = createLogger("spaces-client");

export async function withSpaces5xxRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const msg = errMsg(err);
    const status = /^Spaces app API (\d{3})/.exec(msg)?.[1];
    if (!status || Number(status) < 500) throw err;
    log.warn(`[spaces-retry] ${label} got ${status} — retrying once after 2s`);
    await new Promise((r) => setTimeout(r, 2000));
    return await fn();
  }
}

export async function spacesAppFetchGet(path: string, bot: BotRef): Promise<unknown> {
  const url = spacesBotUrl(path);
  const res = await internalFetch(url, {
    headers: { Authorization: `Bearer ${await botBearer(bot)}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new SpacesApiError(res.status, `Spaces app API ${res.status}: ${text.slice(0, 500)}`);
  }
  return res.json();
}

export async function spacesAppFetch(path: string, body: Record<string, unknown>, bot: BotRef): Promise<unknown> {
  const url = spacesBotUrl(path);

  return withSpaces5xxRetry(`POST ${path}`, async () => {
    const res = await internalFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${await botBearer(bot)}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new SpacesApiError(res.status, `Spaces app API ${res.status}: ${text.slice(0, 500)}`);
    }

    return res.json();
  });
}


/** The bot routes that carry text: always through the data plane. */
export type BotRoute = "chat/postMessage" | "chat/updateMessage" | "files/filesUpload";
/** A file to upload: bytes as base64, or text (which may hold markers the data plane fills). */
export interface BotFile {
  name: string;
  mimeType: string;
  dataB64?: string;
  text?: string;
  /** A file the agent's run delivered, which the data plane holds (lib/delivered-files.ts). */
  file?: DeliveredFile;
  /** Of `file`, in bytes. */
  size?: number | undefined;
}
/** What Spaces answered, facts only (spec contract api/apps/chat, files). */
export interface BotFacts {
  eventType?: string;
  messageId?: string;
  conversationId?: string;
  channelId?: string;
  ticketId?: string;
}
/** Base64 attachments (a run's, a job's) as upload files. */
export const botFiles = (atts: ReadonlyArray<RunAttachment>): BotFile[] =>
  atts.map((a) => ({ name: a.fileName, mimeType: a.mimeType, ...(a.file ? { file: a.file, size: a.size } : { dataB64: a.data }) }));
export interface BotInput {
  /** filesUpload: each value is one form field (non-strings as JSON). */
  body: Record<string, unknown>;
  files?: BotFile[] | undefined;
  /** The run whose `⟦ref⟧`/`⟦text⟧` markers the body holds (sent only with markers). */
  runId?: string | null | undefined;
  /** Wait at most 15 s for the data plane (a card update a click handler waits on). */
  quick?: boolean;
}

/** The plane takes a bare type and a name of at most 255 bytes with no control characters. */
const planeFile = ({ size: _size, ...f }: BotFile): BotFile => {
  let name = f.name.replace(/[\u0000-\u001f\u007f]/g, "_");
  while (Buffer.byteLength(name) > 255) name = [...name].slice(0, -1).join("");
  return { ...f, name, mimeType: f.mimeType.split(";")[0]!.trim() || "application/octet-stream" };
};
/** The backend takes both from the bot token; the plane would seal them as unlisted fields. */
const TOKEN_FIELDS = new Set(["userId", "workspaceId"]);
const MANIFEST_PATH = "/internal/claw/user/client-manifest";
const MANIFEST_TTL_MS = 10 * 60_000;
const QUICK_TIMEOUT_MS = 15_000;
let manifestCache: { token: string; at: number } | undefined;

/** Spaces' `claw` manifest, encrypted to the plane's lane (only the plane opens it). */
async function clawManifest(fresh = false): Promise<string> {
  if (!fresh && manifestCache && Date.now() - manifestCache.at < MANIFEST_TTL_MS) return manifestCache.token;
  if (!CONFIG.spacesTransitLane) throw new DataPlaneError(503, "CLAW_SPACES_TRANSIT_KEY_VERSION not configured");
  let res: Response;
  try {
    res = await internalFetch(`${CONFIG.spacesInternalUrl.replace(/\/+$/, "")}${MANIFEST_PATH}`, {
      headers: { "x-xyne-transit-proxy": `claw;${CONFIG.spacesTransitLane}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new DataPlaneError(503, `claw manifest unreachable: ${errMsg(err)}`);
  }
  const token = ((await res.json().catch(() => null)) as { clientManifest?: unknown } | null)?.clientManifest;
  if (!res.ok || typeof token !== "string") throw new DataPlaneError(503, `claw manifest ${res.status}`);
  manifestCache = { token, at: Date.now() };
  return token;
}

async function planeBotCall(route: BotRoute, input: BotInput, bot: BotRef, markers: boolean): Promise<BotFacts> {
  const body = Object.fromEntries(Object.entries(input.body).filter(([k, v]) => !TOKEN_FIELDS.has(k) && v !== undefined));
  const send = async (fresh: boolean) =>
    spacesBotCall({
      agentId: bot.clawAgentId,
      // Asked for each time: a large upload can outlive most of a token's minutes.
      token: await botBearer(bot),
      route,
      body,
      files: input.files?.map(planeFile),
      runId: input.runId ?? undefined,
      manifest: await clawManifest(fresh),
      markers,
      ...(input.files?.some((f) => f.file) ? { timeoutMs: SPACES_FILE_TIMEOUT_MS } : input.quick ? { timeoutMs: QUICK_TIMEOUT_MS } : {}),
    });
  let reply;
  try {
    reply = await send(false);
  } catch (err) {
    // Stale, no longer opening (a lane key rotated) or cached before this route had a rule: fetch the manifest again, once.
    const refetch = err instanceof DataPlaneError && ((err.status === 409 && err.reason === "stale-manifest") || err.reason === "manifest-unavailable" || err.reason === "manifest-has-no-rule");
    if (!refetch) throw err;
    reply = await send(true);
  }
  if (reply.status >= 200 && reply.status < 300) return (reply.facts ?? {}) as BotFacts;
  // Only Spaces' code comes back, never its message (it can echo input).
  if (reply.error?.flowSchemaRejected) throw new SpacesApiError(reply.status, `Spaces app API ${reply.status}: Invalid flowJSON`);
  // The wording bot-send.ts reads to ask the person to add the bot.
  if (reply.error?.botNotInChannel) throw new SpacesApiError(reply.status, `Spaces app API ${reply.status}: ${reply.status === 404 ? "Channel not found" : "Bot does not have channel access"}`);
  throw new SpacesApiError(reply.status, `Spaces app API ${reply.status}: ${reply.error?.code ?? "unknown"}`);
}

/** Of one upload: the data plane's MAX_PIPED_FORM_BYTES (spaces_bot.rs), less what sealing adds. */
const MAX_STORED_BYTES = 240 * 1024 * 1024;
/** Of the files sent as bytes in one upload: its MAX_FORM_BYTES, less the same. */
const MAX_INLINE_BYTES = 9 * 1024 * 1024;
/** Of the files in one upload: Spaces' limit, and the data plane's MAX_FILES. */
const MAX_UPLOAD_FILES = 10;

/** `files` in as few uploads as take them, in order. A file over a limit goes alone, to be refused alone. */
export function uploadGroups(files: readonly BotFile[]): BotFile[][] {
  const groups: BotFile[][] = [];
  let [stored, inline] = [0, 0];
  for (const f of files) {
    const [s, i] = f.file ? [f.size ?? 0, 0] : [0, f.dataB64 !== undefined ? Math.ceil((f.dataB64.length * 3) / 4) : Buffer.byteLength(f.text ?? "")];
    if (groups.length === 0 || groups.at(-1)!.length === MAX_UPLOAD_FILES || stored + s > MAX_STORED_BYTES || inline + i > MAX_INLINE_BYTES) {
      groups.push([]);
      [stored, inline] = [0, 0];
    }
    groups.at(-1)!.push(f);
    stored += s;
    inline += i;
  }
  return groups;
}

/**
 * Post, update or upload as the agent's bot. Files too large for one upload follow in more
 * messages of the same thread. Those too large to be taken at all are left out, and the thread is
 * told which files are missing.
 */
export async function spacesBot(route: BotRoute, input: BotInput, bot: BotRef): Promise<BotFacts> {
  const groups = uploadGroups(input.files ?? []);
  if (groups.length <= 1) return callBot(route, input, bot);
  const missing: string[] = [];
  let facts: BotFacts | undefined;
  let where: Record<string, unknown> = {};
  for (const [i, files] of groups.entries()) {
    try {
      // The first upload Spaces takes carries the text; the others follow it in its thread.
      const sent = await callBot(route, { body: facts ? where : input.body, files, runId: input.runId }, bot);
      if (facts) continue;
      facts = sent;
      const { channelId, conversationId = sent.conversationId, userId } = input.body;
      where = { channelId, conversationId, userId };
    } catch (err) {
      const tooLarge = err instanceof SpacesApiError && err.status === 413;
      if (!facts && (!tooLarge || i === groups.length - 1)) throw err;
      log.warn(`[spaces] ${files.length} of the files not uploaded: ${errMsg(err)}`);
      missing.push(...files.map((f) => f.name));
    }
  }
  if (missing.length > 0) {
    const markdownText = `_${missing.join(", ")} could not be attached, or may be missing._`;
    await callBot("chat/postMessage", { body: { ...where, markdownText, metadata: { contentFormat: "markdown" } } }, bot).catch((err: unknown) => log.warn(`[spaces] missing files not told: ${errMsg(err)}`));
  }
  return facts!;
}

/** One call as the agent's bot. A plane 4xx keeps its status; a 5xx is SpacesApiError(502). */
async function callBot(route: BotRoute, input: BotInput, bot: BotRef): Promise<BotFacts> {
  // A delivered file is read as the run's text is: the token must allow it.
  const markers = hasAnyMarker([input.body, input.files?.map((f) => f.text)]) || !!input.files?.some((f) => f.file);
  try {
    return await planeBotCall(route, input, bot, markers);
  } catch (err) {
    if (!(err instanceof DataPlaneError)) throw err;
    const status = err.status >= 500 ? 502 : err.status;
    throw new SpacesApiError(status, `Spaces app API ${status}: data plane ${err.status} ${err.reason ?? ""}`.trim());
  }
}

/**
 * Light the dashboard's "agent is working" progress pill IMMEDIATELY, before the
 * agent's first tool call. The normal mention path posts this at dispatch time
 * (webhook.ts, right after /internal/run returns). DIRECT /internal/run dispatches
 * — plan-mode Turn 2 (manual approval in flow-action.ts AND trivial auto-run in
 * webhook.ts) — must post it too; otherwise the pill only appears when the FIRST
 * progress tick arrives, i.e. after the LLM's first response, which can be minutes
 * on a slow model. Fire-and-forget: never block or fail the dispatch on it. The
 * pill self-clears via the /webhook/result "done" signal (and a client stale-sweep).
 */
export async function emitAgentWorkingSignal(opts: {
  /** Required: Spaces keys straggler suppression on it. See agent-progress.ts. */
  sessionId: string;
  conversationId?: string | undefined;
  channelId?: string | undefined;
  agentSlug?: string | undefined;
  agentName?: string | undefined;
  spacesAppUserId?: string | undefined;
  bot: BotRef | undefined;
  toolLabel?: string;
}): Promise<void> {
  const { emitAgentProgressWorking } = await import("./agent-progress.js");
  await emitAgentProgressWorking(opts, opts.toolLabel ?? "Working on it...");
}

export function decryptStoredField(stored: string): string {
  const [ciphertext, iv, authTag] = stored.split(":");
  if (!ciphertext || !iv || !authTag) throw new Error("Invalid encrypted field format");
  return decrypt(ciphertext, iv, authTag, CONFIG.encryptionKey);
}
