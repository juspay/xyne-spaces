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
 *   args   Our own write tools' free text is sealed by a list of the data plane's own
 *          (xyne-claw-shared own-write-tools.ts).
 *          MCP tools register their free-text argument fields (sealArgsFor, mcp.ts); every
 *          model call of the run sends them as `sealArgs`, and the data plane seals what the
 *          model writes there. Those arguments reach claw as markers; `tool` fills them.
 *   sign   before a sandbox claim is created, the run asks for its signed git list
 *          (sealSandboxClaim, git-scope-signer.ts in xyne-claw-shared): the data plane says
 *          whether the run may push and the vault signs. An agent the run called asks as the run.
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
import { REF_MARKER_RE, TEXT_MARKER_RE, collectRefMarkers, collectTextMarkers, hasMarker, isTextId, refOf } from "./markers.js";
import { artifactSignal, checkReplyFormat, isSealedJson, runPush, toolErrorClass, type ReplyFormatCheck, type ResultSectionLimits, type RunPush, type SealForClaimRequest, type ToolFacts } from "xyne-claw-shared";
import { bodyHash } from "xyne-claw-shared/mcp/protocol";
import { heldFor, type HeldCitation, type HeldDebug } from "./citations.js";
import { slowReplyDispatcher } from "./http-dispatcher.js";
import { markOutside, markOutsideRefs, outsidePart } from "./outside-text.js";
import { internalFetch, registerInternalOrigin } from "./safe-fetch.js";

const log = createLogger("data-plane");

const PROOF_HEADER = "x-claw-run-proof";
const PROOF_TYP = "xyne-claw-run-proof+jwt";
const PROOF_LIFETIME_SECONDS = 30;
const CALL_TIMEOUT_MS = 10_000;
const LONG_CALL_TIMEOUT_MS = 60_000;
/** How often an open run renews its lease: well under the data plane's LEASE_SECONDS (120), so two can fail. */
const KEEPALIVE_MS = 30_000;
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
/** Names who hears that a model call's output is still arriving (watchModelProgress). */
export const PROGRESS_HEADER = "x-claw-progress";
/** The data plane's word for that: it holds a text until it's complete, so a long one is otherwise silent. */
const PROGRESS_FRAME = ": claw_progress\n\n";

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
  .object({ error: z.string().optional().catch(undefined), code: z.string().optional().catch(undefined), providerStatus: z.number().optional().catch(undefined) })
  .catch({});
type ErrorReply = z.infer<typeof ErrorReply>;

const AttachmentSchema = z.object({ fileName: z.string(), mimeType: z.string(), data: z.string() });

/** MCP metadata the data plane sealed as JSON: carried as is, opened by claw-auth. */
const SealedJsonSchema = z.strictObject({ sealedJson: z.string() });
/** A pending write action: sealed, with the ids claw dedupes and routes on and the approval falls back to. */
const SealedActionSchema = z.strictObject({
  sealedJson: z.string(),
  tool: z.string().optional(),
  signature: z.string().optional(),
  userId: z.string().optional(),
  subagentId: z.string().optional(),
  queuedBy: z.string().optional(),
});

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
  /** Each finished tool call's sealed card, by callKey, until its end event takes it. */
  cards: Map<string, ToolCard>;
  /** Work that outlives the task but still needs the run (holdDataPlaneRun). */
  holds: Set<Promise<unknown>>;
  /** Per tool name, the JSON pointers of the argument strings the data plane seals. */
  sealArgs: Map<string, string[]>;
  /** The tools whose sealed arguments are the run's reply (submit-response): revealable as its answer text. */
  replyArgs: Set<string>;
  /** Whether the run may push from a sandbox (sandbox/may-push); asked at most once, when it first matters. */
  push: RunPush;
  /** Renews the lease while the run waits on something else, like a sandbox starting. */
  keepalive?: NodeJS.Timeout;
}

const runsByHandle = new Map<string, DataPlaneRun>();
const current = new AsyncLocalStorage<DataPlaneRun>();

export function currentDataPlaneRun(): DataPlaneRun | undefined {
  return current.getStore();
}

const subagentCall = new AsyncLocalStorage<string>();

/** Runs a subagent or a delegated agent whose tool calls are kept apart from its parent's and its siblings' (callKey). */
export const withOwnToolCalls = <T>(fn: () => T): T => subagentCall.run(randomUUID(), fn);

