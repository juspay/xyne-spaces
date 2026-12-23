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
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { redisService } from "../redis.js";
import { prisma } from "../db.js";
import { CardClick, INTAKE_KEY_CHANGED, TASK_SEAL_REFUSED, TransitKey, type RunClient, type SealedTask } from "./transit.js";
import { createLogger } from "../logger.js";
import type { RunFile } from "./run-files.js";
import { errMsg } from "./errors.js";
import { serviceAuthHeaders } from "./service-assertion.js";
import { ENCRYPTION_SCOPE_TOKEN_HEADER, MAX_RUN_CREDENTIALS, runEncryptionScopeToken } from "./encryption-scope-token.js";
import type { ProviderConfig } from "./agent-provider-config.js";
import { runtimeKey } from "./providers.js";
import { credentialClaim, credentialHandle, type CredentialScope } from "./provider-credential-scope.js";
import { mintEncryptionScopeToken } from "./encryption-scope-token.js";
import type { DispatchRequest } from "xyne-claw-shared/mcp/protocol";
import { isOrgTokenBox, isOrgTokenBoxHash } from "xyne-claw-shared/sandbox-env/org-tokens";
import { isGatewayOrg } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { SANDBOX_NETWORKS, type SandboxEnvApproval, type SandboxProfileEdit } from "xyne-claw-shared/sandbox-env/passkey-actions";

const log = createLogger("data-plane");

const TIMEOUT_MS = 10_000;
/** runs/start seals every attached file (vault, GCS, database) before it answers. */
const START_TIMEOUT_MS = 60_000;
/** As long as the run's session token. */
const RUN_KEY_TTL_SECONDS = 6 * 60 * 60;
const runKey = (sessionId: string) => `claw:data-plane-run:${sessionId}`;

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
  /** The run's workspace (start-run's lookup), so a token minted again names it too. */
  workspaceId: z.string().optional(),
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
export const GoalTurnKind = z.enum(["goal-next", "goal-audit", "goal-audit-fix"]);
export type GoalTurnKind = z.infer<typeof GoalTurnKind>;
const GoalTurn = z.object({ turn: GoalTurnKind, maxTurns: z.number().int().positive().optional() });
export type GoalTurn = z.infer<typeof GoalTurn>;
const RunApproval = z.union([
  z.object({ deviceSignature: z.string(), message: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional(), card: CardClick.optional(), spacesAgent: z.string().optional() }),
  z.object({ delegation: z.object({ job: z.string() }) }),
  GoalTurn.extend({ continues: z.string() }),
]);
export type RunApproval = z.infer<typeof RunApproval>;

/** What claw-auth keeps per session (in Redis): the run, its token's scope, the task's metadata. */
const StoredRun = z.object({
  runId: z.string(),
  progress: ProgressTarget.optional(),
  token: RunTokenScope.optional(),
  task: TaskMeta.optional(),
  /** The marker of the chat's title, when the run was asked for one (sealedTitleOf). */
  title: z.string().optional(),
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
      },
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

const approvedRunKey = (userId: string, conversationId: string) => `claw:approved-run:${userId}:${conversationId}`;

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
  const raw = await redisService.getConnection().get(approvedRunKey(userId, conversationId)).catch(() => null);
  return fromJson(ApprovedRun, raw);
}

async function storeRun(sessionId: string, run: StoredRun): Promise<void> {
  await redisService.getConnection().setex(runKey(sessionId), RUN_KEY_TTL_SECONDS, JSON.stringify(run));
}

/** `raw` (JSON kept in Redis) as `schema`; undefined when absent or not that shape. */
export function fromJson<S extends z.ZodType>(schema: S, raw: string | null): z.output<S> | undefined {
  if (!raw) return undefined;
  try {
    return schema.safeParse(JSON.parse(raw)).data;
  } catch {
    return undefined;
  }
}

async function storedRun(sessionId: string): Promise<StoredRun | undefined> {
  return fromJson(StoredRun, await redisService.getConnection().get(runKey(sessionId)));
}

