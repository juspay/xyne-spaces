/**
 * claw-auth's side of the data plane (xyne-claw-data-plane).
 *
 * Every run starts there. claw-auth hands over the run's scope token with what the run
 * starts from (task, context, the files the user attached: run-files.ts); the data plane
 * mints the run id and seals them in the run's conversation itself. The provider keys the run
 * may use are listed in its scope token (`creds`); they stay in claw-auth's tables, sealed by
 * the vault, which opens one for the data plane per model call. The runtime gets references,
 * facts, file names and credential handles, never the text or the keys, and makes its model
 * calls through the data plane.
 *
 * The run waits in the queue holding only references. When a pod picks it up it asks
 * claw-auth for a claim ticket (POST /data-plane/ticket, routes/run.ts) and binds the run
 * to its own key at the data plane; a retried attempt asks again.
 *
 * The reply's text never passes through the runtime: the data plane streams its text and
 * thinking deltas to claw-auth (POST /data-plane/stream, routes/run.ts), which forwards them
 * to the progress target stored with the run here (data-plane-reply.ts). The runtime can't
 * name that target. What the runtime gets in place of a key: data-plane-credentials.ts.
 */

import { isAgentRunUser } from "./agent-owned-run.js";
import { internalFetch } from "./safe-fetch.js";
import { createHash, randomUUID } from "node:crypto";
import { Agent } from "undici";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { CONFIG } from "../config.js";
import { redisService } from "../redis.js";
import { asSealedImport, prisma, type AppTransactionClient } from "../db.js";
import { collectRefMarkers, isRefsOnly, isTextId, isTextMarker, parseTextMarker, REF_MARKER_START, textMarker } from "xyne-claw-shared/text-refs";
import { configTexts } from "xyne-claw-shared/agent-config-texts";
import { CardClick, DeviceSignature, INTAKE_KEY_CHANGED, TASK_SEAL_REFUSED, TransitKey, type RunClient, type SealedTask } from "./transit.js";
import { createLogger } from "../logger.js";
import type { RunFile } from "./run-files.js";
import { errMsg } from "./errors.js";
import type { PasskeyProof } from "./passkey-proof.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import { ENCRYPTION_SCOPE_TOKEN_HEADER, MAX_RUN_CREDENTIALS, runEncryptionScopeToken } from "./encryption-scope-token.js";
import type { ProviderConfig } from "./agent-provider-config.js";
import { runtimeKey } from "./providers.js";
import { credentialClaim, credentialHandle, type CredentialScope } from "./provider-credential-scope.js";
import { mintEncryptionScopeToken, signedRequestScopeToken } from "./encryption-scope-token.js";
import type { DispatchRequest } from "xyne-claw-shared/mcp/protocol";
import { keepBotNote } from "./bot-notes.js";
import { getAgentBotAuth } from "./spaces-bot.js";
import { readNote, signNote } from "./session-note.js";

const log = createLogger("data-plane");

const TIMEOUT_MS = 10_000;
/** runs/start seals every attached file (vault, GCS, database) before it answers. */
const START_TIMEOUT_MS = 60_000;
/** A delivered file read whole. */
const FILE_TIMEOUT_MS = 120_000;
/** As long as the run's session token. */
const RUN_KEY_TTL_SECONDS = 6 * 60 * 60;
const runKey = (sessionId: string) => `sealed:claw:data-plane-run:${sessionId}`;

const RefFacts = z.object({ chars: z.number(), tokens: z.number(), empty: z.boolean() });
type RefFacts = z.infer<typeof RefFacts>;
const SealedText = z.object({ ref: z.string().min(1), marker: z.string().min(1), facts: RefFacts });
type SealedText = z.infer<typeof SealedText>;

/** What the runtime names the platform model's and the classifier's keys by: the data plane's own config. */
export const PLATFORM_CREDENTIAL = "platform";
export const CLASSIFIER_CREDENTIAL = "classifier";

const CredentialScopeShape = z.object({ org: z.string(), user: z.string(), agent: z.string().optional(), path: z.string() });

/** Who a run's scope token is for and what it lists: kept to mint it again with more credentials. */
const RunTokenScope = z.object({
  sessionId: z.string(),
  orgId: z.string(),
  userId: z.string(),
  agentId: z.string().optional(),
  conversationId: z.string().optional(),
  ttlSeconds: z.number().optional(),
  creds: z.array(CredentialScopeShape),
  automation: z.boolean(),
});
export type RunTokenScope = z.infer<typeof RunTokenScope>;

/**
 * Where a run's live reply goes: the progress URL its caller gave, plus the conversation
 * fields every progress POST carries (the bridge stamps the same ones).
 */
const ProgressTarget = z.object({ url: z.string(), conversationId: z.string().optional(), agentSlug: z.string().optional() });
export type ProgressTarget = z.infer<typeof ProgressTarget>;

const nonEmpty = z.string().min(1);
/** A run's progress target from its /run fields; undefined when it has no progress URL. */
const ProgressFields = z
  .object({ progressUrl: nonEmpty, conversationId: nonEmpty.optional().catch(undefined), agentSlug: nonEmpty.optional().catch(undefined) })
  .transform(({ progressUrl, ...conv }): ProgressTarget => ({ url: progressUrl, ...conv }));

export const progressTargetOf = (run: unknown): ProgressTarget | undefined => ProgressFields.safeParse(run).data;

/**
 * What the runtime may know about the task without its text: its reference, facts, the
 * slash command it starts with (the runtime looks the name up in its own command table), and
 * the thread message a mention run replies to (the runtime reads it before the first turn).
 */
const TaskMeta = z.object({ ref: z.string(), facts: RefFacts, command: z.string().optional(), message: z.string().optional() });
type TaskMeta = z.infer<typeof TaskMeta>;

/**
 * The user's approval for a run (the data plane's devices.rs):
 * - their browser's device signature over the conversation, the transit key and what the run is
 *   for: the SHA-256 of its exact task (a chat turn), or the Spaces message it answers (`message`,
 *   a thread or DM message; the data plane then builds the instruction itself and ignores the task),
 *   with `card` for a click on that message's card (the action and the values as the browser sent
 *   them; no task is sent, the data plane words it from the click);
 * - a scheduled job's delegation (the job named here; the data plane looks up what its owner
 *   signed and checks the run's task and context);
 * - `continues`: a /goal loop turn after the first, inside a run the user approved with their
 *   device (that run's id, never a continuation's). It carries no task, context or files: the data
 *   plane writes the turn's text from its own template (`turn`), for the same user and
 *   conversation, in the loop's order and within its time and count bounds
 *   (plane/loops.rs). claw-auth only decides which turn comes next, and may lower the loop's turn
 *   limit to the goal's own (`maxTurns`), never raise it.
 */
// "brain-next-batch": the next batch of a brain build (lib/brain-card.ts); the data plane allows it
// only after a Build all click, and the goal turns never after one (turns.rs allowed_after).
export const GoalTurnKind = z.enum(["goal-next", "goal-audit", "goal-audit-fix", "brain-next-batch"]);
export type GoalTurnKind = z.infer<typeof GoalTurnKind>;
const GoalTurn = z.object({ turn: GoalTurnKind, maxTurns: z.number().int().positive().optional() });
export type GoalTurn = z.infer<typeof GoalTurn>;
const RunApproval = z.union([
  z.object({ deviceSignature: z.string(), message: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(), card: CardClick.optional(), spacesAgent: z.string().optional() }),
  z.object({ delegation: z.object({ job: z.string() }) }),
  GoalTurn.extend({ continues: z.string() }),
  // A run the agent owns: Spaces' word that one of its events started it.
  z.object({ spacesAgent: z.string() }),
]);
export type RunApproval = z.infer<typeof RunApproval>;

/** What claw-auth keeps per session (in Redis): the run, its token's scope, the task's metadata. */
const StoredRun = z.object({
  runId: z.string(),
  progress: ProgressTarget.optional(),
  token: RunTokenScope.optional(),
  task: TaskMeta.optional(),
  /** The marker of the run's context, when it had one. */
  context: z.string().optional(),
  /** The marker of the chat's title, when the run was asked for one (sealedTitleOf). */
  title: z.string().optional(),
  /** Its answer goes to the browser as markers (isTransitRun). */
  transit: z.boolean().optional(),
});
type StoredRun = z.infer<typeof StoredRun>;

/** The `/name` a task starts with (followed by whitespace or the end), lowercased. */
export function taskCommandName(task: string): string | undefined {
  return /^(\/[a-z0-9][a-z0-9_-]*)(?:\s|$)/.exec(task.trimStart().toLowerCase())?.[1];
}

/**
 * The task runs/start gets, and the command the runtime is told. A chat turn's device signature
 * names the SHA-256 of the user's text (`signedTask`): the run starts with it unchanged, byte for
 * byte, and claw-auth's own wording (`task`, e.g. studio mode's `/design <text>`) is never sent;
 * only its leading command is, as the run's command, unless claw-auth names one (`command`, an
 * agent's autoGoal). The runtime expands the command (xyne-claw task-commands.ts).
 */
export function runStartText(input: { task: string; signedTask?: string | undefined; command?: string | undefined }): {
  task: string;
  command?: string;
} {
  const command = input.command ?? taskCommandName(input.task);
  return { task: input.signedTask ?? input.task, ...(command ? { command } : {}) };
}

/** The command a device signature names beside its message (task-command-names.ts messageCommand). The data plane checks the signature. */
export function signedCommand(deviceSignature: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(deviceSignature.split(".")[1] ?? "", "base64url").toString("utf8")) as { command?: unknown };
    return typeof claims.command === "string" ? claims.command : undefined;
  } catch {
    return undefined;
  }
}

/** A command sent in a Spaces message, and what proves it: the sender's device signature, with Spaces' word for the agent it went to. */
export interface SignedCommand {
  command: string;
  deviceSignature: string;
  message: string;
  spacesAgent?: string | undefined;
}

/** What `/v1/commands/check` needs besides the command, for `userId`'s message to `agent` in `conversationId`. */
export function commandProof(signed: SignedCommand, agent: { id: string; orgId: string }, userId: string, conversationId: string): { scopeToken: string; deviceSignature: string; message: string; spacesAgent?: string } {
  return { scopeToken: signedRequestScopeToken(agent, userId, conversationId), deviceSignature: signed.deviceSignature, message: signed.message, ...(signed.spacesAgent ? { spacesAgent: signed.spacesAgent } : {}) };
}

/** Have the data plane check a control command (plane/commands.rs): a DataPlaneError 403 when the sender's device didn't sign it. */
export async function checkCommand(signed: SignedCommand, agent: { id: string; orgId: string }, userId: string, conversationId: string): Promise<void> {
  const { scopeToken, ...proof } = commandProof(signed, agent, userId, conversationId);
  await call("/v1/commands/check", { ...proof, command: signed.command }, AnyObject, { [ENCRYPTION_SCOPE_TOKEN_HEADER]: scopeToken });
}

export class DataPlaneError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The data plane's own reason (its reply's `error`), e.g. "no-passkey". */
    readonly reason?: string,
  ) {
    super(message);
    this.name = "DataPlaneError";
  }
}

/**
 * prepareRun's answer (start-run.ts) when the data plane refused a turn the browser sealed (lib/transit.ts): the
 * intake key changed, or the device signature doesn't name this box, this intake key or this command.
 * Undefined for any other refusal, which keeps its own answer.
 */
export function sealedTaskRefusal(err: unknown): { status: number; error: string } | undefined {
  if (!(err instanceof DataPlaneError)) return undefined;
  if (err.status === 409 && err.reason === INTAKE_KEY_CHANGED) return { status: 409, error: INTAKE_KEY_CHANGED };
  if (err.status === 403 && (["signature-wrong-task", "signature-wrong-intake-key", "signature-wrong-command"].includes(err.reason ?? ""))) {
    return { status: 403, error: TASK_SEAL_REFUSED };
  }
  return undefined;
}

/** History opens carry up to 500 texts. */
const MAX_REPLY_BYTES = 64 * 1024 * 1024;

/** `timeoutMs` is each call's deadline: undici's own five-minute wait for a reply's headers is shorter than MCP_TIMEOUT_MS. */
let slow: Agent | undefined;
const slowReplies = (): Agent => (slow ??= new Agent({ headersTimeout: 0 }));

const AnyObject = z.record(z.string(), z.unknown());
const ErrorReply = z.object({ error: z.string() });

