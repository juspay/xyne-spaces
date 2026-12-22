/**
 * The runtime's side of the data plane (xyne-claw-data-plane).
 *
 * A run's task, context and provider keys reach this pod as references (`⟦ref:r_…⟧` and
 * credential handles in `apiKey`); the text stays at the data plane, the keys in claw-auth's
 * tables, sealed by the vault. Every model call
 * goes through it:
 *
 *   claim  when a run starts here, the pod asks claw-auth for a claim ticket and binds the
 *          run to this pod's own key (POD_KEY, made at boot, never leaves the process).
 *   proof  every call for the run carries `x-claw-run-proof`, signed with that key over the
 *          method, path and body hash, single use.
 *   tools  every tool result is sealed as references before it enters the session history
 *          (sealToolResults); the history, and so the transcript in GCS, holds markers.
 *   shim   pi-ai's model clients are pointed at a loopback server (one base URL per run).
 *          It wraps each provider request for the data plane's /v1/llm with the run's proof
 *          and streams the reply back, minus the `claw_ref` events, whose facts (size,
 *          token estimate, empty) it keeps per run.
 *   reply  a main-agent model call carries REPLY_STEP_HEADER (agent.ts); the shim turns it
 *          into `reply: { step }`, and the data plane streams that reply's text to the user
 *          through claw-auth. Its `claw_stream` event says whether it was delivered.
 *   args   MCP tools register their free-text argument fields (sealArgsFor, mcp.ts); every
 *          model call of the run sends them as `sealArgs`, and the data plane seals what the
 *          model writes there. Those arguments reach claw as markers; `tool` fills them.
 *   sign   before a sandbox claim is created, the vault signs its git list for that one
 *          claim, by name (sealSandboxClaim, sandbox/seal-for-claim). The runtime sends
 *          no list and creates the claim with the answer on it, as it is. The list is signed, not encrypted
 *          (repository names only, no key); a changed one fails at the git gateway. For an
 *          environment the answer also has its setup from the vault's row, which the sandbox
 *          runs instead of claw-auth's copy (git-scope-signer.ts in xyne-claw-shared).
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import type { KnownApi } from "@earendil-works/pi-ai";
import { LITELLM, litellmEndpoint, SERVER } from "./config.js";
import { createLogger } from "./logger.js";
import { clawAuthHeaders } from "./run-credentials.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import { forEachMarker, hasMarker, refOf } from "./markers.js";
import { checkReplyFormat, type ReplyFormatCheck, type ResultSectionLimits } from "xyne-claw-shared";
import { internalFetch, registerInternalOrigin } from "./safe-fetch.js";

const log = createLogger("data-plane");

const PROOF_HEADER = "x-claw-run-proof";
const PROOF_TYP = "xyne-claw-run-proof+jwt";
const PROOF_LIFETIME_SECONDS = 30;
const CALL_TIMEOUT_MS = 10_000;
const LONG_CALL_TIMEOUT_MS = 60_000;
/** The model APIs the data plane serves (src/plane/llm.rs `Api`). */
type DataPlaneApi = Extract<KnownApi, "anthropic-messages" | "openai-completions" | "openai-responses" | "openai-codex-responses">;
/** Each API by the shim path pi calls. Must match the data plane's `llm` paths. */
const API_BY_PATH = {
  "/v1/messages": "anthropic-messages",
  "/chat/completions": "openai-completions",
  "/responses": "openai-responses",
  "/codex/responses": "openai-codex-responses",
} as const satisfies Record<string, DataPlaneApi>;
const apiFor = (path: string): DataPlaneApi | undefined => (Object.hasOwn(API_BY_PATH, path) ? API_BY_PATH[path as keyof typeof API_BY_PATH] : undefined);
/** Headers the shim doesn't pass on: auth and framing are the data plane's. */
const DROP_HEADERS = new Set([
  "authorization", "x-api-key", "api-key", "host", "content-length", "content-type", "connection", "keep-alive",
  "te", "trailer", "transfer-encoding", "upgrade", "cookie", "accept-encoding", "accept", "forwarded",
]);
/** Claim under which a Codex stand-in token carries the credential handle (claw-auth's data-plane.ts). */
const CREDENTIAL_REF_CLAIM = "xyne_cref";
const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
/** Set by agent.ts on the main agent's model calls: the call's number in the run. */
export const REPLY_STEP_HEADER = "x-claw-reply-step";

/** This pod's run-binding key. Only the public half leaves the process, at claim. */
const POD_KEY = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const POD_PUBLIC_PEM = POD_KEY.publicKey.export({ type: "spki", format: "pem" }).toString();

// ── Wire shapes ─────────────────────────────────────────────────────────────

const RefFactsSchema = z.object({ chars: z.number(), tokens: z.number(), empty: z.boolean() });
export type RefFacts = z.infer<typeof RefFactsSchema>;

const RefSchema = z.object({ ref: z.string(), marker: z.string(), facts: RefFactsSchema });
export type Ref = z.infer<typeof RefSchema>;

/** What claw may know about the task: its reference, facts, leading `/command` and the thread message a mention run replies to. */
const TaskMetaSchema = z.object({ ref: z.string(), facts: RefFactsSchema, command: z.string().optional(), message: z.string().optional() });
export type TaskMeta = z.infer<typeof TaskMetaSchema>;

/** claw-auth's claim ticket for this run. */
const TicketReply = z.object({
  data: z.object({
    runId: z.string().min(1),
    claimTicket: z.string().min(1),
    platformCredentialRef: z.string().optional(),
    classifierCredentialRef: z.string().optional(),
    task: TaskMetaSchema.optional(),
  }),
});