/** What a tool call's card, citations and debug are kept under in its run: some models number the calls of each conversation from 0. */
export const callKey = (toolCallId: string): string => `${subagentCall.getStore() ?? ""}|${toolCallId}`;

/** The current run; every agent run has one (routes/run.ts processTask). */
export function requireRun(): DataPlaneRun {
  const run = current.getStore();
  if (!run) throw new Error("not in a data plane run (data-plane.ts withDataPlaneRun)");
  return run;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

function proof(runId: string, path: string, body: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "ES256", typ: PROOF_TYP };
  const payload = {
    run: runId,
    htm: "POST",
    htu: path,
    bh: bodyHash(body),
    iat: now,
    exp: now + PROOF_LIFETIME_SECONDS,
    jti: randomUUID(),
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  return `${input}.${b64url(sign("sha256", Buffer.from(input), { key: POD_KEY.privateKey, dsaEncoding: "ieee-p1363" }))}`;
}

/** The data plane's headers for a call as the runtime: `run`'s proof names the body, else (the claim) the assertion does. */
function dataPlaneHeaders(path: string, body: string, run: DataPlaneRun | undefined): Record<string, string> {
  return {
    "content-type": "application/json",
    ...serviceAuthHeaders("POST", path, { aud: "xyne-claw-data-plane", ...(run ? {} : { bodyHash: bodyHash(body) }) }),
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
  body: string | ReadableStream<Uint8Array>,
  schema: z.ZodType<T>,
  what: string,
  signal: AbortSignal,
  refused?: (status: number, err: ErrorReply) => Error | undefined,
): Promise<T> {
  const res = await internalFetch(url, { method: "POST", headers, body, signal, dispatcher: slowReplyDispatcher(), ...(typeof body === "string" ? {} : { duplex: "half" }) } as unknown as RequestInit);
  // A reply cut off on its way is no reply: read as an empty one it would pass for a call that did nothing.
  const reply: unknown = await res.json().catch((err: unknown) => {
    if (res.ok) throw new Error(`${what}: unreadable reply: ${errorText(err)}`);
    return {};
  });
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

/** The run could not be claimed, so none of it ran here. `refused`: another pod has it, or it has ended; `held`: a pod still has it, for now. */
export class RunNotStartedError extends Error {
  constructor(message: string, readonly refused = false, readonly held = false) {
    super(message);
  }
}

/** The data plane refused what a person's device should have signed (a command, a session's copy): its reason. */
export class SignatureRefusedError extends Error {
  constructor(what: string, readonly reason: string) {
    super(`data plane: ${what} refused: ${reason}`);
  }
}

/** Ask the data plane about something signed outside a run: `scopeToken` names the person, agent and conversation. */
function askSigned<T>(path: string, scopeToken: string, claims: Record<string, unknown>, reply: z.ZodType<T>, what: string, more: Record<string, string> = {}): Promise<T> {
  const body = JSON.stringify(claims);
  const headers = { ...dataPlaneHeaders(path, body, undefined), "x-claw-scope-token": scopeToken, ...more };
  return postJson(`${SERVER.dataPlaneUrl}${path}`, headers, body, reply, `data plane ${path}`, AbortSignal.timeout(CALL_TIMEOUT_MS), (status, err) =>
    status === 403 ? new SignatureRefusedError(what, err.error ?? "refused") : undefined,
  );
}

const CheckedCommand = z.object({ user: z.string().min(1), agent: z.string().min(1), conversation: z.string().min(1) });

/**
 * Who sent `command` in a Spaces message, to which agent and where, by the message's device
 * signature (the data plane's plane/commands.rs). It answers once per message and agent.
 */
export async function checkCommand(
  command: string,
  signed: { scopeToken: string; deviceSignature: string; message: string; spacesAgent?: string | undefined },
): Promise<z.infer<typeof CheckedCommand>> {
  const { scopeToken, ...claims } = signed;
  return askSigned("/v1/commands/check", scopeToken, { ...claims, command }, CheckedCommand, "command");
}

const CheckedCopy = z.object({ user: z.string().min(1), agent: z.string().min(1), from: z.string().min(1), to: z.string().min(1) });

/**
 * The copy of a session a person's device asked for, by conversation: a new branch of the same one
 * (`branch`, its session's store key), or with `transferToken` the whole session for another. The
 * data plane binds the signature to this one copy (its plane/api.rs, sessions/check-copy).
 */
export async function checkCopy(
  signed: { scopeToken: string; deviceSignature: string },
  copy: { branch: string } | { transferToken: string },
): Promise<z.infer<typeof CheckedCopy>> {
  const { scopeToken, deviceSignature } = signed;
  const [claims, headers] = "branch" in copy ? [{ deviceSignature, branch: copy.branch }, {}] : [{ deviceSignature }, { "x-claw-transfer-token": copy.transferToken }];
  return askSigned("/v1/sessions/check-copy", scopeToken, claims, CheckedCopy, "session copy", headers);
}

const notStarted = (what: string) => (status: number, err: ErrorReply) => new RunNotStartedError(`${what}: ${status} ${err.error ?? ""}`.trim(), status < 500, err.code === "lease-held");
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
    cards: new Map(),
    holds: new Set(),
    sealArgs: new Map(),
    replyArgs: new Set(),
    push: runPush(sessionId, () => op(run, "/v1/sandbox/may-push", {}, z.unknown())),
  };
  runsByHandle.set(run.handle, run);
  run.keepalive = setInterval(() => void keepAlive(run), KEEPALIVE_MS).unref();
  log.info(`[data-plane] claimed run session=${sessionId}`);
  return run;
}

/**
 * The signed git list for a sandbox claim `run` is about to create, by name, and whether the run may
 * push: `{ token, mayPush, reason? }`, checked by the caller (requestGitScope). Rejects when the data
 * plane or the vault refuses.
 */
export function sealSandboxClaim(run: DataPlaneRun, request: SealForClaimRequest): Promise<unknown> {
  return op(run, "/v1/sandbox/seal-for-claim", request, z.unknown());
}

/** Renew the run's lease. Any call with the run's proof does; may-push takes no input and changes nothing. */
async function keepAlive(run: DataPlaneRun): Promise<void> {
  await op(run, "/v1/sandbox/may-push", {}, z.unknown()).catch((err) => log.warn(`[data-plane] keepalive session=${run.sessionId}: ${errorText(err)}`));
}

/** End the run at the data plane and forget it here (best effort: it also expires). */
async function endDataPlaneRun(run: DataPlaneRun): Promise<void> {
  clearInterval(run.keepalive);
  runsByHandle.delete(run.handle);
  run.cards.clear();
  await op(run, "/v1/runs/end", {}, z.unknown()).catch((err) => log.warn(`[data-plane] end session=${run.sessionId}: ${errorText(err)}`));
}

/** How long a handover waits for work held on the run: this pod is shutting down. */
const HANDOVER_HOLD_MS = 10_000;

/**
 * Give the run back, so the next pod can claim it at once; this pod can no longer act on it. When
 * the call fails (or the data plane doesn't know it), the lease lapses by itself.
 */
async function releaseDataPlaneRun(run: DataPlaneRun): Promise<void> {
  await Promise.race([Promise.allSettled([...run.holds]), new Promise((resolve) => setTimeout(resolve, HANDOVER_HOLD_MS).unref())]);
  clearInterval(run.keepalive);
  runsByHandle.delete(run.handle);
  run.cards.clear();
  await op(run, "/v1/runs/release", {}, z.unknown()).catch((err) => log.warn(`[data-plane] release session=${run.sessionId}: ${errorText(err)}`));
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

/** Claim the run (until `stop`), run `fn` with it as the current run, then end it (after any held work), or release it when `handedOver` says another pod goes on with it. */
export async function withDataPlaneRun<T>(sessionId: string, sessionToken: string, fn: () => Promise<T>, stop?: AbortSignal, handedOver?: () => boolean): Promise<T> {
  const run = await claimDataPlaneRun(sessionId, sessionToken, stop);
  try {
    return await current.run(run, fn);
  } finally {
    if (handedOver?.()) {
      await releaseDataPlaneRun(run);
    } else if (run.holds.size === 0) {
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
export async function putTexts(run: DataPlaneRun, texts: string[], opts: { reply?: boolean; action?: boolean } = {}): Promise<Ref[]> {
  const out: Ref[] = [];
  // In batches of the data plane's cap: a tool's end with more texts (args, citations) is still sealed.
  for (let i = 0; i < texts.length; i += MEASURE_BATCH) {
    // A reply item is the run's own text, revealable to claw-auth in a run with no browser key; an
    // action one is a queued write, revealable in any run (claw-auth runs it). Neither expands.
    const flag = opts.reply ? { reply: true } : opts.action ? { action: true } : { expand: true };
    const body = { items: texts.slice(i, i + MEASURE_BATCH).map((text) => ({ text, ...flag })) };
    out.push(...(await op(run, "/v1/refs/seal", body, RefsReply, { timeoutMs: LONG_CALL_TIMEOUT_MS, learn: (o) => o.items })).items);
  }
  return out;
}

// ── Tool results ────────────────────────────────────────────────────────────

type ToolExecute = (...args: never[]) => unknown;

/** The free-text fields of a proposed plan and of pending questions (sealReplyTexts). */
export const PLAN_TEXT_KEYS: ReadonlySet<string> = new Set(["title", "desc", "document"]);
export const QUESTION_TEXT_KEYS: ReadonlySet<string> = new Set(["question", "label", "description", "placeholder", "options"]);

/** A citation token as tools emit it (citation-sanitizer in xyne-claw-shared). */
const CLF_TOKEN_RE = /\[clf-[^#\s[\]]+#\d+\]/gi;

/** A tool call's card as claw-auth stores it: markers, sealed JSON and facts, never the plain result (G4). */
export interface ToolCard {
  args: unknown;
  /** The sealed result: text blocks as markers, image blocks without their data, details only `clfTokens`. */
  result: { content: unknown[]; details?: { clfTokens: string[] } };
  citations?: HeldCitation[];
  debug?: HeldDebug;
  facts: ToolFacts;
}

const isTextBlock = (b: unknown): b is { type: "text"; text: string } => {
  const block = b as { type?: unknown; text?: unknown } | null;
  return block?.type === "text" && typeof block.text === "string";
};

/** JSON with sorted keys, so equal args hash alike. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/**
 * The string leaves of `args`, each with a setter on `out`, a copy of `args`. Every one is
 * sealed on the card, so the stored args hold no text whatever the tool's schema says; numbers
 * and booleans stay. A leaf that is already one marker (an MCP free-text arg) is skipped.
 */
function stringLeaves<T>(args: T, keys?: ReadonlySet<string>): { out: T; leaves: Array<{ text: string; set: (v: string) => void }> } {
  const out = structuredClone(args ?? ({} as T));
  const leaves: Array<{ text: string; set: (v: string) => void }> = [];
  const visit = (node: unknown, key: string, set: (v: string) => void): void => {
    if (typeof node === "string") {
      if (node.trim() !== "" && !refOf(node) && (!keys || keys.has(key))) leaves.push({ text: node, set });
    } else if (Array.isArray(node)) node.forEach((v, i) => visit(v, key, (s) => { node[i] = s; }));
    else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) visit(v, k, (s) => { (node as Record<string, unknown>)[k] = s; });
    }
  };
  visit(out, "", () => {});
  return { out, leaves };
}

/**
 * `value` with its string leaves (those under `keys`, when given) sealed in one putTexts call as
 * the run's reply text (`reply`): the plan, questions and follow-ups a result carries, which
 * claw-auth reveals in memory for a Spaces card and stores as markers.
 */
export async function sealReplyTexts<T>(value: T, keys?: ReadonlySet<string>): Promise<T> {
  const { out, leaves } = stringLeaves(value, keys);
  if (leaves.length === 0) return value;
  const sealed = await putTexts(requireRun(), leaves.map((l) => l.text), { reply: true });
  leaves.forEach((l, i) => l.set(sealed[i]!.marker));
  return out;
}

/**
 * A write action the runtime queued (custom write tools), sealed as the data plane seals an MCP
 * one (plane/tool.rs): its ids plain beside it, revealable to claw-auth for the approval and draft
 * cards also in a browser's run.
 */
export async function sealPendingAction(action: Record<string, unknown>): Promise<z.infer<typeof SealedActionSchema>> {
  const [sealed] = await putTexts(requireRun(), [JSON.stringify(action)], { action: true });
  const ids = Object.keys(SealedActionSchema.shape).filter((k) => k !== "sealedJson" && typeof action[k] === "string");
  return SealedActionSchema.parse({ sealedJson: sealed!.marker, ...Object.fromEntries(ids.map((k) => [k, action[k]])) });
}

/**
 * A tool end's seals: the result's open text blocks, the free-text args, the runtime's plain
 * debug and the artifact titles in one putTexts call; its plain citations in a reply one beside
 * it, which claw-auth may reveal for a thread post in a run with no browser key. Returns the history
 * copy (markers, images and details as the tool gave them) for pi, with the text from outside
 * between its marks (outside-text.ts), and the card claw-auth stores, without them. The facts are
 * computed on the plain result before it is sealed.
 */
export async function sealToolEnd(
  run: DataPlaneRun,
  tool: { name: string; mcpToolName?: string; source?: string },
  toolCallId: string | undefined,
  args: unknown,
  result: unknown,
  isError = false,
): Promise<{ history: unknown; card: ToolCard }> {
  const content = (result as { content?: unknown } | null)?.content;
  const blocks: unknown[] = Array.isArray(content) ? content : [];
  const open = (b: unknown): b is { type: "text"; text: string } => isTextBlock(b) && !refOf(b.text);
  const texts = blocks.filter(open).map((b) => b.text);
  const chars = blocks.filter(isTextBlock).reduce((n, b) => n + (refOf(b.text) ? (run.facts.get(refOf(b.text)!)?.chars ?? 0) : b.text.length), 0);
  const priorTokens = (result as { details?: { clfTokens?: unknown } } | null)?.details?.clfTokens;
  const tokens = [...new Set([...texts.flatMap((t) => t.match(CLF_TOKEN_RE) ?? []), ...(Array.isArray(priorTokens) ? priorTokens.filter((t): t is string => typeof t === "string") : [])])];
  const plainResult = texts.join("\n");
  const artifact = isError ? null : artifactSignal(tool.name, result);
  const outside = (result as { details?: { ownText?: unknown } } | null)?.details?.ownText === true ? "none" : outsidePart(tool);
  // Our words around a reference: the model's copy is sealed with the marks inside, around the reference.
  const mixed = outside === "refs" ? texts.filter(hasMarker) : [];
  const { out: cardArgs, leaves } = stringLeaves(args);
  const held = toolCallId ? heldFor(run, toolCallId) : {};
  const plainCitations = (held.citations ?? []).map((c, i) => ({ c, i })).filter(({ c }) => !isSealedJson(c));
  const plainDebug = held.debug && !isSealedJson(held.debug) ? (({ review: _review, ...rest }) => rest)(held.debug) : undefined;

  const items = [
    ...texts,
    ...mixed.map(markOutsideRefs),
    ...leaves.map((l) => l.text),
    ...(plainDebug ? [JSON.stringify(plainDebug)] : []),
    ...(artifact ? [artifact.title] : []),
  ];
  const citationTexts = plainCitations.map(({ c }) => JSON.stringify(c));
  const [sealed, sealedCitations] = await Promise.all([
    items.length > 0 ? putTexts(run, items) : [],
    citationTexts.length > 0 ? putTexts(run, citationTexts, { reply: true }) : [],
  ]);
  let i = 0;
  const next = () => sealed[i++]!.marker;
  const blockMarkers = texts.map(next);
  const mixedMarkers = new Map(mixed.map((t) => [t, next()]));
  for (const leaf of leaves) leaf.set(next());
  const citations = held.citations?.slice();
  plainCitations.forEach(({ i: at }, k) => { citations![at] = { sealedJson: sealedCitations[k]!.marker }; });
  const debug = plainDebug ? { sealedJson: next() } : held.debug && isSealedJson(held.debug) ? held.debug : undefined;
  if (artifact) artifact.title = next();

  let b = 0;
  const sealedBlocks = blocks.map((block) => (open(block) ? { ...block, text: blockMarkers[b++]! } : block));
  const details = (result as { details?: unknown } | null)?.details;
  const forModel = (block: unknown, sealed: unknown): unknown => {
    if (outside === "none" || !isTextBlock(block) || !isTextBlock(sealed) || !block.text.trim()) return sealed;
    if (outside === "whole" || !open(block)) return { ...sealed, text: markOutside(sealed.text.trim()) };
    return { ...sealed, text: mixedMarkers.get(block.text) ?? sealed.text };
  };
  const history = blocks.some(open) || (outside !== "none" && blocks.some(isTextBlock))
    ? {
        ...(result as object),
        content: blocks.map((block, k) => forModel(block, sealedBlocks[k])),
        // The citation tokens stay readable in the details: the session's valid tokens are
        // collected from the history (extractSessionClfTokens) and checked by claw-auth.
        ...(tokens.length > 0 ? { details: { ...(details && typeof details === "object" ? details : {}), clfTokens: tokens } } : {}),
      }
    : result;
  const card: ToolCard = {
    args: cardArgs,
    result: {
      content: sealedBlocks.map((block) => {
        const { data: _data, ...rest } = (block ?? {}) as { type?: unknown; data?: unknown };
        return rest.type === "image" ? rest : block;
      }),
      ...(tokens.length > 0 ? { details: { clfTokens: tokens } } : {}),
    },
    ...(citations?.length ? { citations } : {}),
    ...(debug ? { debug } : {}),
    facts: {
      chars,
      empty: chars === 0,
      citeable: tokens.length > 0,
      argsHash: createHash("sha256").update(canonical(args ?? {})).digest("hex"),
      ...(isError ? (() => { const errorClass = toolErrorClass(plainResult); return { errorClass, notFound: errorClass === "not-found" }; })() : {}),
      ...(artifact ? { artifacts: [artifact] } : {}),
    },
  };
  return { history, card };
}

/**
 * The outermost wrap on a session's tools: each result's text is sealed before pi puts it
 * into the history, and its card kept for the tool's end event (takeToolCard). Everything
 * inside (spill, sift, citations) still sees the text.
 */
export function sealToolResults<T extends { execute: ToolExecute; name: string; mcpToolName?: string; source?: string }>(tools: T[]): T[] {
  return tools.map((tool) => {
    const orig = tool.execute.bind(tool) as unknown as (...args: unknown[]) => Promise<unknown>;
    const execute = async (...args: unknown[]): Promise<unknown> => {
      const run = requireRun();
      const toolCallId = typeof args[0] === "string" ? args[0] : undefined;
      let result: unknown;
      try {
        result = await orig(...args);
      } catch (err) {
        // A failed call's card carries its error sealed, with the class in the facts.
        const failed = { content: [{ type: "text", text: errorText(err) }] };
        const { card } = await sealToolEnd(run, tool, toolCallId, args[1], failed, true);
        if (toolCallId) run.cards.set(callKey(toolCallId), card);
        throw err;
      }
      const { history, card } = await sealToolEnd(run, tool, toolCallId, args[1], result);
      if (toolCallId) run.cards.set(callKey(toolCallId), card);
      return history;
    };
    return { ...tool, execute } as unknown as T;
  });
}

/** The sealed card of a finished tool call, once (sealToolResults). */
export function takeToolCard(toolCallId: string): ToolCard | undefined {
  const run = current.getStore();
  const card = run?.cards.get(callKey(toolCallId));
  run?.cards.delete(callKey(toolCallId));
  return card;
}

/**
 * The card of a call that has none: one pi answered itself (an unknown tool, a blocked call, an
 * abort, or arguments that failed validation, whose error quotes them). Its result is sealed
 * here, and the run held until it is. The promise held is the one returned, so a caller's
 * fill-in runs before anyone waiting on the run's holds (agent.ts, before the run's result).
 */
export function sealCardlessEnd(tool: string, toolCallId: string, args: unknown, result: unknown, isError: boolean): Promise<ToolCard> {
  const card = sealToolEnd(requireRun(), { name: tool }, toolCallId, args, result, isError).then((s) => s.card);
  holdDataPlaneRun(card);
  return card;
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

const progressWatchers = new Map<string, () => void>();

/** Call `onProgress` while the output of model calls sent with PROGRESS_HEADER `id` keeps arriving, until `stop`. */
export function watchModelProgress(onProgress: () => void): { id: string; stop: () => void } {
  const id = randomUUID();
  progressWatchers.set(id, onProgress);
  return { id, stop: () => progressWatchers.delete(id) };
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
  const progressId = String(req.headers[PROGRESS_HEADER] ?? "");
  for (const [k, v] of Object.entries(req.headers)) {
    const name = k.toLowerCase();
    if (name === PROGRESS_HEADER) continue;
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
    ...(run.replyArgs.size > 0 ? { replyArgs: [...run.replyArgs] } : {}),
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
      // Passed on too: a comment to pi, but its connection isn't silent (undici ends one after five minutes).
      if (frame === PROGRESS_FRAME) progressWatchers.get(progressId)?.();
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

/** Whether an argument the model wrote is blank: of a sealed one, its facts say so. */
export function isBlankArg(text: string): boolean {
  const ref = refOf(text.trim());
  return ref ? currentDataPlaneRun()?.facts.get(ref)?.empty === true : !text.trim();
}

/**
 * Have the data plane seal what the model writes in `tool`'s free-text arguments, for this run.
 * `reply`: they are the run's reply, which claw-auth may reveal to post it.
 */
export function sealArgsFor(tool: string, schema: unknown, opts: { reply?: boolean } = {}): void {
  const run = requireRun();
  const pointers = freeTextPointers(schema).slice(0, 64);
  if (pointers.length > 0) run.sealArgs.set(tool, pointers);
  if (pointers.length > 0 && opts.reply) run.replyArgs.add(tool);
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

const TextMeasureReply = z.object({ texts: z.array(RefFactsSchema.nullable()) });
/** `⟦text:t_…⟧`'s length: what a text the run may not open costs (its marker stays as it is). */
const TEXT_MARKER_LENGTH = 33;

/** Learn the facts of stored texts (`t_…`, their active version) at the data plane; known ones aren't asked again. */
export async function measureTexts(run: DataPlaneRun, ids: string[]): Promise<void> {
  const missing = [...new Set(ids.filter((id) => !run.facts.has(id)))];
  for (let i = 0; i < missing.length; i += MEASURE_BATCH) {
    const batch = missing.slice(i, i + MEASURE_BATCH);
    const { texts } = await op(run, "/v1/measure", { texts: batch }, TextMeasureReply);
    const refused = { chars: TEXT_MARKER_LENGTH, tokens: Math.ceil(TEXT_MARKER_LENGTH / 4), empty: false };
    batch.forEach((id, j) => run.facts.set(id, texts[j] ?? refused));
  }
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
  const refs = collectRefMarkers(text);
  if (!run || refs.length === 0) return null;
  try {
    const reply = await op(run, "/v1/extract", { refs: refs.slice(0, 16), tool, fields }, ExtractReply);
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
  const count = (ref: string, marker: string) => {
    const facts = run.facts.get(ref);
    if (facts) extra += facts.tokens - Math.ceil(marker.length / 4);
  };
  // Each occurrence counts. A stored text's marker of an active version (a prompt, a skill: the
  // only ones a run's model calls fill) stands for its whole text too.
  const json = JSON.stringify(value ?? null);
  for (const m of json.matchAll(REF_MARKER_RE)) count(m[1]!, m[0]);
  for (const m of json.matchAll(TEXT_MARKER_RE)) if (!m[2]) count(m[1]!, m[0]);
  return extra;
}

/**
 * Learn the facts of every reference in `value` this run doesn't know yet (a resumed
 * history), so token estimates count them. Never throws: unknown ones just count as their
 * marker. An image's marker stands for its bytes, which are no text tokens: left out.
 */
export async function learnRefFacts(all: unknown): Promise<void> {
  const run = requireRun();
  const value = JSON.stringify(all ?? null, (_key, v: unknown) => (v && typeof v === "object" && (v as { type?: unknown }).type === "image" ? null : v));
  const ids = collectRefMarkers(value);
  const texts = collectTextMarkers(value).filter(isTextId);
  await measure(run, ids).catch((err) => log.warn(`[data-plane] facts for some references unavailable: ${errorText(err)}`));
  await measureTexts(run, texts).catch((err) => log.warn(`[data-plane] facts for some stored texts unavailable: ${errorText(err)}`));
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

const PrepareReply = z.union([z.strictObject({ refused: z.string() }), z.strictObject({ id: z.string(), call: z.string() })]);
const FinishReply = z.strictObject({
  error: z.enum(["timeout", "output-too-large", "sandbox-outdated", "sandbox-error"]).nullish(),
  failed: z.boolean().nullish(),
  inline: RefSchema.nullish(),
  spilled: z.object({ full: RefSchema, preview: RefSchema }).nullish(),
  chars: z.number().nullish(),
  image: z.object({ ref: RefSchema, mimeType: z.string() }).nullish(),
  attachment: SealedJsonSchema.nullish(),
  stream: z.boolean().nullish(),
});
const sandboxCallRefused = (status: number, err: ErrorReply) => new ToolCallRefused(status, err.error ?? `sandbox call failed: HTTP ${status}`);

/** The call that runs `tool` in a sandbox, sealed to the sandbox router, or why it may not be made. Texts in `args` are markers. */
export function prepareSandboxCall(
  run: DataPlaneRun,
  req: { sandbox: string; namespace: string; tool: string; args: Record<string, unknown>; timeoutSeconds: number; readOnly: boolean; shared: boolean },
) {
  return op(run, "/v1/sandbox/prepare", req, PrepareReply, { refused: sandboxCallRefused });
}

/** The router's sealed answer to call `id`, as a tool result's references. */
export function finishSandboxCall(
  run: DataPlaneRun,
  req: { sandbox: string; namespace: string; id: string; answer: string; cap: number; previewBytes: number },
) {
  return op(run, "/v1/sandbox/finish", req, FinishReply, {
    timeoutMs: LONG_CALL_TIMEOUT_MS,
    refused: sandboxCallRefused,
    learn: (o) => [o.inline, o.spilled?.full, o.spilled?.preview],
  });
}

const FILE_HEADER = "x-claw-sandbox-file";

/**
 * A file the router sends as sealed records, passed on to the data plane as it comes. The proof
 * covers the header that names the call; the data plane checks each record itself.
 */
export async function receiveSandboxFile(
  run: DataPlaneRun,
  call: { sandbox: string; namespace: string; id: string; cap: number; previewBytes: number },
  records: ReadableStream<Uint8Array>,
  timeoutMs: number,
) {
  const path = "/v1/sandbox/file";
  const named = Buffer.from(JSON.stringify(call)).toString("base64url");
  const headers = { ...dataPlaneHeaders(path, named, run), "content-type": "application/octet-stream", [FILE_HEADER]: named };
  const out = await postJson(`${SERVER.dataPlaneUrl}${path}`, headers, records, FinishReply, `data plane ${path}`, AbortSignal.timeout(timeoutMs), sandboxCallRefused);
  for (const r of [out.inline, out.spilled?.full, out.spilled?.preview]) if (r) run.facts.set(r.ref, r.facts);
  return out;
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

/** A result split into items (sift): references for each item, the head and the tail. */
export async function splitRef(run: DataPlaneRun, ref: string, opts: { minItems: number; maxItems: number }) {
  const out = await op(run, "/v1/split", { ref, ...opts }, SplitReply, { timeoutMs: LONG_CALL_TIMEOUT_MS, learn: (o) => [...(o.items ?? []), o.head, o.tail] });
  return out.items ? { ...out, items: out.items } : null;
}

// ── Stored agent texts (the data plane's plane/texts.rs) ────────────────────
// A run's prompts, skills and memory files arrive as `⟦text:t_…⟧` markers the data plane fills in
// its model calls. The run writes memory files and proposes skill changes there; claw-auth then
// stores only the marker it gets back.

const WrittenText = z.object({ id: z.string(), version: z.number().int(), marker: z.string(), facts: RefFactsSchema, created: z.boolean() });
export type WrittenText = z.infer<typeof WrittenText>;

/** A memory file of the run's person (or with `shared`, its agent's): `content` may hold the model's references. */
export async function writeMemoryText(
  run: DataPlaneRun,
  input: { agentSlug: string; name: string; mode: "append" | "replace"; content: string; shared?: boolean },
): Promise<WrittenText> {
  const out = await op(run, "/v1/texts/write", input, WrittenText);
  run.facts.set(out.id, out.facts);
  return out;
}

const ProposedText = z.object({ id: z.string(), version: z.number().int(), base: z.number().int(), versionMarker: z.string(), diff: z.object({ added: z.number(), removed: z.number() }) });
export type ProposedText = z.infer<typeof ProposedText>;
export type TextChange = { edits: Array<{ oldText: string; newText: string }> } | { content: string };

/** A proposed version of skill body `skill` (a text id this run may open), made on its active version. */
export async function proposeSkillText(run: DataPlaneRun, skill: string, change: TextChange, summary?: string): Promise<ProposedText> {
  return op(run, "/v1/texts/propose", { skill, ...change, ...(summary ? { summary } : {}) }, ProposedText, { timeoutMs: LONG_CALL_TIMEOUT_MS });
}

const SkillBlob = z.object({ id: z.string(), version: z.number().int(), data: z.string() });

/** A skill file's stored text as bytes, for the session's skills dir only (deleteSessionSkills removes them). */
export async function skillFileBytes(run: DataPlaneRun, id: string): Promise<Buffer> {
  const { data } = await op(run, "/v1/texts/blob", { id }, SkillBlob, { timeoutMs: LONG_CALL_TIMEOUT_MS });
  return Buffer.from(data, "base64");
}