/** POST `body` to the data plane and parse its JSON reply with `schema` (502 when it doesn't fit). */
async function call<S extends z.ZodType>(
  path: string,
  body: Record<string, unknown>,
  schema: S,
  headers: Record<string, string> = {},
  timeoutMs = TIMEOUT_MS,
): Promise<z.output<S>> {
  if (!CONFIG.clawDataPlaneUrl) throw new DataPlaneError(503, "CLAW_DATA_PLANE_URL not configured");
  let res: Response;
  try {
    res = await internalFetch(
      `${CONFIG.clawDataPlaneUrl}${path}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...serviceAuthHeaders("xyne-claw-data-plane", "POST", path), ...headers },
        body: JSON.stringify(body),
        dispatcher: slowReplies(),
      } as unknown as RequestInit,
      { timeoutMs, maxResponseBytes: MAX_REPLY_BYTES },
    );
  } catch (err) {
    throw new DataPlaneError(503, `data plane unreachable: ${errMsg(err)}`);
  }
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = ErrorReply.safeParse(json).data?.error;
    throw new DataPlaneError(res.status, `data plane ${path} ${res.status}: ${reason ?? "unknown"}`, reason);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new DataPlaneError(502, `data plane: bad ${path} reply`);
  return parsed.data;
}

const approvedRunKey = (userId: string, conversationId: string) => `sealed:claw:approved-run:${userId}:${conversationId}`;

/** A run the user approved with their device: its id, and the browser key its reply went to. */
const ApprovedRun = z.object({ runId: z.string(), transitKey: TransitKey.optional() });
export type ApprovedRun = z.infer<typeof ApprovedRun>;

/**
 * The latest run `userId` approved with their device in `conversationId` (never a continuation:
 * continuations don't chain), which a turn claw-auth starts on its own there names as
 * `continues`, with that run's transit key (the data plane wants exactly it, or none when the run
 * had none). Undefined when there is none; kept 6 hours, the data plane's own bound.
 */
export async function approvedRunIn(userId: string, conversationId: string): Promise<ApprovedRun | undefined> {
  const key = approvedRunKey(userId, conversationId);
  return kept(ApprovedRun, key, await redisService.getConnection().get(key).catch(() => null));
}

async function storeRun(sessionId: string, run: StoredRun): Promise<void> {
  const key = runKey(sessionId);
  await redisService.getConnection().setex(key, RUN_KEY_TTL_SECONDS, signNote(key, run));
}

/** The record kept at `key` (signNote) as `schema`; undefined when absent, not claw-auth's or not that shape. */
export function kept<S extends z.ZodType>(schema: S, key: string, raw: string | null): z.output<S> | undefined {
  return schema.safeParse(readNote<unknown>(key, raw)).data;
}

async function storedRun(sessionId: string): Promise<StoredRun | undefined> {
  const key = runKey(sessionId);
  return kept(StoredRun, key, await redisService.getConnection().get(key));
}

/** The markers the session's run holds its task and context under, and its command. Undefined when the run isn't stored. */
export async function runInputMarkers(sessionId: string): Promise<{ task: string; context?: string; command?: string } | undefined> {
  const run = await storedRun(sessionId);
  if (!run?.task) return undefined;
  return { task: `${REF_MARKER_START}${run.task.ref}⟧`, ...(run.context ? { context: run.context } : {}), ...(run.task.command ? { command: run.task.command } : {}) };
}

const transitRunKey = (runId: string) => `sealed:claw-dp:transit:${runId}`;

/** A transit run's browser side, by run id: its user and the run key wrapped for their browser. */
const TransitRunRecord = z.object({ userId: z.string(), streamKeys: z.array(z.unknown()) });

/** Longer than bot-notes.ts leaves a Redis that didn't answer alone. */
const JOB_TICKET_RETRY_MS = 15_000;

const StartReply = z.object({
  runId: z.string().min(1),
  /** `facts.command`: the leading /command of the task the data plane filled (a job's or an agent's has no text here). */
  task: SealedText.extend({ facts: RefFacts.extend({ command: z.string().optional() }) }),
  context: SealedText.optional(),
  /** The names the run's files were saved under (a taken name gets a suffix). */
  files: z.array(z.string()).optional(),
  streamKeys: z.array(z.unknown()).optional(),
  /** Where the chat's title will be, when the run was asked for one. */
  title: z.object({ marker: z.string().min(1) }).optional(),
  /** A scheduled job's run: the data plane's ticket for Spaces (lib/bot-notes.ts). */
  jobTicket: z.string().min(1).optional(),
});

async function transitRun(runId: string): Promise<z.infer<typeof TransitRunRecord> | undefined> {
  const key = transitRunKey(runId);
  return kept(TransitRunRecord, key, await redisService.getConnection().get(key));
}

/** A transit run's wrapped run key, for `userIds` (the requester's ids) only; null otherwise. */
export async function streamKeysForRun(runId: string, userIds: readonly string[]): Promise<unknown[] | null> {
  const record = await transitRun(runId);
  return record && userIds.includes(record.userId) ? record.streamKeys : null;
}

/** A little over the data plane's own wait for a title being made (its plane/title.rs `outcome`). */
const TITLE_TIMEOUT_MS = 40_000;

/**
 * The marker of the chat title the session's run made at the data plane, which says whether it did:
 * the marker is known from the run's start, the title is made beside its first model call. Undefined
 * when the run was asked for none, or none was made.
 */
export async function sealedTitleOf(sessionId: string): Promise<string | undefined> {
  const run = await storedRun(sessionId);
  if (!run?.title) return undefined;
  const { made } = await call("/v1/runs/title", { runId: run.runId }, z.object({ made: z.boolean() }), {}, TITLE_TIMEOUT_MS);
  return made ? run.title : undefined;
}

/** The session's run is a transit run: its answer and cards stay markers (lib/transit.ts). Throws when Redis can't say. */
export async function isTransitRun(sessionId: string): Promise<boolean> {
  return (await storedRun(sessionId))?.transit === true;
}

/**
 * A transit run's citation tokens for the browser, which checks the answer itself once it has
 * opened it (stored by finalize in `AgentRun.metadata.citationTokens`). Undefined for other runs.
 */
export async function transitCitationTokens(sessionId: string): Promise<string[] | undefined> {
  if (!(await isTransitRun(sessionId))) return undefined;
  const run = await prisma.agentRun.findUnique({ where: { sessionId }, select: { metadata: true } }).catch((err: unknown) => {
    log.warn(`[data-plane] citation tokens not read session=${sessionId}: ${errMsg(err)}`);
    return null;
  });
  return citationTokensOf(run?.metadata);
}

/** `AgentRun.metadata.citationTokens` (finalize stores them: agentRunRepository.ts), or undefined when it has none. */
const RunCitationTokens = z.object({ citationTokens: z.array(z.string()) });
export const citationTokensOf = (metadata: unknown): string[] | undefined => RunCitationTokens.safeParse(metadata).data?.citationTokens;

/**
 * Texts for one browser key (history): `{ keyId, epk, items }`, references not found left out.
 * `deviceSignature`: the browser's signature over the conversation, key and references.
 */
/** `editor`: for an agent-owned conversation, the agent editor whose device signed the open. */
export async function openForBrowser(scopeToken: string, refs: string[], key: TransitKey, deviceSignature?: string, editor?: string): Promise<Record<string, unknown>> {
  return call("/v1/refs/open-for", { refs, key, ...(deviceSignature ? { deviceSignature } : {}), ...(editor ? { editor } : {}) }, AnyObject, { [ENCRYPTION_SCOPE_TOKEN_HEADER]: scopeToken });
}

/**
 * The user's passkeys and devices, kept by the data plane (devices.rs). claw-auth names the
 * user; what the browser signed (with a passkey) is passed through unread.
 */
export async function deviceCall(op: string, user: { orgId: string; userId: string }, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  // These two email the user before they answer.
  const timeoutMs = op === "register" || op === "register-resend" ? START_TIMEOUT_MS : TIMEOUT_MS;
  return call(`/v1/devices/${op}`, { ...body, org: user.orgId, user: user.userId }, AnyObject, {}, timeoutMs);
}

const SandboxProfiles = z.object({ profiles: z.array(z.object({ profile: z.string(), template: z.string(), repos: z.array(z.string()) })) });

/** Under the runtime's own wait for a run's profiles (apps/xyne-claw/src/sandbox-repo-configs.ts), which then still gets the others. */
const PROFILES_TIMEOUT_MS = 3_000;

/** The sandbox profiles that list repos the org's admins added (POST /devices/sandbox-repos-change). */
export async function orgSandboxProfiles(orgId: string): Promise<z.infer<typeof SandboxProfiles>["profiles"]> {
  return (await call("/v1/orgs/sandbox-profiles", { org: orgId }, SandboxProfiles, {}, PROFILES_TIMEOUT_MS)).profiles;
}

/** Take back the address approved for an org's connector (its type, as mcp-connector-approve names it). Fine when there is none. */
export async function forgetConnectorAddress(org: string, server: string): Promise<void> {
  await call("/v1/connectors/forget-address", { org, server }, z.object({ ok: z.literal(true) }));
}

const PasskeyList = z.object({ passkeys: z.array(z.unknown()) });

/** Whether the user has a passkey at the data plane; undefined when that can't be told. */
export async function hasPasskey(user: { orgId: string; userId: string }): Promise<boolean | undefined> {
  try {
    const list = PasskeyList.safeParse(await deviceCall("list", user, {}));
    return list.success ? list.data.passkeys.length > 0 : undefined;
  } catch (err) {
    log.warn(`passkey lookup failed user=${user.userId}: ${errMsg(err)}`);
    return undefined;
  }
}

export async function dataPlaneRunFor(sessionId: string): Promise<string | null> {
  return (await storedRun(sessionId))?.runId ?? null;
}

/**
 * The progress target of `sessionId`'s run, when `runId` is that run. The data plane names
 * both; a run id that isn't the session's current one gets nothing.
 */
export async function progressTargetFor(sessionId: string, runId: string): Promise<(ProgressTarget & { userId?: string }) | null> {
  const run = await storedRun(sessionId);
  if (!run || run.runId !== runId || !run.progress) return null;
  // The run's user: the relay posts with the run's token (lib/data-plane-reply.ts).
  return { ...run.progress, ...(run.token?.userId ? { userId: run.token.userId } : {}) };
}

/** The stored credentials `configs` use, each once (by handle). */
function credentialsOf(configs: Array<Record<string, ProviderConfig> | undefined>): CredentialScope[] {
  const out = new Map<string, CredentialScope>();
  for (const cfg of configs.flatMap((c) => Object.values(c ?? {}))) {
    if (cfg.credential) out.set(credentialHandle(cfg.credential), cfg.credential);
  }
  return [...out.values()];
}

/**
 * The credentials a run's token lists: the run's own providers first, then its callees'; at
 * most MAX_RUN_CREDENTIALS (a callee whose key doesn't fit uses the next provider or the
 * platform model).
 */
export function runCredentials(own: Record<string, ProviderConfig> | undefined, callees: Array<Record<string, ProviderConfig> | undefined> = []): CredentialScope[] {
  const all = credentialsOf([own, ...callees]);
  if (all.length > MAX_RUN_CREDENTIALS) log.warn(`[data-plane] ${all.length} credentials for one run; the token lists the first ${MAX_RUN_CREDENTIALS}`);
  return all.slice(0, MAX_RUN_CREDENTIALS);
}

/**
 * Replace each config's key with its credential's handle: the runtime sends it as the key to
 * its data-plane shim, so its "is a provider configured" checks hold, and the data plane has
 * the vault open the real key. A config whose credential the run's token doesn't list is
 * left out. Copilot is left out too: its GitHub token is exchanged for a Copilot token inside
 * the runtime today, which the data plane doesn't do yet; those runs use the next provider or
 * the platform model.
 */
export function handOutProviderConfigs(
  configs: Record<string, ProviderConfig> | undefined,
  listed: CredentialScope[],
): Record<string, ProviderConfig> | undefined {
  const handles = new Set(listed.map(credentialHandle));
  const entries = Object.entries(configs ?? {}).flatMap(([provider, cfg]): Array<[string, ProviderConfig]> => {
    if (provider === "copilot") {
      log.warn("[data-plane] copilot is not supported through the data plane yet; dropped");
      return [];
    }
    const handle = cfg.credential && credentialHandle(cfg.credential);
    if (!handle || !handles.has(handle)) {
      log.warn(`[data-plane] ${provider}: credential not listed for the run; dropped`);
      return [];
    }
    const apiKey = runtimeKey(provider, cfg, handle);
    const { credential: _credential, ...rest } = cfg;
    return [[provider, { ...rest, apiKey }]];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/**
 * A callee's providers inside a running run (it delegates mid-run): the run's token is minted
 * again with the callee's credentials added and swapped in at the data plane (runs/credentials),
 * for the same run only. Returns the callee's configs with handles.
 */
export async function addRunCredentials(sessionId: string, configs: Record<string, ProviderConfig> | undefined): Promise<Record<string, ProviderConfig> | undefined> {
  const creds = await withRunTokenLock(sessionId, async () => {
    const run = await storedRun(sessionId);
    if (!run?.token) throw new DataPlaneError(409, "no data-plane run for this session");
    const known = new Set(run.token.creds.map(credentialHandle));
    const added = credentialsOf([configs]).filter((c) => !known.has(credentialHandle(c)));
    const listed = [...run.token.creds, ...added].slice(0, MAX_RUN_CREDENTIALS);
    if (listed.length > run.token.creds.length) {
      const token = { ...run.token, creds: listed };
      const scopeToken = runEncryptionScopeToken(token);
      if (!scopeToken) throw new DataPlaneError(503, "no scope token for the run");
      await call("/v1/runs/credentials", { runId: run.runId }, z.unknown(), { [ENCRYPTION_SCOPE_TOKEN_HEADER]: scopeToken });
      await storeRun(sessionId, { ...run, token });
    }
    return listed;
  });
  return handOutProviderConfigs(configs, creds);
}

/**
 * Let a running run's data plane open one more stored credential (an MCP connection its tool
 * call uses): the token is minted again with it listed and swapped in, for the same run only.
 * No-op when it is already listed. Serialized per session: two tool calls adding different
 * credentials at once would otherwise each swap in a token without the other's.
 */
export async function listRunCredential(sessionId: string, credential: CredentialScope): Promise<void> {
  const handle = credentialHandle(credential);
  const listed = (run: StoredRun | undefined) => run?.token?.creds.some((c) => credentialHandle(c) === handle) ?? false;
  if (listed(await storedRun(sessionId))) return;
  await withRunTokenLock(sessionId, async () => {
    const run = await storedRun(sessionId);
    if (!run?.token) throw new DataPlaneError(409, "no data-plane run for this session");
    if (listed(run)) return;
    if (run.token.creds.length >= MAX_RUN_CREDENTIALS) throw new DataPlaneError(409, `the run already uses ${MAX_RUN_CREDENTIALS} credentials`);
    const token = { ...run.token, creds: [...run.token.creds, credential] };
    const scopeToken = runEncryptionScopeToken(token);
    if (!scopeToken) throw new DataPlaneError(503, "no scope token for the run");
    await call("/v1/runs/credentials", { runId: run.runId }, z.unknown(), { [ENCRYPTION_SCOPE_TOKEN_HEADER]: scopeToken });
    await storeRun(sessionId, { ...run, token });
  });
}

const RUN_TOKEN_LOCK_MS = 10_000;

/** Run `fn` holding the session's run-token lock (Redis, so across replicas). */
async function withRunTokenLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const redis = redisService.getConnection();
  const key = `claw:data-plane-run-lock:${sessionId}`;
  const holder = randomUUID();
  const deadline = Date.now() + RUN_TOKEN_LOCK_MS;
  while ((await redis.set(key, holder, "PX", RUN_TOKEN_LOCK_MS, "NX")) !== "OK") {
    if (Date.now() > deadline) throw new DataPlaneError(503, "run token busy");
    await new Promise((r) => setTimeout(r, 50));
  }
  try {
    return await fn();
  } finally {
    if ((await redis.get(key)) === holder) await redis.del(key);
  }
}

interface DataPlaneRunInput {
  sessionId: string;
  scopeToken: string | undefined;
  /** What `scopeToken` was minted from (runEncryptionScopeToken): kept for addRunCredentials. The agent's
   *  id is required: the data plane's run grant opens the agent's own stored texts by it. */
  tokenScope: RunTokenScope & { agentId: string };
  task: string;
  context: string | undefined;
  providerConfigs: Record<string, ProviderConfig> | undefined;
  /** Where the data plane's reply deltas are forwarded. */
  progress?: ProgressTarget | undefined;
  /** A transit run: the browser's key and the run's user (lib/transit.ts). */
  transit?: { key: TransitKey; userId: string } | undefined;
  approval?: RunApproval | undefined;
  /** The task text the device signature names (runStartText), sent instead of `task`. */
  signedTask?: string | undefined;
  /** The task as the browser sealed it (lib/transit.ts), sent in place of any text. */
  sealedTask?: SealedTask | undefined;
  /** Ask for the chat's title, made from the task at the data plane. */
  makeTitle?: boolean | undefined;
  /** The command the runtime expands for this run, when claw-auth names it (runStartText). */
  command?: string | undefined;
  /** The thread message a mention run replies to (TaskMeta `message`). */
  message?: string | undefined;
  /** What the user attached, as text (run-files.ts). */
  files?: RunFile[] | undefined;
  /** The browser request that started the run: on every audit line of the run. */
  client?: RunClient | undefined;
  /**
   * What the user attached, as their browser sent and signed it: the data plane scopes the run's
   * Spaces calls to its channels, tickets and calls (plane/attached.rs). Only with a device
   * signature over a task; the data plane refuses it otherwise.
   */
  attached?: AttachedRef[] | undefined;
  /** The Spaces thread the run replies in: the data plane reads it as the run's agent's bot (spacesHistoryFor). */
  spacesHistory?: SpacesHistoryRequest | undefined;
}

/** A run's Spaces thread, as a caller names it: never a bot, which is always the run's own agent's. */
export const SpacesHistoryRequest = z.object({ conversationId: z.string().min(1).max(256), workspaceId: z.string().min(1).max(256).optional() }).strict();
export type SpacesHistoryRequest = z.infer<typeof SpacesHistoryRequest>;
/** Bot user ids labelled as other agents in the history; the rest read as people. */
const HISTORY_AGENTS_MAX = 500;

/**
 * runs/start `spacesHistory`: the data plane reads and formats the thread as the run's context, so
 * claw-auth never holds it. None when the agent can't act in that workspace (the run starts without it).
 */
async function spacesHistoryFor(agentId: string, req: SpacesHistoryRequest): Promise<Record<string, unknown> | undefined> {
  const auth = await getAgentBotAuth(agentId, req.workspaceId);
  if (!auth) return undefined;
  const installs = await prisma.agentSpacesInstall.findMany({
    where: { workspaceId: auth.workspaceId },
    select: { botUserId: true, agent: { select: { slug: true } } },
    take: HISTORY_AGENTS_MAX,
  }).catch(() => []);
  return {
    botToken: auth.token,
    conversationId: req.conversationId,
    excludeUserId: auth.botUserId,
    agents: Object.fromEntries(installs.filter((i) => i.botUserId !== auth.botUserId).map((i) => [i.botUserId, i.agent.slug])),
    wordLimit: CONFIG.webhookHistoryWordLimit,
  };
}

/** An attached item, as runs/start takes it. */
export type AttachedRef = { type: string; id: string; threadId?: string };

export interface DataPlaneRun {
  runId: string;
  task: SealedText;
  /** See TaskMeta. */
  taskMeta: TaskMeta;
  context?: SealedText;
  providerConfigs?: Record<string, ProviderConfig>;
  /** The platform model's ("spaces") key: the data plane's own (PLATFORM_CREDENTIAL). */
  platformCredentialRef: string;
  /** The classifier's key: the data plane's own (CLASSIFIER_CREDENTIAL). */
  classifierCredentialRef: string;
  /** The names the run's files are saved under at the data plane. */
  files?: string[];
}

/**
 * Start the run at the data plane and seal its inputs. Throws DataPlaneError; a run that
 * can't get here doesn't start.
 */
export async function prepareDataPlaneRun(input: DataPlaneRunInput): Promise<DataPlaneRun> {
  if (!input.scopeToken) throw new DataPlaneError(503, "no scope token for the run (CLAW_ENCRYPTION_URL and CLAW_SERVICE_PRIVATE_KEY are required)");
  if (!input.tokenScope.agentId) throw new DataPlaneError(400, "a run's scope token must name its agent");
  const { transit } = input;
  // A /goal continuation and a card click carry no task: the data plane writes it (RunApproval).
  // A continuation carries no context or files either: it reads the conversation it continues.
  const continuation = !!input.approval && "continues" in input.approval;
  const context = !continuation && input.context?.trim() ? input.context : undefined;
  const cardClick = !!input.approval && "card" in input.approval && !!input.approval.card;
  // A message's run has the command its signature names (`/design`), if any.
  const messageCommand = input.approval && "deviceSignature" in input.approval && input.approval.message && !cardClick ? signedCommand(input.approval.deviceSignature) : undefined;
  // A sealed task has no text here: its command is the one the browser sent beside it and signed.
  const start = input.sealedTask ? runStartText({ task: "", command: input.command }) : runStartText({ ...input, command: messageCommand ?? input.command });
  const spacesHistory = !continuation && input.spacesHistory ? await spacesHistoryFor(input.tokenScope.agentId, input.spacesHistory) : undefined;
  // Everything the run starts from is sealed at the data plane here: the task, the context
  // and what the user attached (run-files.ts). claw gets references and names.
  const { runId, streamKeys, task, context: sealedContext, files, title, jobTicket } = await call(
    "/v1/runs/start",
    {
      ...(continuation || cardClick ? {} : input.sealedTask ? { sealedTask: input.sealedTask, ...(input.command ? { command: input.command } : {}) } : { task: start.task }),
      ...(messageCommand ? { command: messageCommand } : {}),
      ...(input.makeTitle && !continuation && !cardClick ? { title: true } : {}),
      ...(context ? { context } : {}),
      ...(spacesHistory ? { spacesHistory } : {}),
      ...(!continuation && input.files?.length ? { files: input.files } : {}),
      ...(transit ? { transitKeys: [transit.key] } : {}),
      ...(input.client ? { client: input.client } : {}),
      ...(input.attached?.length && input.approval && "deviceSignature" in input.approval && !input.approval.message ? { attached: input.attached } : {}),
      // For a run the agent owns (lib/agent-owned-run.ts), Spaces' note: no person approves it.
      ...(input.approval ?? {}),
    },
    StartReply,
    { [ENCRYPTION_SCOPE_TOKEN_HEADER]: input.scopeToken },
    START_TIMEOUT_MS,
  );
  // Kept before the run can answer: its reply asks Spaces for the bot's token.
  // It is given only once: when Redis isn't answering, one more try after bot-notes' pause.
  if (jobTicket && !(await keepBotNote(jobTicket))) setTimeout(() => void keepBotNote(jobTicket), JOB_TICKET_RETRY_MS).unref();
  if (transit) {
    // The browser fetches the wrapped run key by run id (GET …/chat/stream-keys/:runId).
    if (!streamKeys?.length) throw new DataPlaneError(502, "data plane: no stream keys for a transit run");
    const record: z.infer<typeof TransitRunRecord> = { userId: transit.userId, streamKeys };
    await redisService.getConnection().setex(transitRunKey(runId), RUN_KEY_TTL_SECONDS, signNote(transitRunKey(runId), record));
  }
  // A run the user approved with their device: later turns claw-auth starts on its own in this
  // conversation chain to it (`continues`, approvedRunIn).
  if (input.approval && "deviceSignature" in input.approval && input.tokenScope.conversationId) {
    const approved: ApprovedRun = { runId, ...(transit ? { transitKey: transit.key } : {}) };
    const key = approvedRunKey(input.tokenScope.userId, input.tokenScope.conversationId);
    await redisService
      .getConnection()
      .setex(key, RUN_KEY_TTL_SECONDS, signNote(key, approved))
      .catch((err: unknown) => log.warn(`approved run not kept run=${runId}: ${errMsg(err)}`));
  }
  const providerConfigs = handOutProviderConfigs(input.providerConfigs, input.tokenScope.creds);
  const { command: filledCommand, ...facts } = task.facts;
  const command = continuation || cardClick ? undefined : (filledCommand ?? start.command);
  const message = continuation || cardClick ? undefined : input.message;
  const taskMeta: TaskMeta = { ref: task.ref, facts, ...(command ? { command } : {}), ...(message ? { message } : {}) };
  await storeRun(input.sessionId, {
    runId,
    ...(input.progress ? { progress: input.progress } : {}),
    token: input.tokenScope,
    task: taskMeta,
    ...(sealedContext ? { context: sealedContext.marker } : {}),
    ...(title ? { title: title.marker } : {}),
    ...(transit ? { transit: true } : {}),
  });
  return {
    runId,
    task,
    taskMeta,
    ...(sealedContext ? { context: sealedContext } : {}),
    ...(files?.length ? { files } : {}),
    ...(providerConfigs ? { providerConfigs } : {}),
    platformCredentialRef: PLATFORM_CREDENTIAL,
    classifierCredentialRef: CLASSIFIER_CREDENTIAL,
  };
}

/**
 * A claim ticket for the pod that picked the run up. Fails while another pod still holds
 * the run (its lease hasn't lapsed) or after the run ended.
 */
export async function claimTicketFor(
  sessionId: string,
): Promise<{ runId: string; claimTicket: string; expiresAt: number; platformCredentialRef: string; classifierCredentialRef: string; task?: TaskMeta }> {
  const run = await storedRun(sessionId);
  if (!run) throw new DataPlaneError(404, "no data-plane run for this session");
  const { claimTicket, expiresAt } = await call("/v1/runs/reissue", { runId: run.runId }, z.object({ claimTicket: z.string().min(1), expiresAt: z.coerce.number() }));
  return {
    runId: run.runId,
    claimTicket,
    expiresAt,
    platformCredentialRef: PLATFORM_CREDENTIAL,
    classifierCredentialRef: CLASSIFIER_CREDENTIAL,
    ...(run.task ? { task: run.task } : {}),
  };
}

/**
 * Stop the session's data-plane run (the user pressed Stop): it ends, and its model streams and
 * tool calls in flight there are cut, whatever the runtime does. With `owners`, only a run whose
 * token names one of them. Best effort; false when there is no such run or the data plane didn't
 * answer.
 */
export async function cancelDataPlaneRun(sessionId: string, owners?: readonly string[]): Promise<boolean> {
  const run = await storedRun(sessionId).catch(() => undefined);
  if (!run || (owners && !(run.token && owners.includes(run.token.userId)))) return false;
  const { runId } = run;
  try {
    await call("/v1/runs/cancel", { runId }, z.unknown());
    return true;
  } catch (err) {
    log.warn(`[data-plane] cancel failed session=${sessionId}: ${errMsg(err)}`);
    return false;
  }
}

/** The texts of `refs` the model wrote in `runId` (lib/reveal-answer.ts); others are left out. */
export async function revealRefs(runId: string, refs: string[]): Promise<Record<string, string>> {
  return (await call("/v1/refs/reveal", { runId, refs }, z.object({ texts: z.record(z.string(), z.string()) }))).texts;
}

/** A delivered file's bytes, at most `max` (lib/delivered-files.ts). */
export async function fileBytes(file: { runId: string; ref: string }, max: number): Promise<Buffer> {
  if (!CONFIG.clawDataPlaneUrl) throw new DataPlaneError(503, "CLAW_DATA_PLANE_URL not configured");
  const path = "/v1/files/bytes";
  const res = await internalFetch(
    `${CONFIG.clawDataPlaneUrl}${path}`,
    { method: "POST", headers: { "content-type": "application/json", ...serviceAuthHeaders("xyne-claw-data-plane", "POST", path) }, body: JSON.stringify(file) },
    { timeoutMs: FILE_TIMEOUT_MS, maxResponseBytes: max },
  );
  if (!res.ok) throw new DataPlaneError(res.status, `data plane: ${path} ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Why claw-auth seals text it holds (the data plane's PUT_REASONS). */
export type HeldReason = "backfill" | "rating" | "title" | "note" | "goal" | "flow" | "brief" | "inbound" | "held";
/** The row's owner: its user (AGENT_RUN_USER for an agent-owned row), agent and conversation. */
export type HeldOwner = { orgId: string; userId: string; agentId?: string | undefined; conversationId?: string | undefined };

/**
 * Text claw-auth holds in plain, sealed for the row's owner before it stores the markers
 * (POST /v1/refs/seal, its claw-auth arm: encrypt only, nothing filled). "" and a text that is
 * only markers stay as they are.
 */
export async function sealHeld(owner: HeldOwner, texts: string[], reason: HeldReason): Promise<string[]> {
  const held = (t: string) => t !== "" && !isRefsOnly(t);
  const items = texts.filter(held);
  if (!items.length) return texts;
  const token = mintEncryptionScopeToken({ sessionId: `held-${randomUUID()}`, ...owner, ops: ["encrypt"], ttlSeconds: 60 });
  const reply = await call("/v1/refs/seal", { items: items.map((text) => ({ text })), reason }, z.object({ items: z.array(SealedText) }), { [ENCRYPTION_SCOPE_TOKEN_HEADER]: token });
  if (reply.items.length !== items.length) throw new DataPlaneError(502, "data plane: bad /v1/refs/seal reply");
  const markers = reply.items.map((i) => i.marker);
  return texts.map((t) => (held(t) ? markers.shift()! : t));
}

/** A JSON value sealed as one text: `{ sealedJson: marker }`. */
export async function sealHeldJson(owner: HeldOwner, value: unknown, reason: HeldReason): Promise<{ sealedJson: string }> {
  const [sealedJson] = await sealHeld(owner, [JSON.stringify(value)], reason);
  return { sealedJson: sealedJson! };
}

/** The owner of a run's held text: the run's user, agent and conversation. */
export async function heldOwnerOfRun(run: { orgId: string; userId: string; agentSlug: string; conversationId?: string | null }): Promise<HeldOwner> {
  const agent = await prisma.agent.findUnique({ where: { orgId_slug: { orgId: run.orgId, slug: run.agentSlug } }, select: { id: true } });
  return { orgId: run.orgId, userId: run.userId, agentId: agent?.id, conversationId: run.conversationId ?? undefined };
}

// ── Small model tasks and a loop pass's judge (plane/asks.rs) ───────────────────────────────────

/** The tasks a person can ask (the data plane holds their instructions). */
export const ASK_TASKS = ["write-prompt", "output-format", "suggest-tools", "check"] as const;

/** A task's input as the browser sealed it to the intake key (xyne-claw-shared/browser device.ts sealAsk): up to an 8 MB screenshot. */
export const AskBox = z.object({ keyId: z.string().min(1).max(64), epk: z.string().min(1).max(256), sealed: z.string().min(1).max(16 * 1024 * 1024) }).strict();

/** Over the data plane's own 45 s for the model. */
const ASK_TIMEOUT_MS = 55_000;

/** One task for a person's browser (POST /v1/ask): the input goes and the answer comes sealed. `context`: the tool catalog, for suggest-tools. */
export async function askForBrowser(
  actor: TextActor,
  ask: { task: (typeof ASK_TASKS)[number]; input: z.infer<typeof AskBox>; context?: Record<string, unknown>; key: TransitKey; deviceSignature: string },
): Promise<Record<string, unknown>> {
  return call("/v1/ask", { org: actor.orgId, user: actor.userId, ...ask }, AnyObject, {}, ASK_TIMEOUT_MS);
}

/** Who judges a loop's pass: a question the data plane holds itself, or a stored `loop-judge` text. */
export type PassJudge = { kind: "ui-test" } | { text: string };
const JudgeAnswer = z.object({ value: z.boolean().nullable(), confidence: z.number().nullable(), unsure: z.boolean() });
export type JudgeAnswer = z.infer<typeof JudgeAnswer>;
const PassJudged = z.object({ answers: z.record(z.string(), JudgeAnswer), unavailable: z.boolean() });

/** The data plane's cap on a judge's references; it reads the end of the text. */
const MAX_JUDGE_REFS = 50;
const JUDGE_TIMEOUT_MS = 35_000;

/**
 * The judge's answers on the pass `sessionId` ran, whose stored result is `result` (POST /v1/judge):
 * the data plane opens the result's references and the question, under the pass's own scope.
 */
export async function judgePass(sessionId: string, result: string, judge: PassJudge): Promise<z.infer<typeof PassJudged>> {
  const run = await storedRun(sessionId);
  if (!run?.token) throw new DataPlaneError(404, "no data-plane run for this session");
  const { orgId, userId, agentId, conversationId } = run.token;
  const token = mintEncryptionScopeToken({ sessionId: `judge-${randomUUID()}`, orgId, userId, agentId, conversationId, ops: ["decrypt"], ttlSeconds: 60 });
  return call("/v1/judge", { runId: run.runId, result: collectRefMarkers(result).slice(-MAX_JUDGE_REFS), judge }, PassJudged, { [ENCRYPTION_SCOPE_TOKEN_HEADER]: token }, JUDGE_TIMEOUT_MS);
}

/** A mention's text as Spaces sealed it to the data plane, and Spaces' signed note of which message it is and whom it mentions. */
export const SealedMention = z.object({ content: z.string().min(1), note: z.string().min(1) });
export type SealedMention = z.infer<typeof SealedMention>;

/** `failed`: no model gave an answer, so it is a no. The markers are sealed for the twin's owner; `records` and `trace` each hold a JSON value. */
const TwinGateReply = z.object({ respond: z.boolean(), confidence: z.number(), failed: z.boolean().optional(), reason: z.string(), preview: z.string(), records: z.string(), trace: z.string() });
export type TwinGateReply = z.infer<typeof TwinGateReply>;

/** Over the data plane's own four minutes for the model, which decodes slowly under load. */
const TWIN_GATE_TIMEOUT_MS = 270_000;

/** Whether `owner`'s twin should look at a message that mentions them (POST /v1/twin-gate, plane/twin_gate.rs). */
export async function askTwinGate(
  owner: HeldOwner,
  mention: SealedMention,
  known: { channelName?: string; senderName?: string; patterns: string[]; stats?: string; inThread: boolean },
): Promise<TwinGateReply> {
  const token = mintEncryptionScopeToken({ sessionId: `twin-gate-${randomUUID()}`, ...owner, ops: ["encrypt", "decrypt"], ttlSeconds: 600 });
  return call("/v1/twin-gate", { ...mention, ...known }, TwinGateReply, { [ENCRYPTION_SCOPE_TOKEN_HEADER]: token }, TWIN_GATE_TIMEOUT_MS);
}

// ── MCP connections ────────────────────────────────────────────────────────────
//
// claw-auth never opens a person's MCP connection (lib/mcp-credential-vault.ts). Whatever it
// still does with one, it asks the data plane to do, naming the row by its vault scope and
// passing the person's proof through unread: their browser's device signature, or a
// delegation they signed for a feature with no browser behind it. The data plane checks the
// proof, opens the row, refreshes an OAuth token when it is about to expire, and answers with
// the result only. The scope token names the acting PERSON (whose device signed), never the
// row's pseudo-owner; for agent, subagent and org rows claw-auth's call vouches that the person
// may use the row.

/**
 * What a person signed a standing grant for (devices.rs `delegate-connection`). Disabled: the data
 * plane no longer accepts "gmail-inbox" (the feature is off); kept in the type for
 * the switched-off code that still names it.
 */
export const CONNECTION_FEATURES = ["gmail-inbox", "app-connectors", "automation-approve"] as const;
export type ConnectionFeature = (typeof CONNECTION_FEATURES)[number];

/** The person's approval for one use of a connection. */
export type ConnectionProof = { deviceSignature: string } | { delegation: { feature: ConnectionFeature } };

/** Whose row a connection list or health check is on, as the browser signs it. */
export type ConnectionOwner = "user" | "org" | `agent:${string}:${string}` | `subagent:${string}:${string}`;

/** The person acting, and so the scope token's owner. */
export interface ConnectionActor {
  orgId: string;
  userId: string;
  /** The agent the call is for (its id): whose grants a connection that isn't the person's or
   *  the agent's own needs (data plane grants.rs), as a run's token names its agent. */
  agentId?: string | undefined;
}

/** Who is acting (the scope token's owner): the person's org and id, or `agentOrgId` for a run the agent owns. */
export async function connectionActor(userId: string, agentOrgId?: string): Promise<ConnectionActor> {
  if (isAgentRunUser(userId) && agentOrgId) return { orgId: agentOrgId, userId };
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  if (!user?.orgId) throw new Error(`no org for user ${userId}`);
  return { orgId: user.orgId, userId };
}

const MCP_SCOPE_TOKEN_TTL_SECONDS = 120;
/** A tool call or a cold server start can take long; the data plane has its own limits. */
const MCP_TIMEOUT_MS = 10 * 60_000;

/** A scope token for one MCP row (none for a Spaces call), owned by the acting person. */
function connectionScopeToken(actor: ConnectionActor, credential: CredentialScope | undefined): string {
  if (!CONFIG.clawEncryptionUrl) throw new DataPlaneError(503, "CLAW_ENCRYPTION_URL not configured");
  return mintEncryptionScopeToken({
    sessionId: `mcp-${randomUUID()}`,
    orgId: actor.orgId,
    userId: actor.userId,
    agentId: actor.agentId,
    ops: ["decrypt", "encrypt"],
    creds: credential ? [credential] : [],
    ttlSeconds: MCP_SCOPE_TOKEN_TTL_SECONDS,
  });
}

const McpToolResult = z.object({ content: z.string(), citations: z.array(z.unknown()).optional(), isError: z.boolean().optional() });
export type McpToolResult = z.infer<typeof McpToolResult>;

/**
 * An approved write, an app connector's call or a Gmail tool call (POST /v1/mcp/execute).
 * `dispatch` names the row by handle; the data plane runs `argsJson` (canonical-json.ts), whose
 * sha256 is what a device signature covers. `conversation`, `agent` and `subagent` go in only
 * when the person's signature names them.
 */
export async function executeApproved(input: {
  actor: ConnectionActor;
  credential: CredentialScope;
  dispatch: DispatchRequest;
  argsJson: string;
  proof: ConnectionProof;
  conversation?: string | undefined;
  agent?: string | undefined;
  subagent?: string | undefined;
}): Promise<McpToolResult> {
  const body = {
    credential: credentialClaim(input.credential),
    dispatch: input.dispatch,
    argsJson: input.argsJson,
    proof: input.proof,
    ...(input.conversation ? { conversation: input.conversation } : {}),
    ...(input.agent ? { agent: input.agent } : {}),
    ...(input.subagent ? { subagent: input.subagent } : {}),
  };
  const headers = { [ENCRYPTION_SCOPE_TOKEN_HEADER]: connectionScopeToken(input.actor, input.credential) };
  return (await call("/v1/mcp/execute", body, z.object({ result: McpToolResult }), headers, MCP_TIMEOUT_MS)).result;
}

/**
 * An approved call to one of our own write tools with its texts filled in (POST /v1/own-tools/open):
 * `owner` is the conversation it was made in, `deviceSignature` the approver's over `params`.
 */
export async function openOwnToolCall(
  owner: HeldOwner,
  approved: { tool: string; params: Record<string, unknown>; deviceSignature: string; conversation?: string | undefined; agent?: string | undefined; subagent?: string | undefined },
): Promise<Record<string, unknown>> {
  return (await call("/v1/own-tools/open", approved, z.object({ params: AnyObject }), { [ENCRYPTION_SCOPE_TOKEN_HEADER]: conversationToken(owner) })).params;
}

/** A token that opens what was sealed in one conversation. */
function conversationToken(owner: HeldOwner | undefined): string {
  if (!owner?.agentId || !owner.conversationId) throw new DataPlaneError(400, "no conversation to open this in");
  const { agentId, conversationId } = owner;
  if (!CONFIG.clawEncryptionUrl) throw new DataPlaneError(503, "CLAW_ENCRYPTION_URL not configured");
  return mintEncryptionScopeToken({ sessionId: `own-tool-${randomUUID()}`, orgId: owner.orgId, userId: owner.userId, agentId, conversationId, ops: ["decrypt"], ttlSeconds: MCP_SCOPE_TOKEN_TTL_SECONDS });
}

const SpacesCallResult = z.object({
  isError: z.boolean().optional(),
  httpStatus: z.number().int().optional(),
  facts: z.record(z.string(), z.string()).optional(),
});
export type SpacesCallResult = z.infer<typeof SpacesCallResult>;

/**
 * A Spaces tool call claw-auth makes (an approved write): POST /v1/mcp/execute with the `spacesUser`
 * proof. It runs as the person whose Claw user token rides in `dispatch`, with no stored credential,
 * and the data plane answers facts only, never the result's text.
 */
export async function executeSpacesCall(input: { actor: ConnectionActor; dispatch: DispatchRequest; argsJson: string }): Promise<SpacesCallResult> {
  const body = { dispatch: input.dispatch, argsJson: input.argsJson, proof: { spacesUser: true } };
  const headers = { [ENCRYPTION_SCOPE_TOKEN_HEADER]: connectionScopeToken(input.actor, undefined) };
  return (await call("/v1/mcp/execute", body, z.object({ result: SpacesCallResult }), headers, MCP_TIMEOUT_MS)).result;
}

const SpacesBotReply = z.object({
  status: z.number().int(),
  facts: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.string(), flowSchemaRejected: z.boolean().optional(), botNotInChannel: z.boolean().optional() }).optional(),
});
export type SpacesBotReply = z.infer<typeof SpacesBotReply>;
/** The plane's whole op has a 70 s deadline (manifest and one retry included). */
const SPACES_BOT_TIMEOUT_MS = 75_000;
/** And 240 s when it sends a delivered file on. */
export const SPACES_FILE_TIMEOUT_MS = 245_000;

/**
 * A post, update or upload as `agentId`'s bot (POST /v1/spaces/bot): the data plane fills the
 * request's markers, seals it by `manifest` (the `claw` manifest, which only it opens), sends it
 * on its Spaces lane and answers facts only, acting as the agent. `runId` goes only with markers,
 * and only then may the token decrypt.
 */
export async function spacesBotCall(input: {
  agentId: string;
  token: string;
  route: string;
  body: Record<string, unknown>;
  files?: unknown[] | undefined;
  runId?: string | undefined;
  manifest: string;
  markers: boolean;
  /** Shorter than the plane's own deadline when a caller can't wait for it. */
  timeoutMs?: number | undefined;
}): Promise<SpacesBotReply> {
  if (!CONFIG.clawEncryptionUrl) throw new DataPlaneError(503, "CLAW_ENCRYPTION_URL not configured");
  const agent = await prisma.agent.findUnique({ where: { id: input.agentId }, select: { orgId: true } });
  if (!agent) throw new DataPlaneError(404, "no such agent");
  const scopeToken = mintEncryptionScopeToken({
    sessionId: `spaces-bot-${randomUUID()}`,
    orgId: agent.orgId,
    userId: "agent",
    agentId: input.agentId,
    ops: input.markers ? ["encrypt", "decrypt"] : ["encrypt"],
    ttlSeconds: MCP_SCOPE_TOKEN_TTL_SECONDS,
  });
  const body = {
    bot: { token: input.token },
    route: input.route,
    body: input.body,
    manifest: input.manifest,
    ...(input.files?.length ? { files: input.files } : {}),
    ...(input.markers && input.runId ? { runId: input.runId } : {}),
  };
  return call("/v1/spaces/bot", body, SpacesBotReply, { [ENCRYPTION_SCOPE_TOKEN_HEADER]: scopeToken }, input.timeoutMs ?? SPACES_BOT_TIMEOUT_MS);
}

const ToolDescriptorShape = z.object({
  name: z.string(),
  description: z.string().catch(""),
  inputSchema: z.record(z.string(), z.unknown()).catch({}),
});
export type DataPlaneToolDescriptor = z.infer<typeof ToolDescriptorShape>;

const ConnectionHealth = z.object({ healthy: z.boolean(), message: z.string(), latencyMs: z.number() });
export type ConnectionHealth = z.infer<typeof ConnectionHealth>;

/** A stored connection as the data plane starts it: its connector (by handle) and session. */
export interface ConnectionTarget {
  connector: DispatchRequest["connector"];
  session: DispatchRequest["session"];
}

interface ConnectionInput extends ConnectionTarget {
  actor: ConnectionActor;
  credential: CredentialScope;
  owner: ConnectionOwner;
  proof: ConnectionProof;
}

/** A stored connection's tools (POST /v1/mcp/connection, action "list"). */
export async function connectionTools(input: ConnectionInput): Promise<DataPlaneToolDescriptor[]> {
  const reply = await connectionCall(input, "list", z.object({ tools: z.array(ToolDescriptorShape) }));
  return reply.tools;
}

/** A stored connection's health (POST /v1/mcp/connection, action "health"); `healthTool` unset lists instead. */
export async function connectionHealth(input: ConnectionInput & { healthTool?: { name: string; params: Record<string, unknown> } | undefined }): Promise<ConnectionHealth> {
  return connectionCall(input, "health", ConnectionHealth, input.healthTool ? { healthTool: input.healthTool } : {});
}

async function connectionCall<S extends z.ZodType>(input: ConnectionInput, action: "list" | "health", schema: S, extra: Record<string, unknown> = {}): Promise<z.output<S>> {
  const body = {
    credential: credentialClaim(input.credential),
    connector: input.connector,
    session: input.session,
    action,
    ...extra,
    proof: input.proof,
    owner: input.owner,
  };
  const headers = { [ENCRYPTION_SCOPE_TOKEN_HEADER]: connectionScopeToken(input.actor, input.credential) };
  return call("/v1/mcp/connection", body, schema, headers, MCP_TIMEOUT_MS);
}

/** One server of a run's tool listing: a stored connection by handle. */
export interface RunToolsEntry extends ConnectionTarget {
  key: string;
  credential: CredentialScope;
}

const RunToolsList = z.union([
  z.object({ key: z.string(), tools: z.array(ToolDescriptorShape) }),
  z.object({ key: z.string(), error: z.string(), busy: z.boolean().optional() }),
]);

/**
 * A run's tool listing for its stored connections (POST /v1/runs/tools). Each credential must
 * already be listed in the run's token (listRunCredential). Keyed by entry key; a server that
 * failed to list comes back as an error string, with `busy` when the MCP service had no place for it.
 */
export async function runTools(sessionId: string, entries: RunToolsEntry[]): Promise<Map<string, DataPlaneToolDescriptor[] | { error: string; busy?: true }>> {
  const out = new Map<string, DataPlaneToolDescriptor[] | { error: string; busy?: true }>();
  if (entries.length === 0) return out;
  const runId = await dataPlaneRunFor(sessionId);
  if (!runId) throw new DataPlaneError(409, "no data-plane run for this session");
  const body = {
    runId,
    entries: entries.map((e) => ({ key: e.key, credential: credentialClaim(e.credential), connector: e.connector, session: e.session })),
  };
  const { lists } = await call("/v1/runs/tools", body, z.object({ lists: z.array(RunToolsList) }), {}, MCP_TIMEOUT_MS);
  for (const list of lists) out.set(list.key, "tools" in list ? list.tools : { error: list.error, ...(list.busy ? { busy: true } : {}) });
  return out;
}

/**
 * A Gmail API request with the person's Google connection (POST /v1/connections/proxy): the data
 * plane adds the bearer token. Only the Gmail inbox worker, under the person's delegation.
 */
export async function proxyConnection(input: {
  actor: ConnectionActor;
  credential: CredentialScope;
  method: "GET" | "POST";
  url: string;
  body?: unknown;
  feature: Extract<ConnectionFeature, "gmail-inbox">;
}): Promise<{ status: number; body: unknown }> {
  const body = {
    credential: credentialClaim(input.credential),
    method: input.method,
    url: input.url,
    ...(input.body !== undefined ? { body: input.body } : {}),
    proof: { delegation: { feature: input.feature } },
  };
  const headers = { [ENCRYPTION_SCOPE_TOKEN_HEADER]: connectionScopeToken(input.actor, input.credential) };
  return call("/v1/connections/proxy", body, z.object({ status: z.number(), body: z.unknown() }), headers);
}

// ── Connecting (the data plane's plane/connect.rs) ─────────────────────────────────────────────
// claw-auth relays what the browser encrypted, or an OAuth code, and stores the ciphertext. What
// it lists or calls with credentials it issued, and the sessions it closes, go through here too.

const Ciphertext = z.object({ ciphertext: z.string().min(1) });

/** A connector's typed fields opened, tried (`check`) and sealed; a refusal (422) seals nothing. */
export async function obtainConnectorCredential(
  actor: ConnectionActor,
  credential: CredentialScope,
  input: { serverType: string; httpTemplate: DispatchRequest["connector"]["httpTemplate"]; box: TypedKeyBox; required: string[]; check: { name: string; params: Record<string, unknown> } | undefined },
): Promise<string> {
  return (await call("/v1/mcp/credentials/obtain", { credential: credentialClaim(credential), ...input }, Ciphertext, scoped(actor, [credential], ["encrypt"]), CONNECT_TIMEOUT_MS)).ciphertext;
}

/** Longer than the data plane's own limits for a check (45 s for the tool, 45 s for a listing after it). */
const CONNECT_TIMEOUT_MS = 120_000;

/** Start a connector's OAuth sign-in, signed by the person's browser: the consent URL, and the flow that finishes it. */
export async function startConnectorGrant(actor: ConnectionActor, credential: CredentialScope, input: { serverType: string; redirectUri: string; state: string; deviceSignature: string }): Promise<{ flow: string; url: string }> {
  return call("/v1/mcp/grant/start", { credential: credentialClaim(credential), ...input }, z.object({ flow: z.string().min(1), url: z.string().min(1) }), scoped(actor, [credential], ["encrypt"]), CONNECT_TIMEOUT_MS);
}

/** Exchange the code the provider sent back: the sealed tokens. */
export async function finishConnectorGrant(actor: ConnectionActor, credential: CredentialScope, input: { serverType: string; flow: string; code: string }): Promise<string> {
  return (await call("/v1/mcp/grant/finish", { credential: credentialClaim(credential), ...input }, Ciphertext, scoped(actor, [credential], ["encrypt"]), CONNECT_TIMEOUT_MS)).ciphertext;
}

/** A list or call with credentials claw-auth issued itself (`inline`); never a stored connection's. */
export async function dispatchIssued<S extends z.ZodType>(actor: ConnectionActor, dispatch: DispatchRequest, result: S): Promise<z.output<S>> {
  const headers = { [ENCRYPTION_SCOPE_TOKEN_HEADER]: connectionScopeToken(actor, undefined) };
  const reply = await call("/v1/mcp/issued", { dispatch }, z.object({ result: z.unknown() }), headers, MCP_TIMEOUT_MS);
  const parsed = result.safeParse(reply.result);
  if (!parsed.success) throw new DataPlaneError(502, "data plane: bad /v1/mcp/issued reply");
  return parsed.data;
}

/** Close live MCP sessions, by key, or a server type's (`"*"`: all). → how many. */
export async function closeMcpSessions(which: { scopedKeys: string[] } | { serverType: string }): Promise<number> {
  return (await call("/v1/mcp/sessions/close", which, z.object({ closed: z.number().catch(0) }))).closed;
}

// ── Stored model credentials (the data plane's plane/credentials.rs) ────────────────────────
// claw-auth never opens a model key: it relays what the browser encrypted and signed, names
// stored keys by scope, and keeps the ciphertext and non-secret facts the data plane returns.

/** Non-secret facts the data plane read from a key (its kind's table): an account id, an expiry. */
export const CredentialFacts = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
export type CredentialFacts = z.infer<typeof CredentialFacts>;
const Sealed = z.object({ ciphertext: z.string(), facts: CredentialFacts.catch({}), baseUrl: z.string().optional() });
export type SealedCredential = z.infer<typeof Sealed>;

/** A scope token for these model credentials, owned by the acting person. */
function credentialScopeToken(actor: ConnectionActor, creds: CredentialScope[], ops: Array<"encrypt" | "decrypt">): string {
  if (!CONFIG.clawEncryptionUrl) throw new DataPlaneError(503, "CLAW_ENCRYPTION_URL not configured");
  return mintEncryptionScopeToken({ sessionId: `cred-${randomUUID()}`, orgId: actor.orgId, userId: actor.userId, ops, creds, ttlSeconds: MCP_SCOPE_TOKEN_TTL_SECONDS });
}

const scoped = (actor: ConnectionActor, creds: CredentialScope[], ops: Array<"encrypt" | "decrypt">) => ({ [ENCRYPTION_SCOPE_TOKEN_HEADER]: credentialScopeToken(actor, creds, ops) });

/** One request with a stored key, for a purpose its kind's table lists (a key check, a model list). */
export async function callCredential(actor: ConnectionActor, credential: CredentialScope, kind: string, purpose: string): Promise<{ ok: boolean; status: number; body?: unknown }> {
  const Reply = z.object({ ok: z.boolean(), status: z.number(), body: z.unknown().optional() });
  return call("/v1/credentials/call", { credential: credentialClaim(credential), kind, purpose }, Reply, scoped(actor, [credential], ["decrypt"]));
}

/** The non-secret facts its kind's table lists. */
export async function credentialFacts(actor: ConnectionActor, credential: CredentialScope, kind: string): Promise<CredentialFacts> {
  return (await call("/v1/credentials/facts", { credential: credentialClaim(credential), kind }, z.object({ facts: CredentialFacts.catch({}) }), scoped(actor, [credential], ["decrypt"]))).facts;
}

/** The key browsers encrypt typed keys to. */
export async function credentialIntakeKey(): Promise<{ keyId: string; publicKey: string }> {
  return call("/v1/credentials/intake-key", {}, z.object({ keyId: z.string(), publicKey: z.string() }));
}

/** What the browser sends to save a typed key: the box it encrypted to the intake key, and its signature. */
export const TypedKeyBox = z.object({ keyId: z.string().min(1).max(64), epk: z.string().min(1).max(256), sealed: z.string().min(1).max(64 * 1024), deviceSignature: z.string().min(1).max(4096) }).strict();
export type TypedKeyBox = z.infer<typeof TypedKeyBox>;

/**
 * A typed key saved: opened and sealed by the data plane; claw-auth gets ciphertext and facts.
 * `baseUrl` is the endpoint the person saved (null: the provider's own); the data plane refuses a
 * box that names another (base-url-mismatch), and sends a custom one nothing until an org admin
 * approved its origin there with their passkey.
 */
export async function obtainCredential(actor: ConnectionActor, credential: CredentialScope, kind: string, box: TypedKeyBox, baseUrl: string | null): Promise<SealedCredential> {
  return call("/v1/credentials/obtain", { credential: credentialClaim(credential), kind, ...box, ...(baseUrl ? { baseUrl } : {}) }, Sealed, scoped(actor, [credential], ["encrypt"]));
}

/** Connecting an account (OAuth) in the data plane: the authorize URL or the device code to show. */
export async function startCredentialGrant(actor: ConnectionActor, credential: CredentialScope, kind: string): Promise<Record<string, unknown>> {
  return call("/v1/credentials/grant/start", { credential: credentialClaim(credential), kind }, AnyObject, scoped(actor, [credential], ["encrypt"]));
}

/** The pasted code (or a device-flow poll), with the person's signature: sealed tokens, or pending. */
export async function finishCredentialGrant(
  actor: ConnectionActor,
  credential: CredentialScope,
  kind: string,
  input: { flow: string; code?: string | undefined; deviceSignature: string },
): Promise<SealedCredential | { pending: true; slowDown: boolean }> {
  const Reply = z.union([z.object({ pending: z.literal(true), slowDown: z.boolean().catch(false) }), Sealed]);
  return call("/v1/credentials/grant/finish", { credential: credentialClaim(credential), kind, flow: input.flow, ...(input.code ? { code: input.code } : {}), deviceSignature: input.deviceSignature }, Reply, scoped(actor, [credential], ["encrypt"]));
}

/** A key copied to a shared row the acting person owns, on their passkey's approval (purpose "share"). */
export async function copyCredential(actor: ConnectionActor, from: CredentialScope, to: CredentialScope, approval: PasskeyProof): Promise<SealedCredential> {
  return call("/v1/credentials/copy", { from: credentialClaim(from), to: credentialClaim(to), approval }, Sealed, scoped(actor, [from, to], ["encrypt", "decrypt"]));
}

// ── Stored agent texts (the data plane's plane/texts.rs) ─────────────────────────────────────
// Prompts, notes, skill bodies and files, instructions, memory files, loop texts, request notes and schedule texts are sealed
// at the data plane; claw-auth's columns hold a marker (xyne-claw-shared/text-refs, db.ts
// SEALED_COLUMNS). The data plane decides who may read or write a text from claw-auth's rows
// itself. claw-auth relays a browser's box and device signature unread; server code that holds
// plaintext puts it with a reason. A token's `sub` is claw-auth's word for the acting person
// wherever no device signature binds that person (a plain put, a server copy).

export const TEXT_KINDS = [
  "agent-prompt", "prompt-note", "subagent-prompt", "subagent-samples", "subagent-eval", "skill-body", "skill-file",
  "user-instructions", "project-instructions", "memory-file", "loop-instruction", "loop-judge", "draft", "request-note",
  "schedule-task", "schedule-context", "schedule-label", "rating-comment",
  "agent-setting", "design-system", "design-tokens", "connector-note", "delegation-reason",
] as const;
export type TextKind = (typeof TEXT_KINDS)[number];

/** The claw-auth row each kind of text fills. Person ids are canonical claw ids. */
export interface TextRows {
  "agent-prompt": { orgId: string; agentId: string };
  "prompt-note": { orgId: string; agentId: string; version: number };
  "subagent-prompt": { orgId: string; subagentId: string };
  "subagent-samples": { orgId: string; subagentId: string };
  "subagent-eval": { orgId: string; subagentId: string };
  "skill-body": { orgId: string; skillId: string };
  "skill-file": { orgId: string; skillId: string; relativePath: string };
  /** `agentId`: the slug's agent in the org, when it has one (`daily-brief` has none). */
  "user-instructions": { orgId: string; userId: string; agentSlug: string; agentId?: string | null };
  "project-instructions": { orgId: string; projectId: string; ownerUserId: string };
  /** `userId` null: a file the agent's users share, owned by the agent (`agentId` then required). */
  "memory-file": { orgId: string; agentSlug: string; userId: string | null; name: string; agentId?: string | null };
  "loop-instruction": { orgId: string; commandId: string };
  "loop-judge": { orgId: string; commandId: string };
  draft: { orgId: string; requestId: string; requesterId: string };
  /** A reviewer's note on a request: no one person's, so the org's. */
  "request-note": { orgId: string; requestId: string };
  /** A job's person owns it: a job of the agent's own run (`agent`) has no text. */
  "schedule-task": { orgId: string; jobId: string; userId: string };
  "schedule-context": { orgId: string; jobId: string; userId: string };
  "schedule-label": { orgId: string; jobId: string; userId: string };
  /** What `userId` said of their run (its row's id): theirs and the agent's editors' to read. */
  "rating-comment": { orgId: string; agentId: string; userId: string; runId: string };
  /** A text in the agent's config, by its key (xyne-claw-shared/agent-config-texts). */
  "agent-setting": { orgId: string; agentId: string; key: string };
  "design-system": { orgId: string; designSystemId: string };
  "design-tokens": { orgId: string; designSystemId: string };
  /** An org admin's note to a custom connector's owner. */
  "connector-note": { orgId: string; serverId: string };
  /** Why one agent asks to call another: the two agents' owners, org admins and its writer read it. */
  "delegation-reason": { orgId: string; callerAgentId: string; calleeAgentId: string };
}

export type TextTarget = { kind: TextKind; slot: string; owner: { org: string; user: string; agent?: string } };

/** The vault's owners that aren't a person; TEXT_AGENT is also a server write's actor with no person. */
export const TEXT_AGENT = "agent";
const TEXT_SUBAGENT = "subagent";
const TEXT_ORG = "org";
const isPersonOwner = (user: string) => user !== TEXT_AGENT && user !== TEXT_SUBAGENT && user !== TEXT_ORG;

/** A slot part as the data plane takes it (scope.rs valid_id). */
const SLOT_PART = /^[A-Za-z0-9._:@-]{1,128}$/;
const posInt = (n: number, min: number) => {
  if (!Number.isInteger(n) || n < min || n > 999_999_999) throw new Error("text slot: not a version or step number");
  return String(n);
};

const SLOTS: { [K in TextKind]: (r: TextRows[K]) => [parts: string[], user: string, agent?: string | null | undefined] } = {
  "agent-prompt": (r) => [["agents", r.agentId, "prompt"], TEXT_AGENT, r.agentId],
  "prompt-note": (r) => [["agents", r.agentId, "note", posInt(r.version, 1)], TEXT_AGENT, r.agentId],
  "subagent-prompt": (r) => [["subagent_definitions", r.subagentId, "prompt"], TEXT_SUBAGENT, r.subagentId],
  "subagent-samples": (r) => [["subagent_definitions", r.subagentId, "samples"], TEXT_SUBAGENT, r.subagentId],
  "subagent-eval": (r) => [["subagent_definitions", r.subagentId, "eval"], TEXT_SUBAGENT, r.subagentId],
  "skill-body": (r) => [["skills", r.skillId, "body"], TEXT_ORG],
  "skill-file": (r) => [["skills", r.skillId, "files", createHash("sha256").update(r.relativePath).digest("hex").slice(0, 32)], TEXT_ORG],
  "user-instructions": (r) => [["user_agent_instructions", r.userId, r.agentSlug], r.userId, r.agentId],
  "project-instructions": (r) => [["chat_projects", r.projectId], r.ownerUserId],
  "memory-file": (r) => {
    if (r.userId) return [["agent_memory_files", r.agentSlug, r.userId, r.name], r.userId];
    if (!r.agentId) throw new Error("text slot: a shared memory file needs its agent's id");
    return [["agent_memory_files", r.agentSlug, "-", r.name], TEXT_AGENT, r.agentId];
  },
  "loop-instruction": (r) => [["loop_command_definitions", r.commandId, "instruction"], TEXT_ORG],
  "loop-judge": (r) => [["loop_command_definitions", r.commandId, "judge"], TEXT_ORG],
  draft: (r) => [["agent_requests", r.requestId], r.requesterId],
  "request-note": (r) => [["agent_requests", r.requestId, "note"], TEXT_ORG],
  "schedule-task": (r) => [["scheduled_jobs", r.jobId, "task"], r.userId],
  "schedule-context": (r) => [["scheduled_jobs", r.jobId, "context"], r.userId],
  "schedule-label": (r) => [["scheduled_jobs", r.jobId, "label"], r.userId],
  "rating-comment": (r) => [["agents", r.agentId, "rating", r.userId, r.runId], TEXT_AGENT, r.agentId],
  "agent-setting": (r) => [["agents", r.agentId, "setting", r.key], TEXT_AGENT, r.agentId],
  "design-system": (r) => [["design_systems", r.designSystemId, "design"], TEXT_ORG],
  "design-tokens": (r) => [["design_systems", r.designSystemId, "tokens"], TEXT_ORG],
  "connector-note": (r) => [["custom_connectors", r.serverId, "note"], TEXT_ORG],
  "delegation-reason": (r) => [["agent_delegation_grants", r.callerAgentId, r.calleeAgentId, "reason"], TEXT_ORG],
};

/**
 * The data plane's target for `kind`'s text of `row`: its slot (which claw-auth row it fills; it
 * never changes for a text) and owner. The only place slots are built. Throws on an id that
 * isn't a plain slot part, so no row's text can be addressed as another's.
 */
export function textTarget<K extends TextKind>(kind: K, row: TextRows[K]): TextTarget {
  const build: (r: TextRows[K]) => [string[], string, (string | null | undefined)?] = SLOTS[kind];
  const [parts, user, agent] = build(row);
  const ids = [...parts, row.orgId, user, ...(agent ? [agent] : [])];
  if (!ids.every((p) => SLOT_PART.test(p) && p !== "." && p !== "..")) throw new Error(`text slot for ${kind}: not a plain id`);
  return { kind, slot: parts.join("/"), owner: { org: row.orgId, user, ...(agent ? { agent } : {}) } };
}

/** Who acts on a text: a person (canonical claw id), or TEXT_AGENT for a server write with none. */
export interface TextActor {
  orgId: string;
  userId: string;
}

function textToken(actor: TextActor, ops: Array<"encrypt" | "decrypt">): string {
  if (!CONFIG.clawEncryptionUrl) throw new DataPlaneError(503, "CLAW_ENCRYPTION_URL not configured");
  return mintEncryptionScopeToken({ sessionId: `text-${randomUUID()}`, orgId: actor.orgId, userId: actor.userId, ops, ttlSeconds: MCP_SCOPE_TOKEN_TTL_SECONDS });
}

function textScope(actor: TextActor, ops: Array<"encrypt" | "decrypt">): Record<string, string> {
  return { [ENCRYPTION_SCOPE_TOKEN_HEADER]: textToken(actor, ops) };
}

/** Why server code holds a text in plaintext (the data plane's SERVER_REASONS). */
export type TextReason =
  | "agent-create-api" | "agent-builder" | "agent-tool-approved" | "skill-import" | "skill-create-approved" | "seed"
  | "provision" | "sdlc-sync" | "memory-seed" | "fork" | "clone" | "mobile" | "agent-schedule" | "rating";

/** A text a browser sealed to the data plane's intake key (AAD: xyne-claw-shared/browser device.ts textAad). */
export const TextBox = z.object({ keyId: z.string().min(1).max(64), epk: z.string().min(1).max(256), sealed: z.string().min(1).max(3 * 1024 * 1024) }).strict();
export type TextBox = z.infer<typeof TextBox>;
export type TextEdit = { oldText: string; newText: string };

/**
 * An agent tool's call as the approving person's device signed it: the parameters, and the
 * conversation, agent and subagent the signature names. The data plane checks it before the
 * tool's prompt replaces one a person signed.
 */
export interface ToolApproval {
  params: Record<string, unknown>;
  deviceSignature: string;
  conversation?: string | undefined;
  agent?: string | undefined;
  subagent?: string | undefined;
  /** The conversation the call was made in, when `params` hold sealed texts. */
  madeIn?: HeldOwner | undefined;
}

/** A drafted agent's sealed prompt, as the call that drafted it holds it. */
export interface DraftCall {
  tool: "create-agent" | "propose-agent";
  systemPrompt: string;
  /** The conversation it was drafted in. */
  owner: HeldOwner | undefined;
}

/** What a put carries: a browser's box, server plaintext with its reason, anchored edits the approver signed, or a draft's prompt as the model wrote it. */
export type TextSource = { call: DraftCall } | { box: TextBox; deviceSignature: string } | { plain: string; reason: TextReason; approval?: ToolApproval | undefined } | { edits: TextEdit[]; deviceSignature: string };

export interface PutTextInput {
  target: TextTarget;
  /** The text's id; absent for its slot's first text. */
  id?: string | undefined;
  source: TextSource;
  /** The version the change was made on: refused (409 text-changed) unless it is still active. */
  base?: number | undefined;
  /** Default true. */
  activate?: boolean | undefined;
  status?: "saved" | "proposed" | undefined;
  /** No new version when equal to the active one; only on a head a server wrote. */
  ifChanged?: boolean | undefined;
}

const PutTextResult = z.object({
  id: z.string(),
  version: z.number().int(),
  active: z.boolean(),
  marker: z.string(),
  versionMarker: z.string(),
  facts: RefFacts,
  changed: z.boolean(),
  diff: z.object({ added: z.number(), removed: z.number() }).optional(),
});
export type PutTextResult = z.infer<typeof PutTextResult>;

/** `source` as the data plane takes it: what was written in a conversation comes with that conversation's token. */
function textSourceBody(source: TextSource): Record<string, unknown> {
  if ("call" in source) {
    const { owner, ...call } = source.call;
    return { call: { ...call, conversationToken: conversationToken(owner) } };
  }
  if (!("approval" in source) || !source.approval) return source;
  const { madeIn, ...approval } = source.approval;
  return { ...source, approval: { ...approval, ...(madeIn ? { conversationToken: conversationToken(madeIn) } : {}) } };
}

/** A new version of a text, or a slot's first (POST /v1/texts/put). */
export async function putText(actor: TextActor, input: PutTextInput): Promise<PutTextResult> {
  const { target, id, source, base, activate, status, ifChanged } = input;
  const body = { target, id, ...textSourceBody(source), base, activate, status, ifChanged: ifChanged || undefined };
  return call("/v1/texts/put", body, PutTextResult, textScope(actor, "edits" in source || ifChanged ? ["encrypt", "decrypt"] : ["encrypt"]));
}

/** Texts (`t_…` or `t_…@n`) sealed to a browser key, for the person whose device signed: `{ keyId, epk, items, active, refused }`. */
export async function openTextsForBrowser(actor: TextActor, texts: string[], key: TransitKey, deviceSignature: string): Promise<Record<string, unknown>> {
  return call("/v1/texts/open-for", { texts, key, deviceSignature }, AnyObject, textScope(actor, ["decrypt"]));
}

const TextVersion = z.object({
  version: z.number().int(),
  status: z.string(),
  active: z.boolean(),
  chars: z.number(),
  base: z.number().int().nullish(),
  createdBy: z.string(),
  createdAt: z.number(),
});
export type TextVersion = z.infer<typeof TextVersion>;

/** Within the 8 s the runtime gives a memory file save. */
const TEXT_OF_TIMEOUT_MS = 5_000;

/** Whether text `id` is the one of `target`'s slot; false too for a text the actor may not read. */
export async function isTextOf(actor: TextActor, id: string, target: TextTarget): Promise<boolean> {
  try {
    const of = await call("/v1/texts/versions", { id }, z.object({ kind: z.string(), slot: z.string() }), textScope(actor, ["decrypt"]), TEXT_OF_TIMEOUT_MS);
    return of.kind === target.kind && of.slot === target.slot;
  } catch (err) {
    if (err instanceof DataPlaneError && (err.status === 403 || err.status === 404)) return false;
    throw err;
  }
}

/** A text's versions, metadata only. */
export async function textVersions(actor: TextActor, id: string): Promise<TextVersion[]> {
  return (await call("/v1/texts/versions", { id }, z.object({ versions: z.array(TextVersion) }), textScope(actor, ["decrypt"]))).versions;
}

/** Make a saved (or proposed, made on `base`) version the active one, on the person's device signature. */
export async function activateText(actor: TextActor, input: { id: string; version: number; base?: number | undefined; deviceSignature: string }): Promise<{ id: string; version: number }> {
  return call("/v1/texts/activate", input, z.object({ id: z.string(), version: z.number().int() }), textScope(actor, ["encrypt"]));
}

/** Mark a proposed version rejected, on the person's device signature. */
export async function rejectText(actor: TextActor, input: { id: string; version: number; deviceSignature: string }): Promise<void> {
  await call("/v1/texts/reject", input, z.object({ ok: z.boolean() }), textScope(actor, ["encrypt"]));
}

/** A text (`t_…` or `t_…@n`) copied, opened and sealed again at the data plane, as the first text of `to`'s slot. */
export async function copyText(
  actor: TextActor,
  input: { from: string; to: TextTarget } & ({ deviceSignature: string } | { reason: "clone" | "fork" | "provision" | "adopt-draft"; fromToken?: string }),
): Promise<PutTextResult> {
  return call("/v1/texts/copy", input, PutTextResult, textScope(actor, ["encrypt", "decrypt"]));
}

/**
 * The data plane kept a text that isn't the server's to replace: a person signed its active
 * version, or another kind of write made it (`if-changed-not-allowed`).
 */
export function isPersonsText(err: unknown): boolean {
  return err instanceof DataPlaneError && (err.reason === "text-needs-signature" || err.reason === "if-changed-not-allowed");
}

/** Texts as their editor's browser saw them, and its signature over deleting exactly these (op text-delete). */
export const SignedDelete = z.object({
  texts: z.array(z.object({ id: z.string().refine(isTextId), kind: z.string().max(64), slot: z.string().max(512), version: z.number().int().min(1).optional() }).strict()).min(1).max(1000),
  deviceSignature: DeviceSignature,
}).strict();
export type SignedDelete = z.infer<typeof SignedDelete>;

/**
 * Every version of these texts, of those the actor may write (their rows are going). One a person
 * signed goes only as `signed` names it: that kind and slot, and still at that version.
 */
export async function deleteTexts(actor: TextActor, ids: string[], signed?: SignedDelete): Promise<number> {
  if (!ids.length) return 0;
  const remove = async (body: SignedDelete | { ids: string[] }) => (await call("/v1/texts/delete", body, z.object({ deleted: z.number() }), textScope(actor, ["encrypt"]))).deleted;
  // Never more than the row dropped: a signature that names another text isn't used.
  const use = signed?.texts.every((t) => ids.includes(t.id)) ? signed : undefined;
  const others = ids.filter((id) => !use?.texts.some((t) => t.id === id));
  const deleted = (use ? await remove(use) : 0) + (others.length ? await remove({ ids: others }) : 0);
  if (deleted < new Set(ids).size) log.warn(`[texts] ${deleted} of ${ids.length} deleted; the others are gone already or not ${actor.userId}'s to delete`);
  return deleted;
}

/** The texts cleared or deleted columns named go with them (a slot keeps one text: a save after a clear would continue it). */
export async function deleteNamedTexts(actor: TextActor, columns: unknown[], signed?: SignedDelete): Promise<void> {
  await deleteTexts(actor, columns.flatMap((c) => parseTextMarker(c)?.id ?? []), signed);
}

export type TextImportItem = { target: TextTarget; versions: Array<{ version: number; text: string; createdAt?: string | undefined }>; active: number };
const ImportedText = z.object({ slot: z.string(), id: z.string(), marker: z.string(), versions: z.array(z.number().int()), existed: z.boolean() });
export type ImportedText = z.infer<typeof ImportedText>;
/** The data plane's MAX_IMPORT_ITEMS. */
const IMPORT_BATCH = 50;

/** Legacy texts with their version numbers, each as its slot's first text (a slot with a text answers with it, `existed`). */
export async function importTexts(actor: TextActor, items: TextImportItem[]): Promise<ImportedText[]> {
  const out: ImportedText[] = [];
  for (let i = 0; i < items.length; i += IMPORT_BATCH) {
    const reply = await call("/v1/texts/import", { items: items.slice(i, i + IMPORT_BATCH) }, z.object({ items: z.array(ImportedText) }), textScope(actor, ["encrypt"]), START_TIMEOUT_MS);
    out.push(...reply.items);
  }
  if (out.length !== items.length) throw new DataPlaneError(502, "data plane: bad /v1/texts/import reply");
  return out;
}

// ── Legacy rows: imported on first write ─────────────────────────────────────────────────────

/** The text a column names: its id, and its active version when known. */
export type TextRef = { id: string; version?: number };

type LegacyItem = { target: TextTarget; versions: Array<{ version: number; text: string; createdAt?: Date }>; active: number };
/**
 * A row's legacy texts and how to store their markers in place, in one transaction: `store`
 * throws RowChanged when the row no longer holds what was read. `want`: the index of the text
 * asked for (undefined: it has none).
 */
type Legacy = { items: LegacyItem[]; want: number | undefined; store: (tx: AppTransactionClient, ids: string[]) => Promise<void> };
type Loaded = { ref: TextRef | undefined } | Legacy;

class RowChanged extends Error {}
const cas = (n: { count: number }) => {
  if (n.count !== 1) throw new RowChanged();
};

/** A column's value: what its marker names, nothing, or legacy plaintext (a Json column's: its JSON). */
function legacyOf(value: unknown, json = false): { ref: TextRef | undefined } | { text: string } {
  if (value === null || value === undefined || value === "") return { ref: undefined };
  const ref = parseTextMarker(value);
  if (ref) return { ref };
  return { text: json ? JSON.stringify(value) : String(value) };
}

type ColumnKind =
  | "subagent-prompt" | "subagent-samples" | "subagent-eval" | "skill-body" | "skill-file" | "user-instructions" | "project-instructions" | "memory-file"
  | "request-note" | "schedule-task" | "schedule-context" | "schedule-label" | "rating-comment"
  | "design-system" | "design-tokens" | "connector-note" | "delegation-reason";
type Column<K extends ColumnKind> = { model: string; column: string; json?: true; where: (r: TextRows[K]) => Record<string, unknown> };
const subagentRow = (r: { orgId: string; subagentId: string }) => ({ id: r.subagentId, orgId: r.orgId });
const jobRow = (r: { orgId: string; jobId: string }) => ({ id: r.jobId, orgId: r.orgId });
const designRow = (r: { orgId: string; designSystemId: string }) => ({ id: r.designSystemId, orgId: r.orgId });
export const COLUMNS: { [K in ColumnKind]: Column<K> } = {
  "subagent-prompt": { model: "subagentDefinition", column: "systemPrompt", where: subagentRow },
  "subagent-samples": { model: "subagentDefinition", column: "samples", json: true, where: subagentRow },
  "subagent-eval": { model: "subagentDefinition", column: "evalReport", json: true, where: subagentRow },
  "skill-body": { model: "skill", column: "content", where: (r) => ({ id: r.skillId, orgId: r.orgId }) },
  "skill-file": { model: "skillFile", column: "content", where: (r) => ({ skillId: r.skillId, relativePath: r.relativePath, skill: { orgId: r.orgId } }) },
  "user-instructions": { model: "userAgentInstruction", column: "instructions", where: (r) => ({ userId: r.userId, orgId: r.orgId, agentSlug: r.agentSlug }) },
  "project-instructions": { model: "chatProject", column: "instructions", where: (r) => ({ id: r.projectId, orgId: r.orgId }) },
  "memory-file": { model: "agentMemoryFile", column: "content", where: (r) => ({ orgId: r.orgId, agentSlug: r.agentSlug, userId: r.userId, name: r.name }) },
  "request-note": { model: "agentRequest", column: "reviewNote", where: (r) => ({ id: r.requestId, orgId: r.orgId }) },
  "schedule-task": { model: "scheduledJob", column: "task", where: jobRow },
  "schedule-context": { model: "scheduledJob", column: "context", where: jobRow },
  "schedule-label": { model: "scheduledJob", column: "label", where: jobRow },
  "rating-comment": { model: "agentRun", column: "ratingComment", where: (r) => ({ id: r.runId, orgId: r.orgId }) },
  "design-system": { model: "designSystem", column: "designMd", where: designRow },
  "design-tokens": { model: "designSystem", column: "tokensCss", where: designRow },
  "connector-note": { model: "customConnector", column: "reviewNote", where: (r) => ({ mcpServerId: r.serverId, orgId: r.orgId }) },
  "delegation-reason": { model: "agentDelegationGrant", column: "requestReason", where: (r) => r },
};
type Delegate = { findFirst(a: object): Promise<Record<string, unknown> | null>; updateMany(a: object): Promise<{ count: number }> };
const delegate = (db: unknown, model: string) => (db as Record<string, Delegate>)[model]!;

export async function loadColumn<K extends ColumnKind>(kind: K, row: TextRows[K]): Promise<Loaded> {
  const c: Column<K> = COLUMNS[kind];
  const found = await delegate(prisma, c.model).findFirst({ where: c.where(row), select: { [c.column]: true } });
  const value = found?.[c.column];
  const legacy = legacyOf(value, c.json);
  if ("ref" in legacy) return legacy;
  return {
    items: [{ target: textTarget(kind, row), versions: [{ version: 1, text: legacy.text }], active: 1 }],
    want: 0,
    store: async (tx, [id]) =>
      cas(await delegate(tx, c.model).updateMany({ where: { ...c.where(row), [c.column]: c.json ? { equals: value } : value }, data: { [c.column]: textMarker(id!) } })),
  };
}

/** An agent's prompt with its versions (numbers kept) and their notes, one text per note. */
async function loadAgentPrompt(row: TextRows["agent-prompt"], noteVersion: number | undefined): Promise<Loaded> {
  const agent = await prisma.agent.findFirst({
    where: { id: row.agentId, orgId: row.orgId },
    select: { systemPrompt: true, activePromptVersion: true, promptVersions: { select: { id: true, version: true, systemPrompt: true, note: true, createdAt: true }, orderBy: { version: "asc" } } },
  });
  if (!agent) return { ref: undefined };
  const prompt = legacyOf(agent.systemPrompt);
  const versions = agent.promptVersions.filter((v) => v.systemPrompt && !isTextMarker(v.systemPrompt));
  // A marker, or an empty prompt with no plain version left: nothing to import.
  if ("ref" in prompt && (prompt.ref || !versions.length)) return noteVersion === undefined ? prompt : { ref: parseTextMarker(agent.promptVersions.find((v) => v.version === noteVersion)?.note) };
  // Undefined: the prompt is empty but its history is still plain; the history alone is imported.
  const text = "ref" in prompt ? undefined : prompt.text;
  const head = versions.find((v) => v.version === agent.activePromptVersion && v.systemPrompt === text);
  // A prompt no version row holds becomes the next version.
  const active = text === undefined ? versions[versions.length - 1]!.version : (head?.version ?? Math.max(0, ...agent.promptVersions.map((v) => v.version)) + 1);
  const noted = versions.filter((v) => v.note && !isTextMarker(v.note));
  const items: LegacyItem[] = [
    { target: textTarget("agent-prompt", row), versions: [...versions.map((v) => ({ version: v.version, text: v.systemPrompt, createdAt: v.createdAt })), ...(head || text === undefined ? [] : [{ version: active, text }])], active },
    ...noted.map((v) => ({ target: textTarget("prompt-note", { ...row, version: v.version }), versions: [{ version: 1, text: v.note!, createdAt: v.createdAt }], active: 1 })),
  ];
  const noteAt = noted.findIndex((v) => v.version === noteVersion);
  return {
    items,
    want: noteVersion === undefined ? (text === undefined ? undefined : 0) : noteAt < 0 ? undefined : noteAt + 1,
    store: async (tx, [promptId, ...noteIds]) => {
      const data = text === undefined ? {} : { systemPrompt: textMarker(promptId!), activePromptVersion: active, ...(head ? { activePromptVersionId: head.id } : {}) };
      cas(await tx.agent.updateMany({ where: { id: row.agentId, systemPrompt: text ?? "" }, data }));
      if (!head && text !== undefined) {
        const created = await tx.agentPromptVersion.create({ data: { agentId: row.agentId, version: active, systemPrompt: textMarker(promptId!, active) } });
        await tx.agent.update({ where: { id: row.agentId }, data: { activePromptVersionId: created.id } });
      }
      for (const v of versions) {
        const n = noted.indexOf(v);
        const note = n >= 0 ? { note: textMarker(noteIds[n]!) } : {};
        cas(await tx.agentPromptVersion.updateMany({ where: { id: v.id, systemPrompt: v.systemPrompt }, data: { systemPrompt: textMarker(promptId!, v.version), ...note } }));
      }
    },
  };
}

type LoopKind = "loop-instruction" | "loop-judge";
const loopObject = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});
const plainText = (v: unknown): string | undefined => (typeof v === "string" && v && !isTextMarker(v) ? v : undefined);
const LOOP_FIELDS = { "loop-instruction": "instruction", "loop-judge": "judgeQuestion" } as const;