/** Any refused call's body, read leniently. */
const ErrorReply = z
  .object({ error: z.string().optional().catch(undefined), providerStatus: z.number().optional().catch(undefined) })
  .catch({});
type ErrorReply = z.infer<typeof ErrorReply>;

const AttachmentSchema = z.object({ fileName: z.string(), mimeType: z.string(), data: z.string() });

/** MCP metadata the data plane sealed as JSON: carried as is, opened by claw-auth. */
const SealedJsonSchema = z.strictObject({ sealedJson: z.string() });
/** A pending write action: sealed, with the ids claw dedupes and routes on. */
const SealedActionSchema = z.strictObject({ sealedJson: z.string(), tool: z.string().optional(), signature: z.string().optional() });

/**
 * An MCP call's result as the data plane returns it: references, sealed metadata and counts, no
 * text. Strict, so a new plain field fails loudly instead of reaching the runtime.
 */
const ToolCallResultSchema = z.strictObject({
  /** The result, when it fits the cap. */
  inline: RefSchema.nullish(),
  /** Over the cap: the whole result (reflowed into lines) and a preview. */
  spilled: z.object({ full: RefSchema, preview: RefSchema }).nullish(),
  /** Asked with `sift`: the cleaned result (to split into items) and the whole, reflowed (to save). */
  sift: z.object({ clean: RefSchema, full: RefSchema }).nullish(),
  /** spaces-fetch-attachment's file, for the workspace. */
  attachmentFile: AttachmentSchema.nullish(),
  chars: z.number().nullish(),
  citeChunks: z.number().nullish(),
  /** How many citation tokens the result holds: the data plane sends it with every result (plane/tool.rs). */
  citationTokens: z.number().nullish(),
  /** The result's citation tokens (`[clf-<call>#n]`): kept in the result's details, see sealToolResult. */
  clfTokens: z.array(z.string()).nullish(),
  /** Sealed metadata: citation records, a write waiting for approval, generated files, debug. */
  citations: z.array(SealedJsonSchema).nullish(),
  pendingAction: SealedActionSchema.nullish(),
  attachments: z.array(SealedJsonSchema).nullish(),
  debug: SealedJsonSchema.nullish(),
  isError: z.boolean().nullish(),
});
export type ToolCallResult = z.infer<typeof ToolCallResultSchema>;

const RefsReply = z.object({ items: z.array(RefSchema) });
const MeasureReply = z.object({ items: z.array(RefFactsSchema) });
const FormatReply = z.object({
  items: z.array(z.object({ format: z.object({ words: z.number(), sections: z.array(z.number()) }).nullish() })),
});
const ClassifierReply = z.object({ answers: z.record(z.string(), z.unknown()).nullish() });
const ReadReply = z.object({
  page: RefSchema.nullish(),
  totalLines: z.number(),
  nextOffset: z.number().nullable(),
  lastLine: z.number().nullable(),
  clipped: z.boolean(),
});
const GrepReply = z.object({ output: RefSchema.nullish(), matches: z.number(), truncated: z.boolean(), clipped: z.boolean() });
const SplitReply = z.object({
  items: z.array(RefSchema).nullable(),
  head: RefSchema.nullable(),
  tail: RefSchema.nullable(),
  joiner: z.string(),
});
const ClawRefEvent = z.object({ ref: z.string(), facts: RefFactsSchema });
const LlmJsonReply = z.looseObject({ claw_refs: z.array(ClawRefEvent).optional() });
/** A Codex stand-in token's claims: the credential handle it carries. */
const StandInClaims = z.object({ [CREDENTIAL_REF_CLAIM]: z.string() });
/** The data plane's refusal of a model call. */
const LlmError = z
  .object({
    error: z.string().optional(),
    type: z.string().optional(),
    code: z.string().optional(),
    retryAfter: z.string().optional(),
  })
  .catch({});
type LlmError = z.infer<typeof LlmError>;
const StepHeader = z.string().regex(/^\d+$/).transform(Number);

// ── Runs ────────────────────────────────────────────────────────────────────

export interface DataPlaneRun {
  runId: string;
  sessionId: string;
  /** Random, per run: the shim's path prefix for this run. */
  handle: string;
  /** The base URL model clients use for this run: the shim, under the handle. */
  baseUrl: string;
  /** The platform model's ("spaces") key, as a credential handle. */
  platformCredentialRef?: string | undefined;
  /** The classifier's (xor.ts) key, as a credential handle. */
  classifierCredentialRef?: string | undefined;
  task?: TaskMeta | undefined;
  /** What claw may know about each reference this run made or was given. */
  facts: Map<string, RefFacts>;
  /** agentConfig.autoToolCitations: the data plane adds citation tokens to MCP results. */
  autoCite?: boolean;
  /**
   * Each tool result as the tool returned it, by tool call id, for the tool card and the
   * subagent bookkeeping that read it after the call. Memory only, gone when the run ends.
   */
  toolResults: Map<string, unknown>;
  /** Work that outlives the task but still needs the run (holdDataPlaneRun). */
  holds: Set<Promise<unknown>>;
  /** Per tool name, the JSON pointers of the argument strings the data plane seals. */
  sealArgs: Map<string, string[]>;
}

const runsByHandle = new Map<string, DataPlaneRun>();
const current = new AsyncLocalStorage<DataPlaneRun>();