const transitRunKey = (runId: string) => `claw-dp:transit:${runId}`;

/** A transit run's browser side, by run id: its user and the run key wrapped for their browser. */
const TransitRunRecord = z.object({ userId: z.string(), streamKeys: z.array(z.unknown()) });

const StartReply = z.object({
  runId: z.string().min(1),
  task: SealedText,
  context: SealedText.optional(),
  /** The names the run's files were saved under (a taken name gets a suffix). */
  files: z.array(z.string()).optional(),
  streamKeys: z.array(z.unknown()).optional(),
  /** Where the chat's title will be, when the run was asked for one. */
  title: z.object({ marker: z.string().min(1) }).optional(),
});

/** A transit run's wrapped run key, for `userIds` (the requester's ids) only; null otherwise. */
export async function streamKeysForRun(runId: string, userIds: readonly string[]): Promise<unknown[] | null> {
  const record = fromJson(TransitRunRecord, await redisService.getConnection().get(transitRunKey(runId)));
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

/** The session's run is a transit run: its answer and cards stay markers (lib/transit.ts). */
export async function isTransitRun(sessionId: string): Promise<boolean> {
  const runId = (await storedRun(sessionId).catch(() => null))?.runId;
  return Boolean(runId && (await redisService.getConnection().exists(transitRunKey(runId)).catch(() => 0)));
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
export async function openForBrowser(scopeToken: string, refs: string[], key: TransitKey, deviceSignature?: string): Promise<Record<string, unknown>> {
  return call("/v1/refs/open-for", { refs, key, ...(deviceSignature ? { deviceSignature } : {}) }, AnyObject, { [ENCRYPTION_SCOPE_TOKEN_HEADER]: scopeToken });
}

/**
 * The user's passkeys and devices, kept by the data plane (devices.rs). claw-auth names the
 * user; what the browser signed (a passkey, a device signature) is passed through unread.
 */
export async function deviceCall(op: string, user: { orgId: string; userId: string }, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  return call(`/v1/devices/${op}`, { ...body, org: user.orgId, user: user.userId }, AnyObject);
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
  /** What `scopeToken` was minted from (runEncryptionScopeToken): kept for addRunCredentials. */
  tokenScope: RunTokenScope;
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
  /** Ask for the chat's title, made from the sealed task at the data plane. */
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
  const { transit } = input;
  // A /goal continuation and a card click carry no task: the data plane writes it (RunApproval).
  // A continuation carries no context or files either: it reads the conversation it continues.
  const continuation = !!input.approval && "continues" in input.approval;
  const context = !continuation && input.context?.trim() ? input.context : undefined;
  const cardClick = !!input.approval && "card" in input.approval && !!input.approval.card;
  // A sealed task has no text here: its command is the one the browser sent beside it and signed.
  const start = input.sealedTask ? runStartText({ task: "", command: input.command }) : runStartText(input);
  // Everything the run starts from is sealed at the data plane here: the task, the context
  // and what the user attached (run-files.ts). claw gets references and names.
  const { runId, streamKeys, task, context: sealedContext, files, title } = await call(
    "/v1/runs/start",
    {
      ...(continuation || cardClick ? {} : input.sealedTask ? { sealedTask: input.sealedTask, ...(input.command ? { command: input.command } : {}), ...(input.makeTitle ? { title: true } : {}) } : { task: start.task }),
      ...(context ? { context } : {}),
      ...(!continuation && input.files?.length ? { files: input.files } : {}),
      ...(transit ? { transitKeys: [transit.key] } : {}),
      ...(input.client ? { client: input.client } : {}),
      ...(input.attached?.length && input.approval && "deviceSignature" in input.approval && !input.approval.message ? { attached: input.attached } : {}),
      // None for a run the agent owns (lib/agent-owned-run.ts): no person to approve it.
      ...(input.approval ?? {}),
    },
    StartReply,
    { [ENCRYPTION_SCOPE_TOKEN_HEADER]: input.scopeToken },
    START_TIMEOUT_MS,
  );
  if (transit) {
    // The browser fetches the wrapped run key by run id (GET …/chat/stream-keys/:runId).
    if (!streamKeys?.length) throw new DataPlaneError(502, "data plane: no stream keys for a transit run");
    const record: z.infer<typeof TransitRunRecord> = { userId: transit.userId, streamKeys };
    await redisService.getConnection().setex(transitRunKey(runId), RUN_KEY_TTL_SECONDS, JSON.stringify(record));
  }
  // A run the user approved with their device: later turns claw-auth starts on its own in this
  // conversation chain to it (`continues`, approvedRunIn).
  if (input.approval && "deviceSignature" in input.approval && input.tokenScope.conversationId) {
    const approved: ApprovedRun = { runId, ...(transit ? { transitKey: transit.key } : {}) };
    await redisService
      .getConnection()
      .setex(approvedRunKey(input.tokenScope.userId, input.tokenScope.conversationId), RUN_KEY_TTL_SECONDS, JSON.stringify(approved))
      .catch((err: unknown) => log.warn(`approved run not kept run=${runId}: ${errMsg(err)}`));
  }
  const providerConfigs = handOutProviderConfigs(input.providerConfigs, input.tokenScope.creds);
  const command = continuation || cardClick ? undefined : start.command;
  const message = continuation || cardClick ? undefined : input.message;
  const taskMeta: TaskMeta = { ref: task.ref, facts: task.facts, ...(command ? { command } : {}), ...(message ? { message } : {}) };
  await storeRun(input.sessionId, {
    runId,
    ...(input.progress ? { progress: input.progress } : {}),
    token: input.tokenScope,
    task: taskMeta,
    ...(title ? { title: title.marker } : {}),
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
 * tool calls in flight there are cut, whatever the runtime does. Best effort; false when there
 * is no run or the data plane didn't answer.
 */
export async function cancelDataPlaneRun(sessionId: string): Promise<boolean> {
  const runId = await dataPlaneRunFor(sessionId).catch(() => null);
  if (!runId) return false;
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
 * plane no longer accepts "whatsapp" or "gmail-inbox" (both features are off); kept in the type for
 * the switched-off code that still names them.
 */
export const CONNECTION_FEATURES = ["whatsapp", "gmail-inbox", "app-connectors", "automation-approve"] as const;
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
  z.object({ key: z.string(), error: z.string() }),
]);

/**
 * A run's tool listing for its stored connections (POST /v1/runs/tools). Each credential must
 * already be listed in the run's token (listRunCredential). Keyed by entry key; a server that
 * failed to list comes back as an error string.
 */
export async function runTools(sessionId: string, entries: RunToolsEntry[]): Promise<Map<string, DataPlaneToolDescriptor[] | { error: string }>> {
  const out = new Map<string, DataPlaneToolDescriptor[] | { error: string }>();
  if (entries.length === 0) return out;
  const runId = await dataPlaneRunFor(sessionId);
  if (!runId) throw new DataPlaneError(409, "no data-plane run for this session");
  const body = {
    runId,
    entries: entries.map((e) => ({ key: e.key, credential: credentialClaim(e.credential), connector: e.connector, session: e.session })),
  };
  const { lists } = await call("/v1/runs/tools", body, z.object({ lists: z.array(RunToolsList) }), {}, MCP_TIMEOUT_MS);
  for (const list of lists) out.set(list.key, "tools" in list ? list.tools : { error: list.error });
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

/** Store a person's signed connection delegation (devices.rs `delegate-connection`). */
export async function delegateConnection(user: ConnectionActor, deviceSignature: string): Promise<Record<string, unknown>> {
  return deviceCall("delegate-connection", user, { deviceSignature });
}

/** The person's connection delegations. */
export async function listConnectionDelegations(user: ConnectionActor): Promise<Record<string, unknown>> {
  return deviceCall("connection-delegations", user, {});
}

/** Remove one of the person's connection delegations; removing a grant needs no signature. */
export async function revokeConnectionDelegation(
  user: ConnectionActor,
  grant: { server: string; feature: ConnectionFeature; deviceSignature?: string | undefined },
): Promise<Record<string, unknown>> {
  return deviceCall("revoke-connection-delegation", user, {
    server: grant.server,
    feature: grant.feature,
    ...(grant.deviceSignature ? { deviceSignature: grant.deviceSignature } : {}),
  });
}

// ── Connecting (the data plane's plane/connect.rs) ─────────────────────────────────────────────
// claw-auth relays what the browser encrypted, or an OAuth code, and stores the ciphertext. What
// it lists or calls with credentials it issued, and the sessions it closes, go through here too.

const Ciphertext = z.object({ ciphertext: z.string().min(1) });

/** A connector's typed fields opened, tried (`check`) and sealed; a refusal (422) seals nothing. `box` unset: no fields. */
export async function obtainConnectorCredential(
  actor: ConnectionActor,
  credential: CredentialScope,
  input: { serverType: string; httpTemplate: DispatchRequest["connector"]["httpTemplate"]; box: TypedKeyBox | undefined; required: string[]; check: { name: string; params: Record<string, unknown> } | undefined },
): Promise<string> {
  return (await call("/v1/mcp/credentials/obtain", { credential: credentialClaim(credential), ...input }, Ciphertext, scoped(actor, [credential], ["encrypt"]), CONNECT_TIMEOUT_MS)).ciphertext;
}

/** Longer than the data plane's own limits for a check (45 s for the tool, 45 s for a listing after it). */
const CONNECT_TIMEOUT_MS = 120_000;

/** Start a connector's OAuth sign-in: the consent URL, and the flow that finishes it. */
export async function startConnectorGrant(actor: ConnectionActor, credential: CredentialScope, input: { serverType: string; redirectUri: string; state: string }): Promise<{ flow: string; url: string }> {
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

// ── Sandbox profiles and environments (the data plane's sandbox-profiles and sandbox-env calls) ──────────
// Every profile row is the vault's (claw_vault.sandbox_repo_configs), a generated environment's record (its signed
// settings, profile and files) included: claw-auth reads them from the data plane (sandbox-profiles/list,
// sandbox-profiles/files), writes them through it, and keeps no copy.

/** Who a sandbox call is for: the admin who approves, or the person who changes a profile. */
export interface SandboxActor {
  org: string;
  user: string;
}

/** The admin's passkey approval, as the browser sent it (x-claw-admin-passkey): the data plane checks it in the call. */
export interface AdminPasskeyProof {
  challenge: string;
  assertion: { id: string; clientDataJSON: string; authenticatorData: string; signature: string };
}

/** Any reply: read only for its status. */
const Dropped = z.unknown().transform((): void => undefined);

/**
 * Every sandbox call made for a person carries a scope token owned by them (org, sub = the actor's user; no agent,
 * no conversation, ops encrypt): the data plane refuses one whose `actor` is not the token's owner
 * (actor-not-token-owner), and passes the token on to the vault.
 */
function sandboxActorHeaders(actor: SandboxActor): Record<string, string> {
  if (!CONFIG.clawEncryptionUrl) throw new DataPlaneError(503, "CLAW_ENCRYPTION_URL not configured");
  const token = mintEncryptionScopeToken({ sessionId: `sandbox-${randomUUID()}`, orgId: actor.org, userId: actor.user, ops: ["encrypt"], creds: [], ttlSeconds: MCP_SCOPE_TOKEN_TTL_SECONDS });
  return { [ENCRYPTION_SCOPE_TOKEN_HEADER]: token };
}

/**
 * An environment approved (sandbox-env/approve), the body flat as the data plane takes it: `{ actor, passkey,
 * requestId, settings, config, files, requestedBy }` (any other member is refused there). The data plane checks the
 * admin's passkey for `sandbox-env-approve` on `<requestId>:<sha256 of the canonical { settings, config, files,
 * requestedBy }>`, refuses an approver who is `requestedBy` (403 self-approval), and the vault creates the row.
 * Idempotent per request id and approval: the same approval again answers 2xx and writes nothing new.
 */
export async function approveSandboxEnvironment(input: { actor: SandboxActor; passkey: AdminPasskeyProof; requestId: string } & SandboxEnvApproval): Promise<void> {
  const { actor, passkey, requestId, settings, config, files, requestedBy } = input;
  await call("/v1/sandbox-env/approve", { actor, passkey, requestId, settings, config, files, requestedBy }, Dropped, sandboxActorHeaders(actor));
}

/** A Claw org's id, as it stands in the vault's rows, on a signed list and in a token file's name. */
const ClawOrgId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** A time as the vault keeps it (unix seconds) or as an ISO text. */
const VaultTime = z.union([z.number().int().nonnegative().transform((seconds) => new Date(seconds * 1000)), z.coerce.date()]);

/**
 * A generated environment's settings in its summary: what its sandboxes may use. `push`: on an "rw" repo whose request
 * named branches, those branches (they replace claw/*).
 */
const ApprovedSettings = z.object({
  repos: z.array(z.object({ repo: z.string().min(1), access: z.enum(["rw", "r"]), push: z.array(z.string()).min(1).optional() })),
  network: z.enum(SANDBOX_NETWORKS),
  orgTokens: z.record(z.string().min(1), z.string().refine(isOrgTokenBoxHash)).optional(),
});

/**
 * One sandbox profile row as the data plane lists it (the vault's summary, sandbox_profiles.rs `summary`), with the Claw
 * org it belongs to: a generated environment (`generated`; its config is what its approval sent, with the approved
 * changes since) or a built-in's off mark. Never a file and never a token.
 */
export const SandboxProfileListing = z
  .object({
    clawOrg: ClawOrgId,
    key: z.string().min(1).max(64),
    generated: z.boolean(),
    config: z.record(z.string(), z.unknown()),
    enabled: z.boolean(),
    workspaceId: z.string().max(128).nullable(),
    createdBy: z.string().max(128).nullable(),
    updatedBy: z.string().max(128).nullable(),
    createdAt: VaultTime,
    updatedAt: VaultTime,
    requestId: z.string().min(1).max(128).optional(),
    requestedBy: z.string().max(128).optional(),
    approvedBy: z.string().max(128).optional(),
    approvedAt: VaultTime.optional(),
    filesFingerprint: z.string().max(128).optional(),
    settings: ApprovedSettings.optional(),
  })
  .superRefine((row, ctx) => {
    if (!row.generated) return;
    const missing: string[] = (["requestId", "requestedBy", "approvedBy", "approvedAt", "filesFingerprint", "settings"] as const).filter((name) => row[name] === undefined);
    if (!row.workspaceId) missing.push("workspaceId");
    if (missing.length > 0) ctx.addIssue({ code: "custom", message: `a generated row without ${missing.join(", ")}` });
  });
export type SandboxProfileListing = z.infer<typeof SandboxProfileListing>;

/** A row that doesn't check in the vault: only its org and key are listed, and no claim gets a bundle for it. */
const InvalidProfileListing = z.strictObject({ clawOrg: ClawOrgId, key: z.string().min(1).max(64), recordInvalid: z.literal(true) });
export type InvalidProfileListing = z.infer<typeof InvalidProfileListing>;

/**
 * Who claw-auth's own reads are for. The data plane wants an `actor` on every sandbox call, the owner of the scope
 * token sent with it; a list of the profiles has no person behind it (the runtime asks for it, or a claim does), so
 * claw-auth names itself. Its token opens nothing: no credentials, no agent, no conversation.
 */
export const CLAW_AUTH_ITSELF: SandboxActor = { org: "claw-auth", user: "claw-auth" };

/**
 * Every profile row (sandbox-profiles/list), of every org: sandbox-profile-store.ts, the only caller, keeps each reader
 * to its own org's. Throws when the data
 * plane can't be reached or answers anything else: a caller must refuse then, never take it for "no profile".
 */
export async function listSandboxProfiles(): Promise<Array<SandboxProfileListing | InvalidProfileListing>> {
  const reply = await call(
    "/v1/sandbox-profiles/list",
    { actor: CLAW_AUTH_ITSELF },
    z.object({ profiles: z.array(z.union([InvalidProfileListing, SandboxProfileListing])).max(10_000) }),
    sandboxActorHeaders(CLAW_AUTH_ITSELF),
  );
  return reply.profiles;
}

/**
 * A change of an existing profile approved (sandbox-env/profile-edit), the body flat as the data plane takes it: `{ actor,
 * passkey, requestId, key, baseHash, config, requestedBy, orgTokens? }` (any other member is refused
 * there). The data plane checks the admin's passkey for `sandbox-profile-edit` on `<requestId>:<sha256 of the canonical
 * edit>` and refuses an approver who is `requestedBy` (403 self-approval). The vault works out what the edit changes
 * from its own row, and refuses a row that changed since `baseHash` (409 profile-changed) and every change that needs a
 * new environment (400). It is the only way a profile's config ever changes.
 */
export async function editSandboxProfile(input: { actor: SandboxActor; passkey: AdminPasskeyProof; requestId: string } & SandboxProfileEdit): Promise<void> {
  const { actor, passkey, requestId, key, baseHash, config, requestedBy, orgTokens } = input;
  await call(
    "/v1/sandbox-env/profile-edit",
    { actor, passkey, requestId, key, baseHash, config, requestedBy, ...(orgTokens && Object.keys(orgTokens).length > 0 ? { orgTokens } : {}) },
    Dropped,
    sandboxActorHeaders(actor),
  );
}

/**
 * Turning a profile on lets runs use its repositories again, and turning it off takes them from every run: each takes an
 * org admin's passkey, for `sandbox-profile-enable` or `sandbox-profile-disable` on its key.
 */
export type SandboxProfileSwitch = { actor: SandboxActor; passkey: AdminPasskeyProof; key: string; enabled: boolean };

/**
 * A profile of the actor's org switched on or off (sandbox-profiles/enabled), a generated environment's and a built-in's
 * too: a built-in's switch counts for that org only. A built-in has no row while it is on: off writes one with an empty
 * config, on drops it. 404 for any other key with no row. The data plane checks the passkey of the switch, on or off, in
 * this call, and that its person is an admin of that org.
 */
export async function setSandboxProfileEnabled(input: SandboxProfileSwitch): Promise<{ key: string; enabled: boolean }> {
  const { actor, passkey, key, enabled } = input;
  return call("/v1/sandbox-profiles/enabled", { actor, passkey, key, enabled }, z.object({ key: z.literal(key), enabled: z.literal(enabled) }), sandboxActorHeaders(actor));
}

/**
 * A built-in's row dropped, so its version in code counts again (sandbox-profiles/reset). The data plane checks the
 * org admin's passkey for `sandbox-profile-reset` on the key in this call. Refused (409) for any other key; 404 when
 * there is no row.
 */
export async function resetSandboxProfile(input: { actor: SandboxActor; passkey: AdminPasskeyProof; key: string }): Promise<void> {
  const { actor, passkey, key } = input;
  await call("/v1/sandbox-profiles/reset", { actor, passkey, key }, z.object({ key: z.literal(key) }), sandboxActorHeaders(actor));
}

/**
 * An approved environment's deploy files (sandbox-profiles/files), path → text. The data plane checks the admin's
 * passkey for `sandbox-env-download` on `<requestId>` in this call. 404 when no environment has that request id.
 */
export async function sandboxEnvironmentFiles(input: { actor: SandboxActor; passkey: AdminPasskeyProof; requestId: string }): Promise<{ key: string; files: Record<string, string>; filesFingerprint: string }> {
  const { actor, passkey, requestId } = input;
  return call(
    "/v1/sandbox-profiles/files",
    { actor, passkey, requestId },
    z.object({ key: z.string().min(1).max(64), files: z.record(z.string().min(1).max(512), z.string()), filesFingerprint: z.string().max(128) }),
    sandboxActorHeaders(actor),
  );
}

// ── Git org tokens (the data plane's sandbox-env/ask, sandbox-env/org-token, sandbox-env/reject and sandbox-org-tokens calls) ──────
// One token per Claw org and git org (a GitHub owner or Bitbucket project, "<host>/<org>"), kept by the vault in its own
// table: every call here is for the actor's Claw org, and no other Claw org's token is listed, replaced or copied by it.
// claw-auth never sees a value: it hands on the box the browser made for the git gateway, which nobody else can open,
// and reads which git orgs have one.

/**
 * The token a person typed for an org, in the box their browser made for the git gateway, its hash signed by their
 * device, kept by the data plane until the request is approved or rejected (sandbox-env/org-token). `environment` is
 * null for a request that only replaces an org's token: that request's one box goes here. The tokens of a new
 * environment or of a change go with its ask (keepSandboxAsk).
 */
export async function keepPendingOrgToken(input: { actor: SandboxActor; environment: string | null; requestId: string; org: string; box: string; deviceSignature: string }): Promise<void> {
  const { actor, environment, requestId, org, box, deviceSignature } = input;
  await call("/v1/sandbox-env/org-token", { actor, ...(environment === null ? {} : { environment }), requestId, org, box, deviceSignature }, z.object({ ok: z.literal(true) }), sandboxActorHeaders(actor));
}

/** One git org token as it goes with an ask: each member exactly as sandbox-env/org-token takes it. */
export interface PendingOrgToken {
  org: string;
  box: string;
  deviceSignature: string;
}

/**
 * What a person asks for, signed by their device (sandbox-env/ask), with the git org tokens they typed for it, in one
 * call: `hash` is of the whole request (claw-shared asks.ts), and each token is in the box their browser made for the
 * git gateway, its hash signed by their device. The data plane checks every token first, as sandbox-env/org-token
 * checks one, and then keeps the ask and every box in one write: all of them or none. Kept until the request is
 * approved or rejected. It approves only what the person named as the one who asked has signed, so claw-auth can name
 * nobody else. `environment`: the new environment's name, or the key of the profile to change. With no token,
 * `tokens` is left out.
 */
export async function keepSandboxAsk(input: { actor: SandboxActor; environment: string; requestId: string; hash: string; deviceSignature: string; tokens?: readonly PendingOrgToken[] }): Promise<void> {
  const { actor, environment, requestId, hash, deviceSignature, tokens = [] } = input;
  // each token's three members and nothing else of what came with it
  const sent = tokens.map(({ org, box, deviceSignature: signature }) => ({ org, box, deviceSignature: signature }));
  await call("/v1/sandbox-env/ask", { actor, environment, requestId, hash, deviceSignature, ...(sent.length > 0 ? { tokens: sent } : {}) }, z.object({ ok: z.literal(true) }), sandboxActorHeaders(actor));
}

/**
 * What the data plane keeps for a request dropped (sandbox-env/reject): its ask and its tokens. How many tokens there
 * were. The data plane checks the org admin's passkey for `sandbox-env-reject` on `<requestId>` in this call, and drops
 * nothing without it. A request it keeps nothing for is rejected all the same (0).
 */
export async function dropPendingRequest(input: { actor: SandboxActor; passkey: AdminPasskeyProof; environment: string | null; requestId: string }): Promise<number> {
  const { actor, passkey, environment, requestId } = input;
  const reply = await call("/v1/sandbox-env/reject", { actor, passkey, ...(environment === null ? {} : { environment }), requestId }, z.object({ dropped: z.number().int().nonnegative() }), sandboxActorHeaders(actor));
  return reply.dropped;
}

/** A git org whose token the vault holds: which version, who typed it and who approved it. Never a value. */
export const SandboxOrgToken = z.object({
  org: z.string().refine(isGatewayOrg, "must be <host>/<org>"),
  version: z.number().int().positive(),
  requestedBy: z.string().max(128),
  approvedBy: z.string().max(128),
  approvedAt: VaultTime,
});
export type SandboxOrgToken = z.infer<typeof SandboxOrgToken>;

/**
 * The git orgs the actor's Claw org has a token for in the vault (sandbox-org-tokens/list), asked for the signed-in
 * admin: the data plane answers an admin of that org only, by its own list (403 "not-an-org-admin"), with their
 * passkey for sandbox-org-tokens-list on that org, which it takes once, and lists that org's only. Throws when the data
 * plane can't be reached or answers anything else: a caller must never take that for "no org has one".
 */
export async function listSandboxOrgTokens(input: { actor: SandboxActor; passkey: AdminPasskeyProof }): Promise<SandboxOrgToken[]> {
  const { actor, passkey } = input;
  const reply = await call("/v1/sandbox-org-tokens/list", { actor, passkey }, z.object({ orgs: z.array(SandboxOrgToken).max(10_000) }), sandboxActorHeaders(actor));
  return reply.orgs;
}

/**
 * A replace request approved (sandbox-org-tokens/replace): its pending token takes the place of the org's old one. The
 * data plane checks the admin's passkey for `sandbox-org-token-replace` on `<requestId>:<org>:<hash of the box it
 * keeps>` in this call, and refuses the person who typed the token (403 self-approval).
 */
export async function replaceSandboxOrgToken(input: { actor: SandboxActor; passkey: AdminPasskeyProof; requestId: string; org: string }): Promise<{ org: string; version: number }> {
  const { actor, passkey, requestId, org } = input;
  return call("/v1/sandbox-org-tokens/replace", { actor, passkey, requestId, org }, z.object({ org: z.literal(org), version: z.number().int().positive() }), sandboxActorHeaders(actor));
}

/** The git gateway's file: the box and the vault's signature that it was approved, at most 8 KiB. */
const OrgTokenFile = z
  .string()
  .max(8 * 1024)
  .refine((content) => {
    try {
      return z.strictObject({ v: z.literal(2), box: z.string().refine(isOrgTokenBox), sig: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/) }).safeParse(JSON.parse(content)).success;
    } catch {
      return false;
    }
  });

/**
 * "Copy for gateway" (sandbox-org-tokens/copy): the actor's Claw org's token for one git org as the git gateway's file, in the box only the gateway
 * can open. The data plane checks the admin's passkey for `sandbox-org-token-copy` on `<org>` in this call.
 */
export async function copySandboxOrgToken(input: { actor: SandboxActor; passkey: AdminPasskeyProof; org: string }): Promise<{ org: string; file: string; content: string; version: number }> {
  const { actor, passkey, org } = input;
  // the file's name says whose it is; the gateway reads the Claw org from it and checks it against the vault's signature
  return call(
    "/v1/sandbox-org-tokens/copy",
    { actor, passkey, org },
    z.object({ org: z.literal(org), file: z.literal(`${actor.org}.${org.replace("/", ".")}.kms`), content: OrgTokenFile, version: z.number().int().positive() }),
    sandboxActorHeaders(actor),
  );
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

/** A key copied to a shared row the acting person owns, on their signature (op "share"). */
export async function copyCredential(actor: ConnectionActor, from: CredentialScope, to: CredentialScope, deviceSignature: string): Promise<SealedCredential> {
  return call("/v1/credentials/copy", { from: credentialClaim(from), to: credentialClaim(to), deviceSignature }, Sealed, scoped(actor, [from, to], ["encrypt", "decrypt"]));
}