/**
 * A loop command's texts (instruction, judge question) with their history: a field's versions
 * are the command versions whose snapshot holds it. Imported together, as the snapshots hold
 * both. Steps' args stay plain: the server parses them as flags (loop-sequence.ts).
 */
async function loadLoop(kind: LoopKind, row: { orgId: string; commandId: string }): Promise<Loaded> {
  const def = await prisma.loopCommandDefinition.findFirst({ where: { id: row.commandId, orgId: row.orgId }, select: { instruction: true, judgeQuestion: true, version: true } });
  if (!def) return { ref: undefined };
  const ref = { ref: parseTextMarker(def[LOOP_FIELDS[kind]]) };
  const plainNow = plainText(def.instruction) || plainText(def.judgeQuestion);
  // Markers: imported already.
  if (!plainNow && (isTextMarker(def.instruction) || isTextMarker(def.judgeQuestion))) return ref;
  const snaps = await prisma.loopCommandVersion.findMany({ where: { commandId: row.commandId }, orderBy: { version: "asc" }, select: { id: true, version: true, snapshot: true, createdAt: true } });
  // Empty texts whose history is still plain: the history alone is imported.
  if (!plainNow && !snaps.some((s) => Object.values(LOOP_FIELDS).some((key) => plainText(loopObject(s.snapshot)[key])))) return ref;
  const items: Array<LegacyItem & { field: LoopKind }> = [];
  for (const field of ["loop-instruction", "loop-judge"] as const) {
    const key = LOOP_FIELDS[field];
    const head = plainText(def[key]);
    const versions = snaps.flatMap((s) => {
      const text = (s.version === def.version ? head : undefined) ?? plainText(loopObject(s.snapshot)[key]);
      return text ? [{ version: s.version, text, createdAt: s.createdAt }] : [];
    });
    if (head && !versions.some((v) => v.version === def.version)) versions.push({ version: def.version, text: head, createdAt: new Date() });
    if (!versions.length) continue;
    items.push({ field, target: textTarget(field, row), versions, active: head ? def.version : versions[versions.length - 1]!.version });
  }
  const want = items.findIndex((i) => i.field === kind);
  return {
    items,
    want: want < 0 ? undefined : want,
    store: async (tx, ids) => {
      const idOf = new Map(items.map((it, i) => [LOOP_FIELDS[it.field], ids[i]!]));
      // `version` undefined: the definition's own, the active marker.
      const rewrite = (o: unknown, version?: number) => {
        const out = { ...loopObject(o) };
        for (const [key, id] of idOf) if (plainText(out[key])) out[key] = textMarker(id, version);
        return out;
      };
      const d = rewrite(def);
      const data = { instruction: d["instruction"] as string, judgeQuestion: d["judgeQuestion"] as string | null };
      cas(await tx.loopCommandDefinition.updateMany({ where: { id: row.commandId, version: def.version, instruction: def.instruction, judgeQuestion: def.judgeQuestion }, data }));
      for (const s of snaps) cas(await tx.loopCommandVersion.updateMany({ where: { id: s.id }, data: { snapshot: rewrite(s.snapshot, s.version) as Prisma.InputJsonValue } }));
    },
  };
}