export function currentDataPlaneRun(): DataPlaneRun | undefined {
  return current.getStore();
}

/** The current run; every agent run has one (routes/run.ts processTask). */
export function requireRun(): DataPlaneRun {
  const run = current.getStore();
  if (!run) throw new Error("not in a data plane run (data-plane.ts withDataPlaneRun)");
  return run;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function proof(runId: string, path: string, body: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "ES256", typ: PROOF_TYP };
  const payload = {
    run: runId,
    htm: "POST",
    htu: path,
    bh: createHash("sha256").update(body).digest("base64url"),
    iat: now,
    exp: now + PROOF_LIFETIME_SECONDS,
    jti: randomUUID(),
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  return `${input}.${b64url(sign("sha256", Buffer.from(input), { key: POD_KEY.privateKey, dsaEncoding: "ieee-p1363" }))}`;
}

/** The data plane's headers for a call as the runtime, for `run` when given (with its proof). */
function dataPlaneHeaders(path: string, body: string, run: DataPlaneRun | undefined): Record<string, string> {
  return {
    "content-type": "application/json",
    ...serviceAuthHeaders("POST", path, { aud: "xyne-claw-data-plane" }),
    ...(run ? { [PROOF_HEADER]: proof(run.runId, path, body) } : {}),
  };
}

/** POST to the data plane as the runtime (the shim streams the reply itself). */
function post(path: string, body: string, run: DataPlaneRun | undefined, signal: AbortSignal): Promise<Response> {
  return internalFetch(`${SERVER.dataPlaneUrl}${path}`, { method: "POST", headers: dataPlaneHeaders(path, body, run), body, signal });
}

/**
 * POST JSON and parse the reply with `schema`. A refused call throws `refused(status, body)`
 * when it returns an error, else `<what>: <status> <error>`.
 */
async function postJson<T>(
  url: string,
  headers: Record<string, string>,
  body: string,
  schema: z.ZodType<T>,
  what: string,
  signal: AbortSignal,
  refused?: (status: number, err: ErrorReply) => Error | undefined,
): Promise<T> {
  const res = await internalFetch(url, { method: "POST", headers, body, signal });
  const reply: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = ErrorReply.parse(reply);
    throw refused?.(res.status, err) ?? new Error(`${what}: ${res.status} ${err.error ?? ""}`.trim());
  }
  return schema.parse(reply);
}

/**
 * A data plane call for `run`: its reply parsed with `schema`, and the facts of the
 * references `learn` picks from it kept for the run.
 */
async function op<T>(
  run: DataPlaneRun | undefined,
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
  opts: {
    timeoutMs?: number;
    signal?: AbortSignal;
    refused?: (status: number, err: ErrorReply) => Error | undefined;
    learn?: (out: T) => Array<Ref | undefined | null>;
  } = {},
): Promise<T> {
  const raw = JSON.stringify(body);
  const signal = opts.signal ?? AbortSignal.timeout(opts.timeoutMs ?? CALL_TIMEOUT_MS);
  const out = await postJson(`${SERVER.dataPlaneUrl}${path}`, dataPlaneHeaders(path, raw, run), raw, schema, `data plane ${path}`, signal, opts.refused);
  if (run && opts.learn) for (const r of opts.learn(out)) if (r) run.facts.set(r.ref, r.facts);
  return out;
}

/** The run could not be claimed, so none of it ran here. `refused`: another pod has it, or it has ended. */
export class RunNotStartedError extends Error {
  constructor(message: string, readonly refused = false) {
    super(message);
  }
}

const notStarted = (what: string) => (status: number, err: ErrorReply) => new RunNotStartedError(`${what}: ${status} ${err.error ?? ""}`.trim(), status < 500);
const asNotStarted = (err: unknown) => (err instanceof RunNotStartedError ? err : new RunNotStartedError(`data plane: run not claimed: ${errorText(err)}`));

/** How long to ask again for a ticket while claw-auth fails or can't be reached, and how often. Each ticket replaces the last. */
const TICKET_WAIT_MS = 30_000;
const TICKET_GAP_MS = 3_000;

async function askForTicket(sessionToken: string, stop?: AbortSignal): Promise<z.infer<typeof TicketReply>> {
  const url = `${SERVER.authServiceUrl.replace(/\/+$/, "")}/claw/api/v1/internal/data-plane/ticket`;
  const until = Date.now() + TICKET_WAIT_MS;
  for (;;) {
    const headers = { "content-type": "application/json", ...clawAuthHeaders("POST", url, sessionToken) };
    try {
      const signal = AbortSignal.any([AbortSignal.timeout(CALL_TIMEOUT_MS), ...(stop ? [stop] : [])]);
      return await postJson(url, headers, "{}", TicketReply, "data plane: no claim ticket", signal, notStarted("data plane: no claim ticket"));
    } catch (thrown) {
      const err = asNotStarted(thrown);
      if (err.refused || stop?.aborted || Date.now() >= until) throw err;
      log.warn(`[data-plane] ${err.message}; asking again`);
    }
    await new Promise((resolve) => setTimeout(resolve, TICKET_GAP_MS));
    if (stop?.aborted) throw new RunNotStartedError("data plane: stopped while waiting for a claim ticket");
  }
}

/**
 * Bind the run to this pod: a claim ticket from claw-auth (by the run's session token),
 * then the claim at the data plane with this pod's public key.
 */
async function claimDataPlaneRun(sessionId: string, sessionToken: string, stop?: AbortSignal): Promise<DataPlaneRun> {
  const ticket = await askForTicket(sessionToken, stop);
  const { runId, claimTicket, platformCredentialRef, classifierCredentialRef, task } = ticket.data;
  await op(undefined, "/v1/runs/claim", { runId, claimTicket, podKey: POD_PUBLIC_PEM }, z.unknown(), { refused: notStarted("data plane /v1/runs/claim") })
    .catch((err) => { throw asNotStarted(err); });
  const handle = randomBytes(16).toString("hex");
  const run: DataPlaneRun = {
    runId,
    sessionId,
    handle,
    baseUrl: `http://127.0.0.1:${await startShim()}/dp/${handle}`,
    platformCredentialRef: platformCredentialRef || undefined,
    classifierCredentialRef: classifierCredentialRef || undefined,
    task,
    facts: new Map(task ? [[task.ref, task.facts]] : []),
    toolResults: new Map(),
    holds: new Set(),
    sealArgs: new Map(),
  };
  runsByHandle.set(run.handle, run);
  log.info(`[data-plane] claimed run session=${sessionId}`);
  return run;
}

/** End the run at the data plane and forget it here (best effort: it also expires). */
async function endDataPlaneRun(run: DataPlaneRun): Promise<void> {
  runsByHandle.delete(run.handle);
  run.toolResults.clear();
  await op(run, "/v1/runs/end", {}, z.unknown()).catch((err) => log.warn(`[data-plane] end session=${run.sessionId}: ${errorText(err)}`));
}

/** How long a run stays open after its task for work held on it. */
const HOLD_LIMIT_MS = 90_000;

/**
 * Keep the current run open until `work` settles (at most HOLD_LIMIT_MS after the task),
 * for work started in the task that finishes after it, like follow-ups made after the
 * answer is sent.
 */
export function holdDataPlaneRun(work: Promise<unknown>): void {
  const run = requireRun();
  run.holds.add(work);
  const release = () => run.holds.delete(work);
  work.then(release, release);
}

/** Claim the run (until `stop`), run `fn` with it as the current run, then end it (after any held work). */
export async function withDataPlaneRun<T>(sessionId: string, sessionToken: string, fn: () => Promise<T>, stop?: AbortSignal): Promise<T> {
  const run = await claimDataPlaneRun(sessionId, sessionToken, stop);
  try {
    return await current.run(run, fn);
  } finally {
    if (run.holds.size === 0) {
      await endDataPlaneRun(run);
    } else {
      const limit = new Promise((resolve) => setTimeout(resolve, HOLD_LIMIT_MS).unref());
      void Promise.race([Promise.allSettled([...run.holds]), limit]).then(() => endDataPlaneRun(run));
    }
  }
}

/**
 * Seal texts as references in the run's conversation (markers already in them are folded
 * in, so each new reference holds the whole text); returns their markers and facts.
 */
export async function putTexts(run: DataPlaneRun, texts: string[]): Promise<Ref[]> {
  const body = { items: texts.map((text) => ({ text, expand: true })) };
  return (await op(run, "/v1/refs/seal", body, RefsReply, { timeoutMs: LONG_CALL_TIMEOUT_MS, learn: (o) => o.items })).items;
}

// ── Tool results ────────────────────────────────────────────────────────────

type ToolExecute = (...args: never[]) => unknown;

/** A citation token as tools emit it (citation-sanitizer in xyne-claw-shared). */
const CLF_TOKEN_RE = /\[clf-[^#\s[\]]+#\d+\]/gi;

/**
 * Seal a tool result's text blocks as references (expanding any markers they quote) and
 * keep the original for the tool card. Images and `details` pass through.
 */
export async function sealToolResult(run: DataPlaneRun, toolCallId: string | undefined, result: unknown): Promise<unknown> {
  const content = (result as { content?: unknown } | null)?.content;
  // A block that is already one marker (an MCP result held at the data plane) stays as it is.
  const open = (b: unknown): b is { type: "text"; text: string } => {
    const block = b as { type?: unknown; text?: unknown } | null;
    return block?.type === "text" && typeof block.text === "string" && !refOf(block.text);
  };
  if (!Array.isArray(content) || !content.some(open)) return result;
  if (toolCallId) run.toolResults.set(toolCallId, result);
  const texts = content.filter(open).map((b) => b.text);
  const sealed = await putTexts(run, texts);
  let i = 0;
  // The citation tokens stay readable in the result's details: the session's valid tokens are
  // collected from the history (extractSessionClfTokens) and sent to claw-auth, which checks
  // the answer's citations once it has filled the answer.
  const tokens = [...new Set(texts.flatMap((t) => t.match(CLF_TOKEN_RE) ?? []))];
  const details = (result as { details?: unknown }).details;
  return {
    ...(result as object),
    content: content.map((b) => (open(b) ? { ...b, text: sealed[i++]!.marker } : b)),
    ...(tokens.length > 0 ? { details: { ...(details && typeof details === "object" ? details : {}), clfTokens: tokens } } : {}),
  };
}

/**
 * The outermost wrap on a session's tools: each result's text is sealed before pi puts it
 * into the history. Everything inside (spill, sift, citations) still sees the text.
 */
export function sealToolResults<T extends { execute: ToolExecute }>(tools: T[]): T[] {
  return tools.map((tool) => {
    const orig = tool.execute.bind(tool) as unknown as (...args: unknown[]) => Promise<unknown>;
    const execute = async (...args: unknown[]): Promise<unknown> => {
      const result = await orig(...args);
      return sealToolResult(requireRun(), typeof args[0] === "string" ? args[0] : undefined, result);
    };
    return { ...tool, execute } as unknown as T;
  });
}

/** A tool call's result as the tool returned it (before sealing), else `sealed`. */
export function toolResultAsReturned(toolCallId: string, sealed: unknown): unknown {
  return requireRun().toolResults.get(toolCallId) ?? sealed;
}

// ── The shim ────────────────────────────────────────────────────────────────

let shim: Promise<number> | undefined;

function startShim(): Promise<number> {
  shim ??= new Promise<number>((resolve, reject) => {
    const server: Server = createServer((req, res) => {
      void handleShim(req, res).catch((err) => {
        log.error(`[data-plane] shim: ${errorText(err)}`);
        // Mid-stream, a JSON body would be a broken frame: end the stream as it is.
        if (res.headersSent) return void res.end();
        res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: { type: "data_plane", message: "data plane call failed" } }));
      });
    });
    // A failed start isn't kept: the next run tries again.
    const failed = (err: Error) => {
      shim = undefined;
      reject(err);
    };
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", failed);
      server.on("error", (err) => log.error(`[data-plane] shim server: ${errorText(err)}`));
      server.unref();
      const port = (server.address() as AddressInfo).port;
      registerInternalOrigin(`http://127.0.0.1:${port}`);
      resolve(port);
    });
  });
  return shim;
}