/** A drafted agent's prompt: the `systemPrompt` of the spec JSON its request holds (the rest of the spec stays plain). */
async function loadDraft(row: TextRows["draft"]): Promise<Loaded> {
  const request = await prisma.agentRequest.findFirst({ where: { id: row.requestId, orgId: row.orgId }, select: { proposedContent: true } });
  const raw = request?.proposedContent ?? "";
  let spec: Record<string, unknown>;
  try {
    spec = loopObject(JSON.parse(raw));
  } catch {
    return { ref: undefined };
  }
  const legacy = legacyOf(spec["systemPrompt"]);
  if ("ref" in legacy) return legacy;
  return {
    items: [{ target: textTarget("draft", row), versions: [{ version: 1, text: legacy.text }], active: 1 }],
    want: 0,
    store: async (tx, [id]) =>
      cas(await tx.agentRequest.updateMany({ where: { id: row.requestId, proposedContent: raw }, data: { proposedContent: JSON.stringify({ ...spec, systemPrompt: textMarker(id!) }) } })),
  };
}

/** The marker an agent's config holds at `key`: a config never holds one of its texts in plain. */
async function loadSetting(row: TextRows["agent-setting"]): Promise<Loaded> {
  const agent = await prisma.agent.findFirst({ where: { id: row.agentId, orgId: row.orgId }, select: { config: true } });
  const text = configTexts(agent?.config).find((t) => t.key === row.key);
  return { ref: parseTextMarker(text?.holder[text.field]) };
}