/** What a Claude subscription stand-in starts with (claw-auth's data-plane-credentials.ts claudeStandIn). */
const CLAUDE_STAND_IN_PREFIX = "sk-ant-oat01-xyne-";

/**
 * The credential handle a model client sent as its key (`cred-…` for a stored key, `platform`,
 * `classifier`: claw-auth's data-plane.ts): plain, inside a Claude subscription stand-in (pi
 * sends it as a bearer, with the Claude Code headers), or inside a Codex stand-in token.
 */
function credentialFrom(req: IncomingMessage): string | undefined {
  const apiKey = req.headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey) return apiKey;
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
  if (!bearer) return undefined;
  if (bearer.startsWith(CLAUDE_STAND_IN_PREFIX)) return bearer.slice(CLAUDE_STAND_IN_PREFIX.length);
  const parts = bearer.split(".");
  if (parts.length !== 3) return bearer;
  try {
    return StandInClaims.safeParse(JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"))).data?.[CREDENTIAL_REF_CLAIM] ?? bearer;
  } catch {
    return bearer; // not a stand-in
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_REQUEST_BYTES) throw new Error("request too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

/** A provider-shaped error, so the model client reacts as it would to the provider. */
function providerShapedError(api: DataPlaneApi, status: number, body: LlmError): string {
  const overflow = body.code === "context-overflow";
  const type = body.type ?? body.error ?? "error";
  const message = overflow
    ? "prompt is too long: the request exceeds the model's maximum context length"
    : body.error === "provider-error"
      ? `provider error ${status} (${type})`
      : `data plane: ${body.error ?? status}`;
  return api === "anthropic-messages"
    ? JSON.stringify({ type: "error", error: { type, message } })
    : JSON.stringify({ error: { type, message, code: overflow ? "context_length_exceeded" : null } });
}

/**
 * One model call from pi: its provider request wrapped for the data plane's /v1/llm with the
 * run's proof, and the reply handed back in the provider's shape, so pi parses it unchanged.
 */
async function handleShim(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // The handle names the run, the path the API. Anything else in the pod that calls this port
  // without a live run's handle gets a 404.
  const m = /^\/dp\/([0-9a-f]{32})(\/.*)$/.exec((req.url ?? "").split("?")[0] ?? "");
  const run = m ? runsByHandle.get(m[1]!) : undefined;
  const path = m?.[2] ?? "";
  const api = apiFor(path);
  if (req.method !== "POST" || !run || !api) {
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: { type: "not_found", message: "no such run or path" } }));
    return;
  }
  // pi sends the credential handle as its "key"; the data plane has the vault open the real one.
  const credential = credentialFrom(req);
  let request: unknown;
  try {
    request = JSON.parse((await readBody(req)).toString("utf8"));
  } catch {
    res.writeHead(400, { "content-type": "application/json" }).end(providerShapedError(api, 400, { error: "bad request body" }));
    return;
  }
  // Provider headers (anthropic-beta, …) pass on; auth, framing and proxy headers don't, as the
  // data plane refuses them. The reply-step header becomes `reply`: stream this reply to the user.
  const headers: Record<string, string> = {};
  let step: number | undefined;
  for (const [k, v] of Object.entries(req.headers)) {
    const name = k.toLowerCase();
    if (name === REPLY_STEP_HEADER) {
      step = StepHeader.safeParse(v).data;
      continue;
    }
    if (typeof v !== "string" || DROP_HEADERS.has(name) || name.startsWith("proxy-") || name.startsWith("x-forwarded-")) continue;
    headers[name] = v;
  }
  const body = JSON.stringify({
    api,
    path,
    credential,
    request,
    headers,
    ...(step !== undefined ? { reply: { step } } : {}),
    ...(run.sealArgs.size > 0 ? { sealArgs: Object.fromEntries(run.sealArgs) } : {}),
  });
  // pi gone: the data plane call (and the provider's) stops too.
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  const upstream = await post("/v1/llm", body, run, abort.signal);

  // A refusal as the provider would send it, so pi's retry and context-overflow handling apply.
  if (!upstream.ok) {
    const err = LlmError.parse(await upstream.json().catch(() => ({})));
    const retryAfter = err.retryAfter ? { "retry-after": err.retryAfter } : {};
    res.writeHead(upstream.status, { "content-type": "application/json", ...retryAfter }).end(providerShapedError(api, upstream.status, err));
    return;
  }
  // Not streamed: the reply without `claw_refs`, whose facts the run keeps.
  if (!(upstream.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const { claw_refs: refs, ...reply } = LlmJsonReply.parse(await upstream.json());
    for (const r of refs ?? []) run.facts.set(r.ref, r.facts);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
    return;
  }
  // Streamed: frame by frame. claw_ref and claw_stream are the data plane's own events, kept
  // here; every other frame (the provider's, text as markers) goes to pi as it is.
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  let buf = "";
  const decoder = new TextDecoder();
  for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, end + 2);
      buf = buf.slice(end + 2);
      if (frame.startsWith("event: claw_ref\n")) {
        try {
          const data = ClawRefEvent.parse(JSON.parse(frame.slice(frame.indexOf("data: ") + 6)));
          run.facts.set(data.ref, data.facts);
        } catch {
          log.warn(`[data-plane] shim: unreadable claw_ref event (session=${run.sessionId})`);
        }
        continue;
      }
      if (frame.startsWith("event: claw_stream\n")) {
        if (!frame.includes('"delivered":true')) log.warn(`[data-plane] reply not delivered to the user (session=${run.sessionId})`);
        continue;
      }
      res.write(frame);
    }
  }
  res.end(buf);
}

// ── One-off model calls ────────────────────────────────────────────────────

/**
 * Where a one-off Chat Completions call goes (follow-ups, the response verifier, video
 * frames). In a run, its shim with the platform credential: the prompt may hold markers,
 * which the data plane fills. Outside one (attachment ingest), LiteLLM. Undefined when there's no key to call with.
 */
export function chatCompletionsEndpoint(): { url: string; key: string } | undefined {
  const run = current.getStore();
  if (run) return run.platformCredentialRef ? { url: `${run.baseUrl}/chat/completions`, key: run.platformCredentialRef } : undefined;
  return LITELLM.apiKey ? { url: litellmEndpoint("/v1/chat/completions"), key: LITELLM.apiKey } : undefined;
}

/** The same endpoint as a tool's provider (create-ppt): the platform model, through the data plane in a run. */
export function platformProviderConfig(): { provider: string; baseUrl: string; apiKey: string; model: string } | undefined {
  const e = chatCompletionsEndpoint();
  return e ? { provider: "litellm", baseUrl: e.url, apiKey: e.key, model: LITELLM.model } : undefined;
}

// ── Tool arguments ──────────────────────────────────────────────────────────

/** Keep a marker (about 34 characters) inside a string field's length limits. */
const MARKER_LENGTH = 34;
const MAX_SCHEMA_DEPTH = 8;

/**
 * JSON pointers of the free-text strings in a tool's argument schema: strings a marker can
 * stand in for without failing validation (no enum, const, format or pattern, and room for a
 * marker). `*` for every array item. Unions count when any branch is free text.
 */