async function loadLegacy(kind: TextKind, row: TextRows[TextKind]): Promise<Loaded> {
  if (kind === "draft") return loadDraft(row as TextRows["draft"]);
  if (kind === "agent-prompt") return loadAgentPrompt(row as TextRows["agent-prompt"], undefined);
  if (kind === "prompt-note") return loadAgentPrompt(row as TextRows["prompt-note"], (row as TextRows["prompt-note"]).version);
  if (kind === "agent-setting") return loadSetting(row as TextRows["agent-setting"]);
  if (kind === "loop-instruction" || kind === "loop-judge") return loadLoop(kind, row as TextRows["loop-judge"]);
  return loadColumn(kind, row as TextRows[ColumnKind]);
}

/**
 * The text `kind`'s column of `row` names. A column still holding legacy plaintext is imported
 * first, with its history (texts/import keeps the version numbers, so the next put is N+1; an
 * agent's notes and a loop command's texts come along), and the markers are written back only if
 * the row still holds what was read. Undefined when the column is empty or the row is gone: the
 * writer puts a new text. Every writer calls it before putText or activateText.
 */
export async function ensureText<K extends TextKind>(kind: K, row: TextRows[K]): Promise<TextRef | undefined> {
  for (let attempt = 0; ; attempt++) {
    const loaded = await loadLegacy(kind, row);
    if ("ref" in loaded) return loaded.ref;
    const owner = loaded.items[0]!.target.owner;
    // A person's text is imported under that person; the rest under the server.
    const actor = { orgId: owner.org, userId: isPersonOwner(owner.user) ? owner.user : TEXT_AGENT };
    const items = loaded.items.map((i) => ({ ...i, versions: i.versions.map((v) => ({ version: v.version, text: v.text, createdAt: v.createdAt?.toISOString() })) }));
    const ids = (await importTexts(actor, items)).map((i) => i.id);
    try {
      await asSealedImport(() => prisma.$transaction((tx) => loaded.store(tx, ids)));
    } catch (err) {
      if (!(err instanceof RowChanged)) throw err;
      if (attempt > 0) throw new DataPlaneError(409, "the row changed while its text was imported", "text-changed");
      continue;
    }
    return loaded.want === undefined ? undefined : { id: ids[loaded.want]!, version: loaded.items[loaded.want]!.active };
  }
}