export function freeTextPointers(schema: unknown, at = "", depth = 0): string[] {
  if (!schema || typeof schema !== "object" || depth > MAX_SCHEMA_DEPTH) return [];
  const s = schema as Record<string, unknown>;
  const types = Array.isArray(s["type"]) ? (s["type"] as unknown[]) : [s["type"]];
  const out = new Set<string>();
  const freeText =
    types.includes("string") &&
    !("enum" in s || "const" in s || "format" in s || "pattern" in s) &&
    !(typeof s["maxLength"] === "number" && s["maxLength"] < MARKER_LENGTH) &&
    !(typeof s["minLength"] === "number" && s["minLength"] > MARKER_LENGTH);
  if (freeText && at) out.add(at);
  const props = s["properties"];
  if (props && typeof props === "object") {
    for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
      for (const p of freeTextPointers(v, `${at}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, depth + 1)) out.add(p);
    }
  }
  if (s["items"] && typeof s["items"] === "object" && !Array.isArray(s["items"])) {
    for (const p of freeTextPointers(s["items"], `${at}/*`, depth + 1)) out.add(p);
  }
  for (const k of ["anyOf", "oneOf", "allOf"]) {
    for (const branch of Array.isArray(s[k]) ? (s[k] as unknown[]) : []) {
      for (const p of freeTextPointers(branch, at, depth + 1)) out.add(p);
    }
  }
  return [...out];
}

/** Have the data plane seal what the model writes in `tool`'s free-text arguments, for this run. */
export function sealArgsFor(tool: string, schema: unknown): void {
  const run = requireRun();
  const pointers = freeTextPointers(schema).slice(0, 64);
  if (pointers.length > 0) run.sealArgs.set(tool, pointers);
}

// ── Classifier, facts, format ───────────────────────────────────────────────

/**
 * The classifier (xor.ts) through the data plane: `state` and the instructions may hold
 * reference markers. Answers carry only numbers and labels from each question's own set;
 * free-text questions and images are refused there. Throws `xor <status>` on a provider
 * error so xor's retry on 429 still applies.
 */
export async function decideClassifier<A>(
  run: DataPlaneRun,
  req: { state: string; questions: Record<string, unknown>; model: string },
  signal?: AbortSignal,
): Promise<Record<string, A>> {
  if (!run.classifierCredentialRef) throw new Error("no classifier credential for this run");
  const out = await op(
    run,
    "/v1/decide",
    { api: "xor-decisions", path: "/v1/decisions", credential: run.classifierCredentialRef, request: req },
    ClassifierReply,
    {
      timeoutMs: LONG_CALL_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
      refused: (status, err) => (err.error === "provider-error" ? new Error(`xor ${err.providerStatus ?? status}`) : undefined),
    },
  );
  return (out.answers ?? {}) as Record<string, A>;
}

/** Data plane cap on references per call (MAX_ITEMS). */
const MEASURE_BATCH = 500;

/** Facts for references; known ones come from the run's table without a call. */
export async function measure(run: DataPlaneRun, refs: string[]): Promise<RefFacts[]> {
  const missing = [...new Set(refs.filter((r) => !run.facts.has(r)))];
  for (let i = 0; i < missing.length; i += MEASURE_BATCH) {
    const batch = missing.slice(i, i + MEASURE_BATCH);
    const { items } = await op(run, "/v1/measure", { refs: batch }, MeasureReply);
    batch.forEach((r, j) => run.facts.set(r, items[j]!));
  }
  return refs.map((r) => run.facts.get(r)!);
}

/**
 * The chat-format check (xyne-claw-shared `checkReplyFormat`) for an answer that may hold
 * reference markers: the data plane counts its words and sections (`measure`, `format: true`),
 * so claw learns numbers, never the text. Text without markers is checked here.
 * A problem names a section by its number, not its heading.
 */
export async function checkReplyFormatAnywhere(text: string, limits: ResultSectionLimits): Promise<ReplyFormatCheck> {
  if (!hasMarker(text)) return checkReplyFormat(text, limits);
  const run = requireRun();
  let format: { words: number; sections: number[] } | null | undefined;
  try {
    const ref = refOf(text) ?? (await putTexts(run, [text]))[0]!.ref;
    const { items } = await op(run, "/v1/measure", { refs: [ref], format: true }, FormatReply);
    format = items[0]?.format;
  } catch (err) {
    // A check that can't be made doesn't hold the answer back; delivery still splits it.
    log.warn(`[data-plane] reply format check failed: ${errorText(err)}`);
  }
  if (!format || format.words <= limits.maxWords) return { ok: true, problems: [] };
  const problems: string[] = [];
  if (format.sections.length > limits.maxSections) problems.push(`${format.sections.length} sections (max ${limits.maxSections})`);
  format.sections.forEach((words, i) => {
    if (words > limits.maxWords) problems.push(`section ${i + 1} has ${words} words (max ${limits.maxWords})`);
  });
  return { ok: problems.length === 0, problems };
}

const MatchReply = z.object({ counts: z.array(z.number()) });

/**
 * How often each of claw's `patterns` occurs in `text`, an answer that holds reference
 * markers: the data plane counts them over the text the markers stand for (`match`), so claw
 * learns counts, never the text. Patterns are Rust regexes (data plane ops.rs; `(?m)` for line
 * anchors, `(?i)` for case). Null when the count can't be made (no run, or the call failed).
 */
export async function matchCounts(text: string, patterns: string[]): Promise<number[] | null> {
  const run = currentDataPlaneRun();
  if (!run) return null;
  try {
    const ref = refOf(text) ?? (await putTexts(run, [text]))[0]!.ref;
    return (await op(run, "/v1/match", { ref, patterns }, MatchReply)).counts;
  } catch (err) {
    log.warn(`[data-plane] match failed: ${errorText(err)}`);
    return null;
  }
}

/** How claw wants one argument of a leaked tool call back (data plane ops.rs `extract`). */
export type ExtractField = { readonly choices: readonly string[] } | { readonly pattern: string } | { readonly maxChars: number };

const ExtractReply = z.object({
  found: z.boolean(),
  fields: z.record(z.string(), z.union([z.object({ value: z.string() }), z.object({ ref: z.string(), marker: z.string() })])),
});

/**
 * The arguments of a `tool` call the model wrote into `text` (reference markers of its own
 * reply) instead of making it: each in the clear when it is one of its `choices` or matches its
 * `pattern`, else as a marker for a new reference (`maxChars`); claw never sees the text. Null
 * when there is no such call, or it can't be read (no run, the text isn't the model's).
 */
export async function extractToolCall(text: string, tool: string, fields: Readonly<Record<string, ExtractField>>): Promise<Record<string, string> | null> {
  const run = currentDataPlaneRun();
  const refs: string[] = [];
  forEachMarker(text, (ref) => void refs.push(ref));
  if (!run || refs.length === 0) return null;
  try {
    const reply = await op(run, "/v1/extract", { refs: [...new Set(refs)].slice(0, 16), tool, fields }, ExtractReply);
    if (!reply.found) return null;
    return Object.fromEntries(Object.entries(reply.fields).map(([k, v]) => [k, "value" in v ? v.value : v.marker]));
  } catch (err) {
    log.warn(`[data-plane] extract failed: ${errorText(err)}`);
    return null;
  }
}

/**
 * Tokens to add to a chars/4 estimate of `value` (a message, a tool result) for the
 * references it holds: each marker counts as its reference's tokens, not its own ~34
 * characters. 0 for references without known facts.
 */
export function refTokenAdjustment(value: unknown): number {
  const run = requireRun();
  let extra = 0;
  forEachMarker(value, (ref, marker) => {
    const facts = run.facts.get(ref);
    if (facts) extra += facts.tokens - Math.ceil(marker.length / 4);
  });
  return extra;
}

/**
 * Learn the facts of every reference in `value` this run doesn't know yet (a resumed
 * history), so token estimates count them. Never throws: unknown ones just count as their
 * marker.
 */
export async function learnRefFacts(value: unknown): Promise<void> {
  const run = requireRun();
  const ids: string[] = [];
  forEachMarker(value, (ref) => void ids.push(ref));
  await measure(run, ids).catch((err) => log.warn(`[data-plane] facts for some references unavailable: ${errorText(err)}`));
}

// ── MCP tools and saved results ─────────────────────────────────────────────

/** claw-auth refused the call (permission, blocked connector, bad call): its status and message. */
export class ToolCallRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ToolCallRefused";
  }
}

const MCP_CALL_TIMEOUT_MS = 660_000;

/**
 * Run an MCP tool through the data plane: it calls claw-auth for this run's session, so the
 * result comes back as references. `call` is the /mcp/call body (server, tool, params,
 * permission, …). `cap`: inline size limit; `cite`: add inline citation tokens.
 */
export async function callTool(
  run: DataPlaneRun,
  req: { sessionToken: string; toolCallId: string; call: Record<string, unknown>; cap: number; previewBytes: number; cite: boolean; sift: boolean },
  signal?: AbortSignal,
): Promise<ToolCallResult> {
  const timeout = AbortSignal.timeout(MCP_CALL_TIMEOUT_MS);
  return op(run, "/v1/tool", req, ToolCallResultSchema, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    refused: (status, err) => new ToolCallRefused(status, err.error ?? `tool call failed: HTTP ${status}`),
    learn: (o) => [o.inline, o.spilled?.full, o.spilled?.preview, o.sift?.clean, o.sift?.full],
  });
}

/** A saved result the data plane doesn't have, named for the model. */
const notSaved = (what: string) => (status: number, err: ErrorReply) =>
  status === 422 && err.error === "file-unavailable" ? new Error(`No saved result named ${what} in this conversation`) : undefined;

/** Save reference `ref` under `name` for this run's conversation (saved-result-tools.ts). */
export async function saveFile(run: DataPlaneRun, ref: string, name: string): Promise<void> {
  await op(run, "/v1/files/save", { ref, name }, z.object({ name: z.string() }));
}

/** Lines `offset..offset+limit` (1-based) of a saved result, by name, as a new reference. */
export function readFileLines(run: DataPlaneRun, file: string, offset?: number, limit?: number) {
  const body = { file, ...(offset ? { offset } : {}), ...(limit ? { limit } : {}) };
  return op(run, "/v1/read", body, ReadReply, { timeoutMs: LONG_CALL_TIMEOUT_MS, learn: (o) => [o.page], refused: notSaved(file) });
}

/**
 * claw's pattern over saved results: by name (`label` names each in the output, like a path),
 * or "all" of this conversation's, which the data plane lists itself.
 */
export function grepFiles(
  run: DataPlaneRun,
  targets: Array<{ file: string; label: string }> | "all",
  params: { pattern: string; ignoreCase?: boolean; literal?: boolean; context?: number; limit?: number },
) {
  const body = targets === "all" ? { all: true, ...params } : { refs: targets, ...params };
  const named = targets === "all" ? "" : targets.map((t) => t.file).join(", ");
  return op(run, "/v1/grep", body, GrepReply, { timeoutMs: LONG_CALL_TIMEOUT_MS, learn: (o) => [o.output], refused: notSaved(named) });
}

/**
 * What sandbox/seal-for-claim takes: the claim about to be created (its name, namespace, template and end time), no
 * list for any profile (the vault reads the repos itself), no creds, and nothing read from the sandbox cluster.
 */
const SealForClaimBody = z.strictObject({
  profileKey: z.string(),
  ns: z.string(),
  claim: z.string(),
  tpl: z.string(),
  exp: z.number().int(),
});

/** sandbox/seal-for-claim's answer: the bundle, and an environment's setup when the vault sent one. Nothing else goes back. */
const SealForClaimReply = z
  .object({ sealed: z.string(), setup: z.unknown().optional() })
  .transform(({ sealed, setup }) => (setup === undefined ? { sealed } : { sealed, setup }));

/**
 * A sandbox claim's signed bundle (sandbox/seal-for-claim), for the current run, with its proof: the vault checks
 * the profile (its own copy for a built-in, else its row: switched on, in the run's workspace `ws`, for this
 * template), reads its repos and signs the list for this one claim. For an environment the reply also has the
 * row's setup.
 * Rejects when there is no run here, or the data plane refuses; kata-sdk then creates no claim. Only the reply's
 * `sealed` and `setup` go back, both checked by the caller.
 */
export async function sealSandboxClaim(body: unknown): Promise<unknown> {
  const run = currentDataPlaneRun();
  if (!run) throw new Error("not in a data plane run");
  // exactly the contract's members: anything else (creds included) is never sent
  const sent = SealForClaimBody.parse(body);
  return op(run, "/v1/sandbox/seal-for-claim", sent, SealForClaimReply);
}

/** A result split into items (sift): references for each item, the head and the tail. */
export async function splitRef(run: DataPlaneRun, ref: string, opts: { minItems: number; maxItems: number }) {
  const out = await op(run, "/v1/split", { ref, ...opts }, SplitReply, { timeoutMs: LONG_CALL_TIMEOUT_MS, learn: (o) => [...(o.items ?? []), o.head, o.tail] });
  return out.items ? { ...out, items: out.items } : null;
}