/**
 * Put `source` as `kind`'s text of `row`: a legacy column is imported first (ensureText), so
 * the put is the next version of its history. The put's `marker` is what the column stores;
 * `versionMarker` pins the version (a prompt version row). `ifChanged`: no new version when an
 * existing text already says this.
 */
export async function storeText<K extends TextKind>(
  actor: TextActor,
  kind: K,
  row: TextRows[K],
  source: TextSource,
  opts: { base?: number | undefined; ifChanged?: boolean } = {},
): Promise<PutTextResult> {
  const ref = await ensureText(kind, row);
  return putText(actor, { target: textTarget(kind, row), id: ref?.id, source, base: opts.base, ...(ref && opts.ifChanged ? { ifChanged: true } : {}) });
}

/**
 * Copy `kind`'s text of `from` into `to`'s slot at the data plane (a legacy source is imported
 * first) and return the copy's put, for `to`'s column; undefined when the source has none.
 * A source in another org (a new org's default agent or skill, from the default org) is opened
 * with that org's own token: the data plane takes it only from its template org's global texts.
 */
export async function copyStoredText<K extends TextKind>(kind: K, from: TextRows[K], to: TextRows[K], reason: "clone" | "fork" | "provision" | "adopt-draft", actor?: TextActor): Promise<PutTextResult | undefined> {
  const ref = await ensureText(kind, from);
  if (!ref) return undefined;
  const fromToken = from.orgId === to.orgId ? {} : { fromToken: textToken({ orgId: from.orgId, userId: TEXT_AGENT }, ["decrypt"]) };
  return copyText(actor ?? { orgId: to.orgId, userId: TEXT_AGENT }, { from: ref.id, to: textTarget(kind, to), reason, ...fromToken });
}
