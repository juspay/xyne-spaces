import { KataClient } from "@xyne/kata-sdk";
import type { CreateSessionOptions, GitScopeClaim, SandboxCallSigner, Session } from "@xyne/kata-sdk";
import type { ToolDefinition, ToolExecutionContext } from "../types.js";
import { SDLC_META_KEYS } from "../../sdlc/meta.js";
import { redactSecrets, redactAndStringify } from "./redact.js";
import { rotateTemplate, isSameTemplateFamily } from "./template-rotation.js";
import { formatSandboxUnavailable, isSandboxUnavailableDeferEnabled } from "./unavailable-signal.js";
import { createLogger } from "../../logger.js";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { resolve, join, sep } from "node:path";
import { hasRange, positiveInt, sliceLines } from "./read-range.js";
import { cleanRepoAddress, normalizeRepoUrl } from "./repo-url.js";
// asks for a sandbox's signed repo list
import { CUSTOM_PROFILE_NOTE, fetchOnlyNote, requestGitScope, whyNoPush, type PushAnswer, type RunPush } from "./git-scope-signer.js";
import { readUnverifiedGitScope } from "../../git-scope/token.js";
import { isSharedSandboxProfileKey } from "./shared-profile-keys.js";
import { builtInTemplate, getsSandbox, isBuiltInProfile } from "./repo-config-source.js";
import { isNoCodeTemplate, NO_CODE_TEMPLATES } from "../../git-scope/template-rule.js";
import {
  ensureSharedRepoReady,
  forgetSharedSandboxSession,
  pickSharedSandbox,
  sharedSandboxes,
  sharedSandboxResultMessage,
  sharedSandboxSessionKey,
} from "./shared-sandbox.js";
import { serviceFetch } from "../../mcp/outbound.js";
import { refIdOf } from "../../text-refs.js";

const sandboxLog = createLogger("sandbox-tools");

// Build a redacted `Error: ...` string from a caught error. Several tool
// catch blocks interpolate err.message straight into tool output, which can
// echo secrets surfaced by the failing command. Route them through this.
function sandboxErr(err: unknown): string {
  return `Error: ${redactSecrets(err instanceof Error ? err.message : String(err))}`;
}

// Reject paths that resolve to known credential locations so they can't be
// exfiltrated as base64/binary (which bypasses pattern redaction on text reads).
function isCredentialPath(p: string): boolean {
  const s = p.toLowerCase();
  return /(^|\/)\.ssh(\/|$)|id_rsa|id_ed25519|\.git-credentials|\.sdlc-git-credential|\/tmp\/ssh-keys|\/tmp\/github-ssh-keys|\/tmp\/attic|\.netrc|\.npmrc|\.docker\/config|known_hosts/.test(s);
}

const BACKGROUND_SETUP_ENABLED =
  (process.env["XYNE_SANDBOX_BACKGROUND_SETUP"] ?? "true").toLowerCase() !== "false";

const SESSION_STORE = new Map<string, Session>();

// Single-flight for sandbox-repo-setup, keyed by (user, conversation).
//
// A cold claim takes 5-7 min (warm pool is 2 replicas; past that each claim
// cold-boots a Kata microVM). The model does not know that, so on "destroy this
// one and get a new one" it fired three setups 20:42/20:44:55/20:45:37 that ran
// CONCURRENTLY, exhausted the warm pool and turned one request into ~9 min of
// churn (measured 2026-08-29). Prompt guidance cannot make this safe — a second
// call is never what the user wanted, so it is coalesced onto the first here:
// the later callers await the same provisioning and get the same session back
// instead of claiming more pods.
const REPO_SETUP_INFLIGHT = new Map<string, Promise<string>>();

// Keyed by profile, and by whether the run may push when the profile's sandbox can: a setup for another profile must not be handed this
// profile's sandbox (each sandbox's git scope is signed for one profile and one of the two).
function withRepoSetupSingleFlight(tool: ToolDefinition, profileKey: string, canPush: boolean): ToolDefinition {
  const run = tool.execute.bind(tool);
  return {
    ...tool,
    async execute(params, context) {
      const chatKey = context ? storeKeyFromContext(context) : undefined;
      if (!chatKey) return run(params, context);
      // one key per chat AND profile (\u0000 is only a separator)
      const pushes = canPush && (await mayPush(context)).mayPush;
      const key = `${chatKey}\u0000${profileKey}${pushes ? "\u0000push" : ""}`;
      const inflight = REPO_SETUP_INFLIGHT.get(key);
      if (inflight) return inflight;
      const started = (async () => run(params, context))();
      REPO_SETUP_INFLIGHT.set(key, started);
      void started
        .catch(() => undefined)
        .finally(() => {
          if (REPO_SETUP_INFLIGHT.get(key) === started) REPO_SETUP_INFLIGHT.delete(key);
        });
      return started;
    },
  };
}
interface SessionOwner {
  userId: string;
  conversationId: string;
  agentSlug: string;
}
const SESSION_OWNER = new Map<string, SessionOwner>();

// When was a session first stored? Used to give freshly-created sessions
// a grace period during which we DON'T treat probe failures as "dead".
// A new pod can take 5-8 min to finish its prebake (clone + npm ci × 3
// + nix build) before port 8888 opens. During that window, every probe
// sees "could not connect to backend sandbox" — a transient state, not
// session death. Without a grace period, every sandbox-repo-setup call
// during prebake evicts the cache and creates a NEW claim, causing
// runaway claim-creation storms.
const SESSION_CREATED_AT = new Map<string, number>();

// Template name the session was created with. Used by sandbox-repo-setup
// on reuse to confirm the cached session is the right template type.
// Without this we fall back to a fragile substring-on-session-id check
// (cached.id.includes("agent-workspace") || ...) which fails for new
// templates like hyperswitch-workspace-template — kata-claim-* IDs don't
// encode the template name, so the check evicts perfectly good sessions
// and spawns duplicate claims.
const SESSION_TEMPLATE = new Map<string, string>();
// Profile key the session was created for, by sandbox id. A sandbox's
// signed git scope is made for ONE profile, so a cached sandbox is reused for a
// profile only when it was created for that same profile. Absent = no profile
// (and no git scope).
const SESSION_PROFILE = new Map<string, string>();
// What a sandbox's signed list allows, by sandbox id. Not recorded = counted as one that can push.
interface SandboxScope {
  /** Some repository on the list may be pushed. */
  canPush: boolean;
  /** Fetch only because the run it was made for may not push, not because of its profile. */
  limited: boolean;
}
const SESSION_SCOPE = new Map<string, SandboxScope>();
/** No signed list at all. */
const NO_LIST: SandboxScope = { canPush: false, limited: false };

/**
 * Where a thread keeps its sandbox that can push. The thread's own key holds its fetch-only one, so
 * people who may push and people who may not each reuse theirs.
 */
const pushSlot = (storeKey: string) => `${storeKey}\u0000push`;

/** Whether this run may push; asked once per run (git-scope-signer.ts). */
async function mayPush(run: { push?: RunPush | undefined } | undefined): Promise<PushAnswer> {
  return run?.push ? run.push.get() : { mayPush: false };
}

/** What finding a run's sandbox needs of it; without `config` and `meta` only this process's own are found. */
type SandboxRun = { push?: RunPush | undefined } & Partial<Pick<ToolExecutionContext, "config" | "meta" | "signSandboxCall">>;

/** The key of the sandbox this run uses in its thread. The data plane is asked only when the thread has one that can push. */
async function threadSlot(storeKey: string, run: SandboxRun | undefined): Promise<string> {
  const slot = pushSlot(storeKey);
  if (run && !SESSION_STORE.has(slot) && !SESSION_STORE.has(storeKey)) {
    await findThreadSandboxes(run).catch((err: unknown) => sandboxLog.warn(`[sandbox] could not look for the thread's sandboxes: ${sandboxErr(err)}`));
  }
  return SESSION_STORE.has(slot) && (await mayPush(run)).mayPush ? slot : storeKey;
}

/** threadSlot for a profile's sandbox: a run that may push doesn't take over one that is fetch only for someone else. */
async function profileSlot(storeKey: string, profileKey: string | undefined, run: ToolExecutionContext): Promise<string> {
  const slot = await threadSlot(storeKey, run);
  const session = SESSION_STORE.get(slot);
  return session && profileKey !== undefined && isLimitedSandbox(session) && (await mayPush(run)).mayPush ? pushSlot(storeKey) : slot;
}

/** Fetch only because of who the run it was made for was started by. */
export function isLimitedSandbox(session: Session): boolean {
  return SESSION_SCOPE.get(session.id)?.limited === true;
}

/** `push` for a tool's answer: says so when the sandbox is fetch only because of who started the run. */
async function pushNote(scope: SandboxScope | undefined, context: ToolExecutionContext): Promise<{ push?: string }> {
  if (!scope?.limited) return {};
  const answer = await mayPush(context);
  return answer.mayPush ? {} : { push: fetchOnlyNote(answer) };
}

/** For a run that may push in a sandbox that is fetch only for someone else: how to get one that can. */
async function otherSandboxNote(session: Session, context: ToolExecutionContext): Promise<{ push?: string }> {
  if (!isLimitedSandbox(session) || !(await mayPush(context)).mayPush) return {};
  return { push: "This thread's sandbox is fetch only: it was made for a person who can't push. This run can push, but not from here. Call sandbox-repo-setup for a sandbox that can, before you change anything." };
}

// Sessions younger than this are considered "still warming up" — probe
// failures during this window get retried/ignored instead of triggering
// eviction. Matches the SandboxTemplate's prebake budget (~8 min).
const SESSION_FRESH_WINDOW_MS = 8 * 60 * 1000;

// The read-only sbx-git sessions (see resolveSbxGit), each with the org it was made for. Every
// conversation of that org may use it, so the per-conversation ownership check doesn't apply.
const SHARED_SESSIONS = new Map<string, string>();

// Session ids that are READ-ONLY (sbx-git). Any exec/write against them is
// enforced here at execution time — not only by removing the tool from the
// palette — so an explicit sessionId, a bypassed tool-strip, or a dev agent
// reusing the shared session still cannot mutate it. The agent runs no command of its
// own there: it reads with git-read and sandbox-read-file, inside /workspace.
const READONLY_SESSIONS = new Set<string>();

const READONLY_REJECT_RUN =
  "Error: this is the shared read-only git sandbox (sbx-git), which runs no commands. Use `git-read` " +
  "(['grep', '<ref>', '<pattern>'] to search, ['ls-files'] or ['ls-tree', '-r', '--name-only', '<ref>'] to list files, " +
  "['show', '<ref>:<path>'] to read any branch) and `sandbox-read-file`. To run, write or build, use a per-project dev sandbox.";

/** Reject any mutating op against a read-only (sbx-git) session. Returns an error string, or null if allowed. */
export function readOnlyGuard(session: Session, opts: { run?: boolean; write?: boolean; destroy?: boolean }): string | null {
  if (!READONLY_SESSIONS.has(session.id)) return null;
  if (opts.write) return "Error: cannot write files in the read-only sbx-git sandbox.";
  if (opts.destroy) return "Error: refusing to destroy the shared read-only sbx-git sandbox.";
  if (opts.run) return READONLY_REJECT_RUN;
  return null;
}

/**
 * The file `path` names, as the agent may read it: in the shared read-only sandbox only one in
 * /workspace, where its links lead too. Throws, saying why, for another.
 */
async function readablePath(session: Session, path: string): Promise<string> {
  if (!READONLY_SESSIONS.has(session.id)) return path;
  const refused = `${path} is not in /workspace, the only folder that can be read in the shared read-only sandbox.`;
  if (!path.startsWith("/workspace/") || path.split("/").includes("..")) throw new Error(refused);
  const { stdout, exitCode } = await session.commands.run(`realpath -- '${path.replace(/'/g, "'\\''")}'`, 15_000);
  const real = stdout.replace(/\n$/, "");
  if (exitCode !== 0 || !real) throw new Error(`${path} was not found.`);
  if (!real.startsWith("/workspace/")) throw new Error(refused);
  if (isCredentialPath(real)) throw new Error("Refused: path looks like a credential file");
  return real;
}

// Narrow set of destructive command patterns blocked on the sandbox shell path. It only catches a
// slip by the agent: what a push may touch is decided at the git gateway, what a command may reach by the VM.
// Enforced at the execute() chokepoint below, so it fires on every sandbox-run
// path regardless of which agent framework dispatched the call.
const DESTRUCTIVE_SANDBOX_PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /\brm\s+-\w*r\w*(?:\s+-\S+)*\s+(?:\/|~|\$HOME|\.\.)(?:\s|\/|\*|$)/, label: "recursive rm of /, ~, $HOME or .." },
  { pattern: /\bgit\s+push\b[^\n]*--force(?!-with-lease)\b/, label: "git push --force" },
  { pattern: /\bgit\s+push\b[^\n]*\s-f(?=\s|$)/, label: "git push -f" },
  { pattern: /\bcurl\b[^\n|]*\|\s*(?:ba)?sh\b/, label: "curl | sh" },
  { pattern: /\bwget\b[^\n|]*\|\s*(?:ba)?sh\b/, label: "wget | sh" },
  { pattern: /\bnpm\s+publish\b/, label: "npm publish" },
  { pattern: /\bmkfs\b/, label: "mkfs" },
  { pattern: /\bdd\b[^\n]*\bof=\/dev\//, label: "dd to device" },
  { pattern: /:\s*\(\s*\)\s*\{\s*:/, label: "fork bomb" },
  { pattern: />\s*\/dev\/(?:sd|nvme|disk)/, label: "write to disk device" },
];

/** Reject an obviously-destructive sandbox command. Returns an error string, or null if allowed. */
function destructiveCommandGuard(cmd: string | undefined): string | null {
  if (!cmd) return null;
  for (const { pattern, label } of DESTRUCTIVE_SANDBOX_PATTERNS) {
    if (pattern.test(cmd)) {
      return (
        `Error: command blocked by the sandbox safety guard ("${label}"). ` +
        "This pattern is not allowed. Narrow it (target a specific subdirectory, " +
        "use `git push --force-with-lease` instead of `--force`, avoid piping remote " +
        "scripts into a shell) and retry."
      );
    }
  }
  return null;
}

const STALE_PATTERNS = [
  /could not connect to the backend sandbox/i,
  /HTTP request failed/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /socket hang up/i,
  /sandbox(?:claim)?.*not found/i,
];

// Agents whose per-thread session is ISOLATED PER USER rather than shared
// across the thread. The Digital Twin runs AS a specific mentioned user, so two
// users mentioned in ONE Spaces thread each need a private session/sandbox
// (otherwise user B's mention resumes user A's twin conversation). Everything
// else keeps the intentional shared-thread resume documented below.
const PER_USER_SESSION_AGENTS: ReadonlySet<string> = new Set(["digital-twin"]);

// Fold a userId into a key segment using the archive-safe charset only
// (`[A-Za-z0-9-]`; `_` is reserved as the `<cid>_<slug>` separator and `:` is
// banned by claw's isSafeId). Length-capped so the composite store key stays
// within the GCS archive-key validator (/^[A-Za-z0-9_-]{8,100}$/). userIds here
// are cuid-shaped, so this is a guard, not a hot path.
function safeUserKeySegment(userId: string): string {
  const cleaned = userId.replace(/[^A-Za-z0-9]/g, "");
  return cleaned.length <= 40 ? cleaned : cleaned.slice(0, 40);
}

export function buildSandboxStoreKey(userId: string | undefined, conversationId: string | undefined, agentSlug?: string | undefined): string | undefined {
  // Default: keyed by conversation + agent ONLY — userId is NOT part of the key.
  // A thread's session/sandbox is SHARED across every user in that thread for
  // the same agent, so a second user triggering the agent RESUMES the existing
  // session (conversation context + tool calls preserved) instead of starting
  // fresh ("claude --resume", not a new session). Per-user visibility is
  // enforced at the UI layer (Agent Control Center ACL filters messages/runs by
  // userId), not by key-level isolation.
  //
  // Exception: PER_USER_SESSION_AGENTS (the Digital Twin) fold the userId INTO
  // the conversation segment so each mentioned user gets a private session in
  // the same thread. `_<slug>` stays LAST so bareConversationIdForStoreKey
  // (lastIndexOf "_") still parses. This is the single chokepoint: every caller
  // that derives the session/sandbox store key inherits the per-user split.
  const cid = conversationId?.trim();
  if (!cid) return undefined;
  const slug = agentSlug?.trim();
  const uid = userId?.trim();
  const cidSeg =
    slug && uid && PER_USER_SESSION_AGENTS.has(slug)
      ? `${cid}-${safeUserKeySegment(uid)}`
      : cid;
  return slug ? `${cidSeg}_${slug}` : cidSeg;
}

export function isStaleSessionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return STALE_PATTERNS.some((re) => re.test(msg));
}

/**
 * The conversation identity the SANDBOX is keyed by — which is NOT always the
 * conversation the SESSION lives under. The override folds in here, and this is
 * the single chokepoint both `storeKeyFromContext` and `ownerFromContext` read,
 * so the store key and the ownership check can never disagree:
 *
 *   meta.sandboxConversationId — generic explicit override, for a run with no
 *     conversationId of its own (claw keys it by the session id).
 */
export function sandboxConversationIdFromMeta(
  meta: Record<string, string> | undefined,
): string | undefined {
  const override = meta?.["sandboxConversationId"]?.trim();
  if (override) return override;
  return meta?.["conversationId"]?.trim();
}

function ownerFromContext(context: { meta?: Record<string, string> } | undefined): SessionOwner | undefined {
  const userId = context?.meta?.["userId"]?.trim();
  const conversationId = sandboxConversationIdFromMeta(context?.meta);
  if (!userId || !conversationId) return undefined;
  return {
    userId,
    conversationId,
    agentSlug: context?.meta?.["agentSlug"]?.trim() ?? "",
  };
}

function storeKeyFromContext(context: { meta?: Record<string, string> } | undefined): string | undefined {
  return buildSandboxStoreKey(
    context?.meta?.["userId"],
    sandboxConversationIdFromMeta(context?.meta),
    context?.meta?.["agentSlug"],
  );
}

/** run-deadline.ts DEFAULT_MAX_RUN_MS. */
const LONGEST_RUN_MS = 3 * 60 * 60_000;
/**
 * The shortest life of a conversation's sandbox: a little over the longest run. A claim and its signed list are never changed once made, so they last this
 * long from the start; a sandbox nobody uses goes after its idle timeout.
 */
const CONVERSATION_SANDBOX_MS = LONGEST_RUN_MS + 30 * 60_000;
/** The longest life of a conversation's sandbox, and the longest time unused a run can ask for (a repo profile's own idle time is its admin's choice). */
const LONGEST_SANDBOX_MS = 24 * 60 * 60_000;
const LONGEST_IDLE_MS = 3 * 60 * 60_000;

const EXPERIMENT_IDLE_SLACK_MS = 20 * 60_000;
const EXPERIMENT_IDLE_FLOOR_MS = 30 * 60_000;

export function experimentIdleTimeoutMs(ctx: ToolExecutionContext): number | undefined {
  const raw = ctx.meta?.["experimentDeadlineAt"];
  if (!raw) return undefined;
  const deadlineMs = Date.parse(raw);
  if (!Number.isFinite(deadlineMs)) return undefined;
  const wantedMs = deadlineMs - Date.now() + EXPERIMENT_IDLE_SLACK_MS;
  return Math.min(LONGEST_IDLE_MS, Math.max(EXPERIMENT_IDLE_FLOOR_MS, wantedMs));
}

function idleTimeoutForSessionCreation(
  context: ToolExecutionContext,
  explicitIdleTimeoutMs: number | undefined,
  fallbackIdleTimeoutMs: number,
): number {
  if (explicitIdleTimeoutMs !== undefined) return Math.min(explicitIdleTimeoutMs, LONGEST_IDLE_MS);
  const experimentIdleMs = experimentIdleTimeoutMs(context);
  if (experimentIdleMs !== undefined) {
    sandboxLog.info(
      `[sandbox] applying experiment idle timeout default: ${Math.ceil(experimentIdleMs / 60_000)} min`,
      { experimentIdleTimeoutMs: experimentIdleMs },
    );
    return experimentIdleMs;
  }
  return fallbackIdleTimeoutMs;
}

const AUTH_URL_DEFAULT = "http://xyne-claw-auth.xyne-apps.svc.cluster.local:3003";

/** POST to the experiment control plane. Best-effort by design: a control-plane
 * outage must never fail the sandbox tool whose real work already succeeded.
 * No-ops when the run isn't an experiment. */
async function postToExperiment(
  context: ToolExecutionContext,
  suffix: string,
  payload: Record<string, unknown>,
  logContext: Record<string, unknown>,
): Promise<void> {
  const experimentId = context.meta?.["experimentId"]?.trim();
  if (!experimentId) return;

  const authUrl = (
    context.config["XYNE_CLAW_AUTH_URL"] ??
    process.env["XYNE_CLAW_AUTH_URL"] ??
    AUTH_URL_DEFAULT
  ).replace(/\/+$/, "");

  const warn = (error: string) =>
    sandboxLog.warn(`[sandbox] experiment ${suffix} report failed; continuing`, { experimentId, ...logContext, error });

  if (!context.serviceAuth) {
    warn("no service signer in the tool context");
    return;
  }

  try {
    const experimentUrl = `${authUrl}/claw/api/v1/internal/experiments/${encodeURIComponent(experimentId)}${suffix}`;
    const response = await serviceFetch(
      authUrl,
      experimentUrl,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...context.serviceAuth("POST", experimentUrl) },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) warn(`HTTP ${response.status}`);
  } catch (err) {
    warn(redactSecrets(err instanceof Error ? err.message : String(err)));
  }
}

/** Persist an experiment's newly-created sandbox id outside the ephemeral claw
 * process, so a later epoch can reuse the sandbox instead of spawning another. */
async function reportExperimentSandboxCreated(
  context: ToolExecutionContext,
  session: Session,
  template: string,
): Promise<void> {
  const epoch = context.meta?.["experimentEpoch"]?.trim() || "unknown";
  await postToExperiment(
    context,
    "/sandbox-note",
    { note: `sandboxId=${session.id} template=${template} createdAtEpoch=${epoch}` },
    { sandboxId: session.id },
  );
}

/** Register files that actually reached the thread. The control plane gates
 * `proved` on this list — proof left inside a sandbox dies with the sandbox. */
async function reportExperimentDelivery(
  context: ToolExecutionContext,
  filenames: string[],
): Promise<void> {
  if (filenames.length === 0) return;
  await postToExperiment(context, "/delivered", { filenames }, { filenames: filenames.length });
}

function rememberSession(
  storeKey: string | undefined,
  session: Session,
  template?: string,
  owner?: SessionOwner,
  profile?: string,
  scope?: SandboxScope,
  createdAt = Date.now(),
): void {
  if (scope) SESSION_SCOPE.set(session.id, scope);
  if (storeKey && scope?.canPush !== false) storeKey = pushSlot(storeKey);
  if (storeKey) SESSION_STORE.set(storeKey, session);
  SESSION_STORE.set(session.id, session);
  if (storeKey) SESSION_CREATED_AT.set(storeKey, createdAt);
  SESSION_CREATED_AT.set(session.id, createdAt);
  if (owner) {
    if (storeKey) SESSION_OWNER.set(storeKey, owner);
    SESSION_OWNER.set(session.id, owner);
  }
  if (template) {
    if (storeKey) SESSION_TEMPLATE.set(storeKey, template);
    SESSION_TEMPLATE.set(session.id, template);
  }
  // remember which profile this sandbox was made for. By sandbox id only: the profile belongs
  // to the sandbox, not to the chat, and a chat can later be pointed at another sandbox
  if (profile) SESSION_PROFILE.set(session.id, profile);
}

/** The profile key a cached session was created for; undefined when it has none. */
function sessionProfile(session: Session): string | undefined {
  return SESSION_PROFILE.get(session.id);
}

/** What to do about a refused list, for the agent to pass on; "" when the refusal says enough. */
function refusalHint(profileKey: string, config: RepoSetupConfig, template: string, refusal: string): string {
  const builtIn = isBuiltInProfile(config);
  const own = builtIn ? builtInTemplate(profileKey) : undefined;
  if (own && !isSameTemplateFamily(template, own)) {
    return `This organization's edit of the built-in profile "${profileKey}" uses template "${template}", but a built-in profile only gets a sandbox on its own, "${own}". An admin has to change the template back, or reset the profile.`;
  }
  if (refusal.includes("template-disk") && builtIn) {
    return `The built-in profile "${profileKey}" shares its template with another one whose repositories aren't on its list, so it gets no sandbox. An org's edit doesn't change that; use another profile.`;
  }
  return getsSandbox(config) ? "" : CUSTOM_PROFILE_NOTE;
}

/**
 * createSession options that request and attach the signed git scope for `profileKey`. The vault
 * signs it; the runtime asks the data plane, for the current run. `config` is the profile as the
 * run loaded it. `scope` is what the list allows, set once it is signed.
 *
 * No repository is ever sent: the vault signs the org's record of the profile, and refuses a
 * profile that has none. A built-in the org edited is still a built-in
 * (isBuiltInProfile): nothing of the edit is sent. A shared read-only sandbox needs a built-in too.
 */
function gitScopeOptions(context: ToolExecutionContext, profileKey: string, config: RepoSetupConfig, use: { sharedSandbox?: true } = {}) {
  // A shared read-only sandbox's list (every repo of that sandbox) is asked for only by the code
  // that claims the shared sandbox itself (resolveSbxGit). Any other path that ends up here with
  // that profile is refused, whatever led it here.
  if (isSharedSandboxProfileKey(profileKey) && !use.sharedSandbox) throw new Error(sharedSandboxProfileError(profileKey).replace(/^Error: /, ""));
  const scope: SandboxScope = { canPush: true, limited: false };
  return {
    scope,
    // kata-sdk calls this hook right before it creates the claim; if it throws, no claim is made
    gitScope: async (claim: GitScopeClaim): Promise<string> => {
      const { token, push } = await requestGitScope(
        context.sealForClaim,
        {
          profileKey,
          ns: claim.namespace,
          claim: claim.claimName,
          tpl: claim.template,
          // whole unix seconds; kata-sdk gives the claim's exact end time: round up, so the
          // list never ends before the sandbox does
          exp: Math.ceil(claim.endTime.getTime() / 1000),
        },
        (refusal) => refusalHint(profileKey, config, claim.template, refusal),
      );
      const read = readUnverifiedGitScope(token);
      const repos = read.ok ? read.payload.repos : [];
      scope.canPush = !read.ok || repos.some((entry) => entry.access === "rw");
      // a shared sandbox only fetches, whatever the run may do
      if (use.sharedSandbox) return token;
      context.push?.note(push);
      scope.limited = !push.mayPush && repos.length > 0;
      return token;
    },
  };
}

/** The longest a repository's sandbox takes to answer after its claim was made. */
const READY_WITHIN_MS = 10 * 60_000;
/** Sandboxes taken up from another process that haven't answered here yet, by id: whether each does in time. */
const TAKEN_UP = new Map<string, { answers: Promise<boolean>; young: boolean }>();

/** Whether a sandbox can be used. One that was taken up is waited for first: it may still be starting. */
const answersNow = async (session: Session): Promise<boolean> => (await TAKEN_UP.get(session.id)?.answers) ?? true;

const FINDING_SANDBOXES = new Map<string, Promise<void>>();
/** On the claim of a sandbox that is fetch only because of who started the run (SandboxScope.limited). */
const LIMITED_LABEL = "xyne.ai/sandbox-limited";

/**
 * The owner on the claims of a run's sandboxes: who shares a sandbox inside one process
 * (isSessionOwnedByContext), so the conversation and agent, and the person for an agent that keeps
 * people apart. Undefined for a run without a person or a conversation.
 */
function claimOwner(context: Pick<SandboxRun, "meta">): string | undefined {
  const owner = ownerFromContext(context);
  if (!owner) return undefined;
  const person = PER_USER_SESSION_AGENTS.has(owner.agentSlug) ? owner.userId : "";
  return createHash("sha256").update(JSON.stringify([owner.conversationId, owner.agentSlug, person])).digest("hex").slice(0, 40);
}

/** createSession options for a conversation's sandbox: the lifetime it gets, and the owner it is found again by. */
function conversationSandbox(context: ToolExecutionContext, askedMs: number | undefined, scope?: SandboxScope): Pick<CreateSessionOptions, "timeoutMs" | "owner" | "labels"> {
  const owner = claimOwner(context);
  return {
    timeoutMs: Math.min(Math.max(askedMs ?? 0, CONVERSATION_SANDBOX_MS), LONGEST_SANDBOX_MS),
    ...(owner ? { owner, labels: (): Record<string, string> => (scope?.limited ? { [LIMITED_LABEL]: "true" } : {}) } : {}),
  };
}

/**
 * Take up the sandboxes another process made for this run's conversation and agent, as after a
 * deploy. Their profile and what their git list allows are read from the list on the claim. A thread
 * that uses a sandbox already keeps that one: the others are then only reached by their id.
 */
async function findThreadSandboxes(run: SandboxRun): Promise<void> {
  const { config, signSandboxCall } = run;
  const owner = claimOwner(run);
  if (!owner || !config?.["KATA_ROUTER_URL"]) return;
  const under = FINDING_SANDBOXES.get(owner);
  if (under) return under;
  const finding = (async () => {
    const found = await makeClient({ config, ...(signSandboxCall ? { signSandboxCall } : {}) }).findSessions(owner);
    // oldest first: the newest one ends up as the thread's own
    const storeKey = storeKeyFromContext(run);
    const inUse = storeKey !== undefined && (SESSION_STORE.has(storeKey) || SESSION_STORE.has(pushSlot(storeKey)));
    for (const { session, template, gitScope, labels, createdAt } of found) {
      const list = gitScope === undefined ? undefined : readUnverifiedGitScope(gitScope);
      const scope: SandboxScope = !list
        ? NO_LIST
        : { canPush: !list.ok || list.payload.repos.some((entry) => entry.access === "rw"), limited: labels[LIMITED_LABEL] === "true" };
      rememberSession(inUse ? undefined : storeKey, session, template, ownerFromContext(run), list?.ok ? list.payload.profile : undefined, scope, createdAt);
      const startsWithinMs = createdAt + READY_WITHIN_MS - Date.now();
      const answers = session.waitUntilReady(Math.max(startsWithinMs, 15_000)).then(() => {
        TAKEN_UP.delete(session.id);
        return true;
      }, () => false);
      TAKEN_UP.set(session.id, { answers, young: startsWithinMs > 0 });
      sandboxLog.info(`[sandbox] took up sandbox ${session.id} again`);
    }
  })();
  FINDING_SANDBOXES.set(owner, finding);
  try {
    await finding;
  } finally {
    FINDING_SANDBOXES.delete(owner);
  }
}

const IDLE_SWEEP_EVERY_MS = 5 * 60_000;

/** Now and every few minutes, delete the conversation sandboxes nobody uses that no process looks after any more. */
export function startIdleSandboxSweep(signSandboxCall: SandboxCallSigner): void {
  const { KATA_ROUTER_URL, KATA_NAMESPACE } = process.env;
  if (!KATA_ROUTER_URL) return;
  const config = { KATA_ROUTER_URL, KATA_NAMESPACE: KATA_NAMESPACE ?? "" };
  const sweep = async (): Promise<void> => {
    try {
      const removed = await makeClient({ config, signSandboxCall }).removeIdleSessions();
      if (removed.length > 0) sandboxLog.info(`[sandbox] removed unused sandboxes: ${removed.join(", ")}`);
    } catch (err) {
      sandboxLog.warn(`[sandbox] could not look for unused sandboxes: ${sandboxErr(err)}`);
    }
    setTimeout(() => void sweep(), IDLE_SWEEP_EVERY_MS).unref();
  };
  void sweep();
}

/** The sandbox with this id, when this process has it or another one made it for this run's conversation. */
async function sessionById(sessionId: string, context: ToolExecutionContext): Promise<Session | undefined> {
  if (!SESSION_STORE.has(sessionId)) {
    await findThreadSandboxes(context).catch((err: unknown) => {
      sandboxLog.warn(`[sandbox] could not look for sandbox ${sessionId}: ${sandboxErr(err)}`);
      throw new Error(`Sandbox ${sessionId} couldn't be looked up just now. It may still be there: try once more.`);
    });
  }
  return SESSION_STORE.get(sessionId);
}

const WORK_LOST =
  "Everything in it that wasn't pushed is lost: uncommitted changes, unpushed commits, files and running jobs. Don't continue as if they were there: redo what is missing, and tell the user if work was lost.";
const NEW_SANDBOX = "Call sandbox-repo-setup (or sandbox-create) for a new one.";
const sessionGone = (sessionId: string): string => `Error: Session ${sessionId} not found. If it was your sandbox, it is gone. ${WORK_LOST} ${NEW_SANDBOX}`;
const sessionDied = (sessionId: string): string => `Error: Session ${sessionId} died (sandbox pod replaced). ${WORK_LOST} ${NEW_SANDBOX}`;
/** What is said of the thread's sandbox that doesn't answer; one that never started had nothing in it to lose. */
const goneNote = (session: Session): string =>
  TAKEN_UP.get(session.id)?.young
    ? `The conversation's previous sandbox ${session.id} didn't start in time.`
    : `The conversation's previous sandbox ${session.id} is gone. ${WORK_LOST}`;

function isSessionOwnedByContext(session: Session, lookupKey: string | undefined, context: { meta?: Record<string, string> } | undefined): boolean {
  // A shared read-only session (sbx-git) is for any conversation of its org.
  const sharedWith = SHARED_SESSIONS.get(session.id);
  if (sharedWith !== undefined) return sharedWith === context?.meta?.["orgId"]?.trim();
  const owner =
    (lookupKey ? SESSION_OWNER.get(lookupKey) : undefined) ??
    SESSION_OWNER.get(session.id);
  const caller = ownerFromContext(context);
  if (!owner || !caller) return false;
  // Match the SAME identity buildSandboxStoreKey uses, or the two disagree.
  // That key deliberately EXCLUDES userId (a thread's sandbox is shared by every
  // user in that thread for the same agent), so comparing userId here locked out
  // every participant except whoever happened to create the session: the lookup
  // hands you a thread-shared session and this check then refuses it.
  // Observed 2026-08-25 on credit-doctor — a second user in the thread could not
  // run, destroy, or recreate the sandbox; every recovery path returned
  // "not authorized for this user/conversation", including sandbox-destroy, so
  // the thread could not be unwedged by anyone but the original caller.
  // userId is part of the identity only for PER_USER_SESSION_AGENTS, which are
  // exactly the agents whose store key folds userId in.
  const perUserAgent = !!caller.agentSlug && PER_USER_SESSION_AGENTS.has(caller.agentSlug);
  if (perUserAgent && owner.userId !== caller.userId) return false;
  return owner.conversationId === caller.conversationId &&
    owner.agentSlug === caller.agentSlug;
}

function unauthorizedSessionMessage(sessionId: string): string {
  return `Error: Session ${sessionId} is not authorized for this user/conversation.`;
}

/**
 * Why this run can't use a sandbox it found, or null: it belongs to another conversation, or it can
 * push and the run may not.
 */
async function sessionProblem(session: Session, lookupKey: string | undefined, context: ToolExecutionContext): Promise<string | null> {
  if (!isSessionOwnedByContext(session, lookupKey, context)) return unauthorizedSessionMessage(session.id);
  if (!(await answersNow(session))) {
    const note = goneNote(session);
    evictSession(session);
    return `Error: ${note} ${NEW_SANDBOX}`;
  }
  if (SESSION_SCOPE.get(session.id)?.canPush === false) return null;
  const answer = await mayPush(context);
  if (answer.mayPush) return null;
  return `Error: Session ${session.id} is a sandbox that can push, and this run only fetches. ${whyNoPush(answer)} Call sandbox-repo-setup (or sandbox-create) without a session id for a fetch-only sandbox of your own.`;
}

function isFreshSession(session: Session, storeKey?: string): boolean {
  const t = (storeKey ? SESSION_CREATED_AT.get(storeKey) : undefined) ??
            SESSION_CREATED_AT.get(session.id);
  if (!t) return false;
  return Date.now() - t < SESSION_FRESH_WINDOW_MS;
}

function evictSession(session: Session, storeKey?: string): void {
  // the key may hold another of the thread's sandboxes, which stays
  if (storeKey && SESSION_STORE.get(storeKey) === session) {
    SESSION_STORE.delete(storeKey);
    SESSION_CREATED_AT.delete(storeKey);
    SESSION_OWNER.delete(storeKey);
    SESSION_TEMPLATE.delete(storeKey);
  }
  SESSION_STORE.delete(session.id);
  SESSION_CREATED_AT.delete(session.id);
  SESSION_OWNER.delete(session.id);
  SESSION_TEMPLATE.delete(session.id);
  SESSION_PROFILE.delete(session.id);
  SESSION_SCOPE.delete(session.id);
  TAKEN_UP.delete(session.id);
  forgetSharedSandboxSession(session.id);
  for (const [k, v] of SESSION_STORE.entries()) {
    if (v === session) {
      SESSION_STORE.delete(k);
      SESSION_CREATED_AT.delete(k);
      SESSION_OWNER.delete(k);
      SESSION_TEMPLATE.delete(k);
    }
  }
}

// Probe a session for liveness. Two safeguards against false-positive
// "dead" verdicts that cause claim-creation storms:
//   1. If the session is fresh (< SESSION_FRESH_WINDOW_MS old), skip the
//      probe entirely and assume alive — the pod is still warming up.
//   2. Otherwise retry up to 3× with exponential backoff before
//      declaring dead. A single transient sandbox-router blip or
//      network glitch shouldn't trigger eviction.
async function probeSession(session: Session, storeKey?: string): Promise<boolean> {
  if (!(await answersNow(session))) return false;
  if (isFreshSession(session, storeKey)) return true;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await session.commands.run("true", 5_000);
      return true;
    } catch (err) {
      if (!isStaleSessionError(err)) return true;          // non-stale error: don't evict
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1_000 * attempt));
    }
  }
  // 3 stale errors in a row; treat as dead.
  return false;
}

/** The sandbox this run uses in its thread: one that can push only when `run` may. */
export async function getSandboxSession(storeKey: string, run: SandboxRun): Promise<Session | undefined> {
  const session = SESSION_STORE.get(await threadSlot(storeKey, run));
  if (session) await answersNow(session);
  return session;
}

export { probeSession };

export interface HealthCheck {
  cmd: string;
  // "all-healthy" — every line of `cmd`'s stdout starts with "Up" or
  //   contains "healthy" (docker ps style; legacy kata path).
  // "all-up"      — `cmd` outputs the literal string "all-up" on stdout
  //   when ports are bound; otherwise prints `MISSING:<port>` lines
  //   (Nix process-compose path; agent-workspace).
  successCondition: "all-healthy" | "all-up";
  intervalMs: number;
  timeoutMs: number;
}

export type SetupStep =
  | { type: "install"; packages: string[]; cmd?: string }
  // services/devserver: if `markerPath` is set and the file exists in the
  // sandbox, the launch is skipped (the prebake already started this).
  // healthCheck still runs so the caller knows the dependency is ready.
  | { type: "services"; cmd: string; healthCheck?: HealthCheck; markerPath?: string }
  | { type: "devserver"; name: string; cmd: string; cwd: string; markerPath?: string }
  | { type: "run"; label: string; cmd: string; cwd?: string; timeoutMs?: number; runOnReuse?: boolean };

type ReuseStepSession = {
  commands: {
    runDetached(cmd: string): Promise<string>;
    pollJob(jobId: string): Promise<{ done: boolean; exitCode: number | null; stdout?: string | null; stderr?: string | null }>;
  };
};

const STEP_OUTPUT_TAIL_LINES = 20;

export function stepOutputTail(stdout: string | null | undefined): string | null {
  const output = redactSecrets(stdout ?? "").trim();
  return output ? output.split("\n").slice(-STEP_OUTPUT_TAIL_LINES).join("\n") : null;
}

export async function runReuseSteps(
  session: ReuseStepSession,
  steps: readonly SetupStep[],
  workDir: string,
  log: string[],
  pollIntervalMs = 2_000,
): Promise<void> {
  for (const step of steps) {
    if (step.type !== "run" || step.runOnReuse !== true) continue;
    log.push(`Running on reuse: ${step.label}...`);
    try {
      const jobId = await session.commands.runDetached(`cd ${step.cwd || workDir} && ${step.cmd}`);
      const timeoutMs = step.timeoutMs || 5 * 60_000;
      const deadline = Date.now() + timeoutMs;
      let finished = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));
        const status = await session.commands.pollJob(jobId);
        if (!status.done) continue;
        finished = true;
        if (status.exitCode !== null && status.exitCode !== 0) {
          log.push(`${step.label}: WARN failed on reuse (exit ${status.exitCode}): ${redactSecrets(status.stderr ?? "")}`);
        } else {
          log.push(`${step.label} done.`);
        }
        const tail = stepOutputTail(status.stdout);
        if (tail) log.push(tail);
        break;
      }
      if (!finished) log.push(`${step.label}: WARN still running after ${timeoutMs / 1000}s on reuse; continuing.`);
    } catch (err) {
      log.push(`${step.label}: WARN ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
    }
  }
}

export const SANDBOX_READY_FILE = "$HOME/.sandbox-ready";

export function shSingleQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildSetupOrchestratorScript(config: RepoSetupConfig): string {
  const lines: string[] = [];
  lines.push("#!/usr/bin/env bash");
  lines.push(`READY_FILE="${SANDBOX_READY_FILE}"`);
  lines.push(`echo syncing > "$READY_FILE"`);
  lines.push("fail() {");
  lines.push(`  printf 'failed:%s\\n' "$1" > "$READY_FILE"`);
  lines.push("  exit 0");
  lines.push("}");

  // A template without the repository on its disk prebakes nothing, so there is nothing to wait for.
  if (!config.skipBakedCloneWait) {
    lines.push("PREBAKE_DEADLINE=$(( $(date +%s) + 2700 ))");
    lines.push("PREBAKE_START=$(date +%s)");
    lines.push("FATAL_GRACE=90");
    lines.push("CRASH_GRACE=480");
    lines.push("PREBAKE_DONE=0");
    lines.push(`while [ "$(date +%s)" -lt "$PREBAKE_DEADLINE" ]; do`);
    lines.push("  if [ -f /tmp/prebake-done ]; then PREBAKE_DONE=1; break; fi");
    lines.push("  WAITED=$(( $(date +%s) - PREBAKE_START ))");
    lines.push(`  if [ "$WAITED" -gt "$FATAL_GRACE" ] && [ "$WAITED" -le "$CRASH_GRACE" ]; then`);
    lines.push(`    FATAL=$(grep -iE 'Config validation error|must not be the published|is required' /tmp/prebake-backend-dev.log 2>/dev/null | tail -4)`);
    lines.push(`    if [ -n "$FATAL" ]; then fail "$FATAL"; fi`);
    lines.push("  fi");
    lines.push(`  if [ "$WAITED" -gt "$CRASH_GRACE" ]; then`);
    lines.push("    if ! nc -z 127.0.0.1 3001 >/dev/null 2>&1; then");
    lines.push(`      CRASH=$(grep -iE 'Config validation error|is required|Error:|Cannot find|is not a function|EADDRINUSE' /tmp/prebake-backend-dev.log 2>/dev/null | tail -6)`);
    lines.push(`      if [ -n "$CRASH" ]; then fail "$CRASH"; fi`);
    lines.push("    fi");
    lines.push("  fi");
    lines.push("  sleep 5");
    lines.push("done");
  }

  let stepIndex = 0;
  for (const step of config.steps) {
    stepIndex += 1;
    const logFile = `/tmp/setup-step-${stepIndex}.log`;
    if (step.type === "install") {
      let pkgIndex = 0;
      for (const pkg of step.packages) {
        pkgIndex += 1;
        const installLog = `/tmp/setup-install-${stepIndex}-${pkgIndex}.log`;
        const inner = step.cmd
          ? step.cmd
          : `cd ${config.workDir}/${pkg} && npm ci --prefer-offline --no-audit --no-fund --no-progress --loglevel=error`;
        lines.push(`if ! bash -c ${shSingleQuote(inner)} > ${installLog} 2>&1; then`);
        lines.push(`  fail "install ${pkg}: $(tail -20 ${installLog})"`);
        lines.push("fi");
      }
    } else if (step.type === "services") {
      const servicesLog = `/tmp/services.log`;
      if (step.markerPath) {
        lines.push(`if [ -f ${shSingleQuote(step.markerPath)} ]; then`);
        lines.push(`  :`);
        lines.push("else");
        lines.push(`  setsid bash -c ${shSingleQuote(step.cmd)} < /dev/null > ${servicesLog} 2>&1 &`);
        lines.push("fi");
      } else {
        lines.push(`setsid bash -c ${shSingleQuote(step.cmd)} < /dev/null > ${servicesLog} 2>&1 &`);
      }
      if (step.healthCheck) {
        const timeoutSec = Math.ceil(step.healthCheck.timeoutMs / 1000);
        const intervalSec = Math.max(1, Math.ceil(step.healthCheck.intervalMs / 1000));
        lines.push(`HC_DEADLINE=$(( $(date +%s) + ${timeoutSec} ))`);
        lines.push("HC_OK=0");
        lines.push(`while [ "$(date +%s)" -lt "$HC_DEADLINE" ]; do`);
        lines.push(`  sleep ${intervalSec}`);
        lines.push(`  HC_OUT=$(bash -c ${shSingleQuote(step.healthCheck.cmd)} 2>/dev/null)`);
        if (step.healthCheck.successCondition === "all-up") {
          lines.push(`  if [ "$HC_OUT" = "all-up" ]; then HC_OK=1; break; fi`);
        } else {
          lines.push(`  if [ -n "$HC_OUT" ] && [ -z "$(printf '%s\\n' "$HC_OUT" | grep -vE '^Up|healthy')" ]; then HC_OK=1; break; fi`);
        }
        lines.push("done");
      }
    } else if (step.type === "devserver") {
      const devLog = `/tmp/${step.name}.log`;
      const inner = `cd ${step.cwd} && ${step.cmd}`;
      if (step.markerPath) {
        lines.push(`if [ -f ${shSingleQuote(step.markerPath)} ]; then`);
        lines.push(`  :`);
        lines.push("else");
        lines.push(`  setsid bash -c ${shSingleQuote(inner)} < /dev/null > ${devLog} 2>&1 &`);
        lines.push("fi");
      } else {
        lines.push(`setsid bash -c ${shSingleQuote(inner)} < /dev/null > ${devLog} 2>&1 &`);
      }
    } else if (step.type === "run") {
      const cwd = step.cwd || config.workDir;
      const inner = `cd ${cwd} && ${step.cmd}`;
      lines.push(`if ! bash -c ${shSingleQuote(inner)} > ${logFile} 2>&1; then`);
      lines.push(`  fail "${step.label}: $(tail -20 ${logFile})"`);
      lines.push("fi");
    }
  }

  lines.push(`echo ready > "$READY_FILE"`);
  return lines.join("\n");
}

type SandboxReadySession = {
  commands: { run(cmd: string, timeoutMs?: number): Promise<{ stdout?: string | null }> };
};

export async function waitForSandboxReady(
  session: SandboxReadySession,
  timeoutMs = 10 * 60_000,
): Promise<{ ready: true }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let state = "";
    try {
      const probe = await session.commands.run(`cat "${SANDBOX_READY_FILE}" 2>/dev/null`, 5_000);
      state = (probe.stdout ?? "").trim();
    } catch {
      state = "";
    }
    if (state === "ready") return { ready: true };
    if (state.startsWith("failed:")) {
      throw new Error(`sandbox setup failed: ${redactSecrets(state.slice("failed:".length).trim())}`);
    }
    await new Promise((r) => setTimeout(r, 3_000));
  }
  throw new Error(`sandbox was not ready within ${Math.round(timeoutMs / 1000)}s (status: ${SANDBOX_READY_FILE})`);
}

// Auxiliary repos baked into a sandbox template alongside the primary
// repo. Each entry's branch is independently overridable at claim time
// via the tool's `auxBranches` input. Currently used by the hyperswitch
// template (primary: hyperswitch; aux: prism, control-center, web).
export interface AuxRepo {
  name: string;          // stable key the agent references (e.g. "prism")
  url: string;           // origin URL (for reference; clones live in the image)
  defaultBranch: string;
  workDir: string;       // path inside the pod
}

export interface RepoSetupConfig {
  slug: string;
  name: string;
  description: string;
  /** Omit for a no-repo profile (e.g. "Browser (no repo)"): no clone happens,
   *  the sandbox is just provisioned on `template`. */
  repoUrl?: string;
  /** A built-in's branches a sandbox may push, by repo: { "github.com/acme/app": ["dev", "fix/*"] }. For that repo they replace
   *  the default, which is the conversation's claw/<tag>/* only. Never main, master or the default branch. git-gateway enforces it (git-scope/push-branches.ts). */
  pushBranches?: Record<string, string[]>;
  defaultBranch: string;
  cloneDepth?: number;
  cloneTimeoutMs?: number;
  workDir: string;
  template: string;
  sessionTimeoutMs?: number;
  idleTimeoutMs?: number;
  readyTimeoutMs?: number;
  /** Session lifetime for an ON-DEMAND write sandbox (sandbox-repo-setup
   *  write:true), when longer than CONVERSATION_SANDBOX_MS. What keeps few
   *  golden-snapshot clones of a hot repo alive is writeIdleTimeoutMs. Falls back
   *  to sessionTimeoutMs when unset. */
  writeSessionTimeoutMs?: number;
  /** Idle timeout for an ON-DEMAND write sandbox — it's destroyed after this
   *  much inactivity (e.g. xyne-spaces = 10 min), independent of the hard
   *  writeSessionTimeoutMs cap. Falls back to idleTimeoutMs when unset, so other
   *  repos are unchanged. */
  writeIdleTimeoutMs?: number;
  /** READ-FIRST: when true, sandbox-repo-setup DEFAULTS every interactive run
   *  to the read-only sbx-git sandbox (no snapshot clone), and only claims a
   *  writable golden dev sandbox on explicit write:true. Opt-in per repo — set
   *  it on hot repos (e.g. xyne-spaces) to eliminate default snapshot clones.
   *  Repos WITHOUT this keep legacy behavior (setup provisions a writable clone
   *  directly). For reads the repo has to be on the list of a shared read-only
   *  sandbox's profile ("sbx-git" or "sbx-git-public"); otherwise the read is refused. */
  readFirst?: boolean;
  steps: SetupStep[];
  ports?: Record<string, number>;
  // When the template bakes multiple repos, list the auxiliary ones here.
  // The tool input schema then gains `auxBranches: Record<name, branch>`
  // letting the agent override branches on these repos at claim time.
  auxRepos?: AuxRepo[];
  /** Generic repositories are not baked into their template. Skip the golden
   * clone probe and clone them immediately. */
  skipBakedCloneWait?: boolean;
  /** Set by claw-auth on a workspace's own profile; built-ins have none. */
  workspaceId?: string;
  /** Set by claw-auth on a workspace's own profile the org's admins added at the data plane: it gets a sandbox. */
  listed?: boolean;
}

// every value in single quotes, so nothing a profile holds is read by the sandbox's shell as a command
const quoted = (value: string | number): string => `'${String(value).replace(/'/g, "'\\''")}'`;

/** Whether HEAD at `workDir` is a commit; a clone has one before its files are there. */
const hasCommit = (workDir: string): string => `git --git-dir=${quoted(`${workDir}/.git`)} rev-parse -q --verify 'HEAD^{commit}' >/dev/null 2>&1`;

/** Whether git wrote the index, which a clone does last. A .git that is a file has it elsewhere, and no clone of ours makes one. */
const hasIndex = (workDir: string): string => `{ [ -f ${quoted(`${workDir}/.git`)} ] || [ -e ${quoted(`${workDir}/.git/index`)} ]; }`;

/**
 * Whether `workDir` holds what a clone that was cut off leaves, and not a repository someone began: with
 * no index, either a commit already, or a .git alone that has no branch, no worktree and no tag in a file
 * of its own (a clone packs those it fetches).
 */
const isCutOffClone = (workDir: string): string => {
  const git = quoted(`${workDir}/.git`);
  return (
    `{ [ -d ${git} ] && [ ! -e ${git}/index ] && [ ! -e ${git}/worktrees ] && { ${hasCommit(workDir)} || ` +
    `{ [ "$(ls -A ${quoted(workDir)} 2>/dev/null)" = .git ] && ` +
    `[ -z "$(find ${git}/refs/heads ${git}/refs/tags ${git}/refs/stash -type f 2>/dev/null)" ] && ! grep -qs refs/heads/ ${git}/packed-refs; }; }; }`
  );
};

/**
 * The clone, for a setup that may have been cut off before. A clone that still runs is waited for, and a
 * whole one is kept. The new one is made in a folder beside `workDir` and gets its name when it is whole, unless something is there by then.
 * What a cut-off one left is moved to a folder of its own, never deleted, and that folder is printed
 * ("set aside <folder>"). Where anything else is, git refuses to clone, and it stays as it is.
 */
export function cloneUnlessThereCommand(config: RepoSetupConfig, baseBranch: string): string {
  const { workDir } = config;
  const [dir, plain] = [quoted(workDir), workDir.replace(/\/+$/, "")];
  // a clone that didn't take the lock: the image's own, or one an older runtime started
  const running = `for p in /proc/[0-9]*/cmdline; do case "$(tr '\\0' ' ' 2>/dev/null <"$p")" in git*' clone '*${dir}' '|/*/git' '*'clone '*${dir}' ') exit 0;; esac; done; exit 1`;
  const setAside = `aside=$(mktemp -d ${quoted(`${plain}.unfinished-XXXXXX`)}) && mv -- ${quoted(plain)} "$aside"/ && echo "set aside $aside" && echo "set aside $aside" >&2`;
  const fresh = quoted(`${plain}.cloning`);
  // git inherits the lock, so it is held as long as the clone runs, and .cloning is always this command's own
  return (
    `exec 9>/tmp/claw-clone.lock && flock 9 && while (${running}) 2>/dev/null; do sleep 1; done; ` +
    `if ${hasCommit(workDir)} && ${hasIndex(workDir)}; then exit 0; fi; ` +
    `if ${isCutOffClone(workDir)}; then ${setAside} || exit; fi; ` +
    // an empty folder that can't be removed, such as a mount, is cloned into as it is
    `if [ ! -e ${quoted(plain)} ] || rmdir -- ${quoted(plain)} 2>/dev/null; then ` +
    `rm -rf -- ${fresh} && ${buildRepoCloneCommand({ ...config, workDir: `${plain}.cloning` }, baseBranch)} && mv -T -- ${fresh} ${quoted(plain)}; ` +
    `else ${buildRepoCloneCommand(config, baseBranch)}; fi`
  );
}

export function buildRepoCloneCommand(
  config: RepoSetupConfig,
  baseBranch: string,
): string {
  if (!config.repoUrl) {
    throw new Error("Repository URL is required for clone");
  }

  // "--" before the address, so git never reads the address as one of its options
  return [
    "git clone",
    config.cloneDepth ? `--depth ${quoted(config.cloneDepth)}` : "",
    `--branch ${quoted(baseBranch)}`,
    "--",
    // without any login: a profile's address is plain text, a credential in it must not reach the sandbox
    quoted(cleanRepoAddress(config.repoUrl)),
    quoted(config.workDir),
  ]
    .filter(Boolean)
    .join(" ");
}

export const SANDBOX_CONFIG_SCHEMA = {
  KATA_ROUTER_URL: {
    label: "Kata Router URL",
    default: "",
    required: true as const,
    placeholder: "http://sandbox-router-svc.xyne-apps.svc.cluster.local:8080",
  },
  KATA_NAMESPACE: {
    label: "Kata Namespace",
    default: "xyne-apps",
    required: true as const,
    placeholder: "xyne-apps",
  },
  KATA_TEMPLATE: {
    label: "Kata Sandbox Template",
    // Unchanged default. Browser work routes to `agent-workspace-browser-template`
    // (via the "Browser (no repo)" pin); repo work routes to a repo template (via
    // the pin). See pinnedTemplateForContext + repo-configs.ts.
    default: "kata-workspace-template",
    required: false as const,
    placeholder: "kata-workspace-template",
  },
};

function makeClient(context: Pick<ToolExecutionContext, "config" | "signSandboxCall">, templateOverride?: string): KataClient {
  const { config, signSandboxCall } = context;
  const routerUrl = config["KATA_ROUTER_URL"];
  if (!routerUrl) throw new Error("KATA_ROUTER_URL is required");
  if (!signSandboxCall) throw new Error("signSandboxCall is required");
  // Precedence: explicit override (e.g. a UI-pinned repo's template) >
  // agent-config KATA_TEMPLATE > the previous default. Browser/repo sandboxes
  // come through the pin (templateOverride).
  const template = templateOverride || config["KATA_TEMPLATE"] || "kata-workspace-template";
  return new KataClient({
    routerUrl,
    namespace: config["KATA_NAMESPACE"] || "xyne-apps",
    template,
    // a template without code clones no snapshot, so its sandboxes needn't be spaced
    ...(isNoCodeTemplate(template) ? { minCreateSpacingMs: 0 } : {}),
    signCall: signSandboxCall,
  });
}

/**
 * When an agent has a sandbox pinned in the UI (agent.config.sandboxRepo →
 * context.meta.sandboxRepo), EVERY auto-provisioned sandbox must use that repo's
 * template — never the legacy kata image and never an LLM-chosen override. This
 * makes `sandbox-create` / `sandbox-run` one-shot behave like `sandbox-repo-setup`
 * w.r.t. template selection. Returns the pinned repo's template, or undefined
 * when no pin is set (callers then fall back to an explicit param / the default).
 */
async function pinnedTemplateForContext(context: ToolExecutionContext): Promise<string | undefined> {
  const pinnedRepo = context.meta?.["sandboxRepo"]?.trim();
  if (!pinnedRepo) return undefined;
  return (await runRepoConfigs(context))[pinnedRepo]?.template;
}

/**
 * The profile a sandbox is being created for, which is the profile its signed repo list is
 * asked for: the repo-matched profile, else the pinned one when it is a known profile.
 * Undefined means no profile (a plain sandbox, no list). This only reads the pin; how the
 * template is chosen (pinnedTemplateForContext, above) is not touched.
 */
async function profileKeyForSandbox(byRepo: { key: string } | undefined, context: ToolExecutionContext): Promise<string | undefined> {
  if (byRepo) return byRepo.key;
  const pinnedRepo = context.meta?.["sandboxRepo"]?.trim();
  if (!pinnedRepo) return undefined;
  return (await runRepoConfigs(context))[pinnedRepo]?.template ? pinnedRepo : undefined;
}

/** The profiles this run may use: built-ins plus its workspace's own. */
async function runRepoConfigs(context: ToolExecutionContext | undefined) {
  const workspaceId = context?.meta?.[SDLC_META_KEYS.workspaceId]?.trim() || context?.meta?.["workspaceId"]?.trim();
  const { getRepoConfigsFor } = await import("./repo-config-source.js");
  return getRepoConfigsFor(workspaceId || undefined);
}

/**
 * No profile, no template choice. A sandbox that is not for a profile gets no signed repo list and
 * nobody checks which disk it starts on, so it may only start on a template known to hold no code
 * (NO_CODE_TEMPLATES, the same list the template rule uses). That goes for a template the model
 * names and for the platform's default (KATA_TEMPLATE, which an agent's own config cannot set:
 * platform-config-keys.ts). A template that holds a profile's code is reached through that
 * profile. Returns the refusal, or null when the sandbox may be made.
 */
function templateWithoutProfileError(named: unknown, config: Record<string, string>): string | null {
  const asked = typeof named === "string" ? named.trim() : "";
  const template = asked || config["KATA_TEMPLATE"] || "kata-workspace-template";
  if (isNoCodeTemplate(template)) return null;
  return (
    `Error: A sandbox with no profile can only use a template that holds no code (${NO_CODE_TEMPLATES.join(", ")}), not "${template}". ` +
    `A template is chosen only through the agent's pinned sandbox profile, set by an admin in the agent's settings.`
  );
}

/** The refusal for a shared read-only sandbox's own profile used as the profile of a sandbox on the normal path. */
function sharedSandboxProfileError(profileKey: string): string {
  return `Error: Sandbox profile "${profileKey}" is the repo list of the shared read-only sandbox. It cannot be used for a sandbox of its own; use the profile of the repository you are working on.`;
}

type RepoProfile = { key: string; config: RepoSetupConfig } | { error: string };

/**
 * The agent's sandbox profile: its pin (agent.config.sandboxRepo, set by an operator in the agent
 * UI), and nothing the model passes. A sandbox's signed git list is that profile's, so an agent
 * can only ever work on its own profile's repositories. undefined = the agent has no pin.
 */
async function repoProfileFor(context: ToolExecutionContext): Promise<RepoProfile | undefined> {
  const key = context.meta?.["sandboxRepo"]?.trim();
  if (!key) return undefined;
  // the shared read-only sandbox's own lists are never an agent's profile
  if (isSharedSandboxProfileKey(key)) return { error: sharedSandboxProfileError(key) };
  const config = (await runRepoConfigs(context))[key];
  return config ? { key, config } : { error: `Error: This agent's sandbox profile "${key}" is unknown or disabled, or the profiles could not be loaded just now. Try once more; if it stays, ask an admin to check the agent's sandbox pin.` };
}

/** The refusal when a repository tool is used by an agent with no pinned profile. */
const NO_PIN_ERROR =
  "Error: This agent has no sandbox profile. A writable repository sandbox comes only from the agent's pinned sandbox profile, set by an admin in the agent's settings; without one, pass repoName to read a repository from the shared read-only workspace.";

export const sandboxListProfiles: ToolDefinition = {
  slug: "sandbox-list-profiles",
  name: "Sandbox List Profiles",
  description: "Show this agent's sandbox profile (its pinned repository sandbox). An agent has at most one and cannot choose another.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: { type: "object", properties: {}, required: [] },

  async execute(_params, context) {
    if (!context) return "Error: No execution context available.";
    const pinned = await repoProfileFor(context);
    if (pinned && "error" in pinned) return pinned.error;
    if (!pinned) return JSON.stringify({ profiles: [] });
    const { key, config } = pinned;
    return JSON.stringify({ profiles: [{ key, name: config.name, description: config.description, template: config.template, defaultBranch: config.defaultBranch }] });
  },
};

/**
 * Create a persistent sandbox session. Returns a sessionId for follow-up tool calls.
 */
export const sandboxCreate: ToolDefinition = {
  slug: "sandbox-create",
  name: "Sandbox Create Session",
  description:
    "Create a persistent isolated Kata/QEMU microVM sandbox session for multi-step workflows. " +
    "Provides clean, isolated environment for development tasks. Returns sessionId. " +
    "Use sandbox-run / sandbox-run-detached to execute commands, sandbox-write-file to upload files, " +
    "and sandbox-destroy when done. Pass repoUrl (and profile when it has several, see sandbox-list-profiles) " +
    "to get that repository's sandbox.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      timeoutMs: {
        type: "number",
        description: "Session lifetime in milliseconds before auto-destruction (default and shortest: 12600000 = 3.5 hours; longest: 86400000 = 24 hours; an unused sandbox goes sooner, see idleTimeoutMs)",
      },
      idleTimeoutMs: {
        type: "number",
        description: "Idle timeout in milliseconds — session auto-destroys after this much inactivity (default: 600000 = 10 min; longest: 10800000 = 3 hours)",
      },
      template: {
        type: "string",
        description: "Leave this out. Only the plain template (default: kata-workspace-template) is accepted here; any other name is refused. A repository's sandbox comes from the agent's pinned sandbox profile; for browser automation pin the agent to 'Browser (no repo)'.",
      },
    },
    required: [],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const storeKey = storeKeyFromContext(context);
    if (!storeKey) return "Error: No userId/conversationId in context.";
    const idleTimeoutMs = idleTimeoutForSessionCreation(
      context,
      params["idleTimeoutMs"] as number | undefined,
      10 * 60 * 1000,
    );
    const byRepo = await repoProfileFor(context);
    if (byRepo && "error" in byRepo) return byRepo.error;
    // A repo-matched profile, then a UI-pinned sandbox repo, win over whatever template the LLM passed —
    // a pinned agent must always get its own sandbox, never the legacy kata one.
    const pinnedTemplate = byRepo?.config.template ?? (await pinnedTemplateForContext(context));
    // The profile this sandbox is for (repo match, else the pin). None → a plain
    // sandbox with no git scope.
    const profileKey = await profileKeyForSandbox(byRepo, context);
    if (profileKey !== undefined && isSharedSandboxProfileKey(profileKey)) return sharedSandboxProfileError(profileKey);
    // no profile: only a template that holds no code. The model may name one of those (the
    // docker-dev or the browser one) and gets it; any other name is refused.
    const noProfileTemplate = profileKey === undefined ? templateWithoutProfileError(params["template"], context.config) : null;
    if (noProfileTemplate) return noProfileTemplate;
    const namedTemplate = typeof params["template"] === "string" ? params["template"].trim() : "";
    const requestedTemplate = pinnedTemplate ?? (profileKey === undefined && namedTemplate ? namedTemplate : undefined);
    // ROTATE, exactly as the repo-setup path does. Without this, every
    // sandbox-create on a pinned agent clones the BASE template's single
    // snapshot: pinnedTemplateForContext returns REPO_CONFIGS[repo].template,
    // which is deliberately the base name (ROTATION_SETS is KEYED by it), so
    // skipping rotation concentrates every claim on one GCP snapshot and trips
    // its per-source op-rate limit. Measured 2026-08-25: agent-workspace and
    // xyne-cli both stormed with RESOURCE_OPERATION_RATE_EXCEEDED and ~35
    // Pending pods cluster-wide, while the four a/b/c/d rotation pools sat
    // absorbing nothing. rotateTemplate() returns non-rotated templates
    // unchanged, so this is a no-op for every template without a rotation set.
    const template = requestedTemplate ? rotateTemplate(requestedTemplate) : requestedTemplate;

    const slot = await profileSlot(storeKey, profileKey, context);
    const existing = SESSION_STORE.get(slot);
    let lost: { note?: string } = {};
    if (existing) {
      if (!isSessionOwnedByContext(existing, slot, context)) {
        return "Error: Existing sandbox session is not authorized for this user/conversation.";
      }
      // A sandbox for a profile is reused only by that same profile: its git
      // scope was signed for it. Calls without a profile reuse as before.
      const otherProfile = profileKey !== undefined && sessionProfile(existing) !== profileKey;
      if (!otherProfile && await probeSession(existing, slot)) {
        return JSON.stringify({ sessionId: existing.id, status: "ready", reused: true, ...(await pushNote(SESSION_SCOPE.get(existing.id), context)) });
      }
      if (!otherProfile) lost = { note: goneNote(existing) };
      evictSession(existing, slot);
    }

    try {
      const client = makeClient(context, template);
      const signed = byRepo ? gitScopeOptions(context, byRepo.key, byRepo.config) : undefined;
      const session = await client.createSession({
        ...conversationSandbox(context, params["timeoutMs"] as number | undefined, signed?.scope),
        idleTimeoutMs,
        ...(template ? { template } : {}),
        // a sandbox for a profile asks for the signed list and puts it on the claim.
        // no profile = no list. if none can be signed, createSession throws and no sandbox is made.
        ...(signed ? { gitScope: signed.gitScope } : {}),
      });
      // remember the profile next to the template, so a different profile later gets a new sandbox
      rememberSession(storeKey, session, template, ownerFromContext(context), profileKey, signed?.scope ?? NO_LIST);
      await reportExperimentSandboxCreated(
        context,
        session,
        template ?? context.config["KATA_TEMPLATE"] ?? "kata-workspace-template",
      );
      return JSON.stringify({ sessionId: session.id, status: "ready", ...lost, ...(await pushNote(SESSION_SCOPE.get(session.id), context)) });
    } catch (err) {
      return sandboxErr(err);
    }
  },
};

/** For a sealed call that isn't a command: a file, a job's start or its state. */
const SEALED_CALL_TIMEOUT_MS = 60_000;
const DELIVER_TIMEOUT_MS = 120_000;

/** The longest a sealed call runs (the data plane's MAX_COMMAND_SECONDS). */
const MAX_SEALED_CALL_MS = 290_000;

/** `stopped`: the router ended the call. Without its answer the command may still run. */
const commandTimedOut = (timeoutMs: number, longest: boolean, stopped: boolean): string =>
  `Error: Command exceeded the ${timeoutMs}ms sandbox-run timeout ${stopped ? "and should have been stopped (the sandbox is still alive; check what the command did)" : "and the sandbox did not answer (the command may still be running, or have finished)"}. Do NOT just retry the same command with sandbox-run — it will time out again. Re-run it with sandbox-run-detached and poll with sandbox-poll-job${longest ? " (no timeoutMs is longer than this)" : ", or pass a larger timeoutMs if you are sure it finishes sooner"}. DO NOT attempt to destroy the session.`;

const sealedText = (value: unknown): boolean => typeof value === "string" && refIdOf(value.trim()) !== undefined;

/**
 * Make a call the runtime can't read: `args` holds the model's text as reference markers. The tool
 * runs in the sandbox, whose workspace server replaces the secrets in its result, and the data
 * plane applies the rules on commands and paths.
 */
async function callSealed(
  session: Session,
  context: ToolExecutionContext,
  tool: string,
  args: Record<string, unknown>,
  wantedMs = SEALED_CALL_TIMEOUT_MS,
): Promise<{ text: string; ok: boolean }> {
  if (!context.sealedSandboxCall) return { text: "Error: this run can't make sealed sandbox calls.", ok: false };
  const timeoutMs = Math.min(wantedMs, MAX_SEALED_CALL_MS);
  const done = await context.sealedSandboxCall({
    target: { sandboxId: session.id, namespace: session.namespace, readOnly: READONLY_SESSIONS.has(session.id), shared: SHARED_SESSIONS.has(session.id) },
    tool,
    args,
    timeoutMs,
    send: (call) => session.commands.runSealed(call, timeoutMs),
    sendFile: (call, ms) => session.commands.streamSealed(call, ms),
  });
  if ("timedOut" in done) return { text: tool === "run" ? commandTimedOut(timeoutMs, timeoutMs === MAX_SEALED_CALL_MS, true) : "Error: the sandbox did not answer in time.", ok: false };
  if ("refused" in done) return { text: done.refused, ok: false };
  if (done.image) context.sealedFiles?.images.push(done.image);
  if (done.attachment) context.sealedFiles?.attachments.push(done.attachment);
  return { text: done.text, ok: !done.failed };
}

/** Run `cmd` in `session`, sealed when it is the model's; what the model is told. */
async function runCommand(session: Session, cmd: string, timeoutMs: number, context: ToolExecutionContext, notes: { push?: string; note?: string } = {}): Promise<string> {
  if (!sealedText(cmd)) {
    const { stdout, stderr, exitCode } = await session.commands.run(cmd, timeoutMs);
    return redactAndStringify({ stdout, stderr, exitCode, ...notes });
  }
  const ran = await callSealed(session, context, "run", { command: cmd.trim() }, timeoutMs).catch((err: unknown) => {
    // The router didn't answer in time either: told here, with the limit a sealed call has.
    if (!/aborted due to timeout|operation was aborted/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return { ok: false, text: commandTimedOut(Math.min(timeoutMs, MAX_SEALED_CALL_MS), timeoutMs >= MAX_SEALED_CALL_MS, false) };
  });
  return ran.ok ? [ran.text, ...Object.values(notes).map((note) => `Note: ${note}`)].join("\n\n") : ran.text;
}

/**
 * Run a command in a sandbox. Auto-detects session or runs one-shot.
 */
export const sandboxRun: ToolDefinition = {
  slug: "sandbox-run",
  name: "Sandbox Run Command",
  description:
    "**PREFERRED** for SHORT commands: run shell commands in an isolated Kata/QEMU microVM sandbox. " +
    "Use this instead of bash for better isolation, safety, and clean environment. " +
    "Ideal for greps, file reads/edits, git status/log/diff, and any command that finishes in well under 60s. " +
    "BATCH related steps into ONE call (chain with && or ;) — each call costs a full model round-trip, so " +
    "many single-line calls are the dominant cost of a long sandbox session. " +
    "DO NOT use it for long work — installs (pnpm/npm/yarn add|install), builds, tsc typechecks, and test " +
    "suites routinely exceed the timeout (default 60000ms). This call is SYNCHRONOUS: when the timeout is " +
    "hit the call returns an error, the work is abandoned, and re-running the same command just burns the " +
    "timeout again. For anything that may take more than ~60s use sandbox-run-detached + sandbox-poll-job. " +
    "Auto-detects existing sessions or creates fresh sandboxes as needed. A fresh one-shot sandbox uses the " +
    "repoUrl profile (pass profile when it has several, see sandbox-list-profiles). " +
    "Set waitReady:true to block until background setup (services/dev servers) has finished before running the command.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Optional session ID. If omitted, auto-resolves from conversation context or runs one-shot.",
      },
      waitReady: {
        type: "boolean",
        description: "Wait for background setup (services/dev servers) to finish before running the command; surfaces the real setup error instead of hanging. Default false.",
      },
      cmd: {
        type: "string",
        description:
          "Shell command to execute. BATCH related steps into ONE call — every invocation costs a full " +
          "model round-trip (~5-10s), so 20 one-line calls waste minutes versus a single chained command. " +
          "Chain with && (stop on first failure) or ; (always continue), use a heredoc for multi-line " +
          "scripts, and echo section markers so you can read one combined output, e.g. " +
          "`cd /workspace/repo && echo '== branch ==' && git branch --show-current && echo '== status ==' && git status --short`. " +
          "Only split into separate calls when a later step genuinely depends on reading the earlier output first.",
      },
      timeoutMs: {
        type: "number",
        description: "Command timeout in milliseconds (default: 60000). On timeout the call returns an error and the work is abandoned — raise this only for commands you are confident finish sooner; otherwise use sandbox-run-detached.",
      },
    },
    required: ["cmd"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const cmd = (params["cmd"] ?? params["command"]) as string;
    const timeoutMs = (params["timeoutMs"] as number | undefined) ?? 60_000;
    if (!cmd?.trim()) return "Error: cmd or command is required.";
    const destructive = destructiveCommandGuard(cmd);
    if (destructive) return destructive;
    const waitReady = params["waitReady"] === true;

    // Try explicit sessionId first
    const explicitSessionId = params["sessionId"] as string | undefined;
    let replacedDeadSession: string | null = null;
    if (explicitSessionId) {
      const session = await sessionById(explicitSessionId, context);
      if (!session) return sessionGone(explicitSessionId);
      const problem = await sessionProblem(session, explicitSessionId, context);
      if (problem) return problem;
      const roExplicit = readOnlyGuard(session, { run: true });
      if (roExplicit) return roExplicit;

      if (waitReady) {
        try {
          await waitForSandboxReady(session);
        } catch (err) {
          return sandboxErr(err);
        }
      }
      try {
        return await runCommand(session, cmd, timeoutMs, context);
      } catch (err) {
        if (isStaleSessionError(err)) {
          evictSession(session);
          replacedDeadSession = explicitSessionId;
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          if (/aborted due to timeout|operation was aborted/i.test(msg)) {
            return commandTimedOut(timeoutMs, false, false);
          }
          return `Error: ${redactSecrets(msg)}`;
        }
      }
    }

    // Try auto-resolve from conversation context
    const conversationId = sandboxConversationIdFromMeta(context.meta);
    const storeKey = storeKeyFromContext(context);
    if (conversationId && !replacedDeadSession) {
      const slot = storeKey ? await threadSlot(storeKey, context) : undefined;
      const session = slot ? SESSION_STORE.get(slot) : undefined;
      if (session) {
        const problem = await sessionProblem(session, slot, context);
        if (problem) return problem;
        const roStore = readOnlyGuard(session, { run: true });
        if (roStore) return roStore;
        if (waitReady) {
          try {
            await waitForSandboxReady(session);
          } catch (err) {
            return sandboxErr(err);
          }
        }
        try {
          return await runCommand(session, cmd, timeoutMs, context, await otherSandboxNote(session, context));
        } catch (err) {
          if (isStaleSessionError(err)) {
            evictSession(session, slot);
            replacedDeadSession = session.id;
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            if (/aborted due to timeout|operation was aborted/i.test(msg)) {
              return commandTimedOut(timeoutMs, false, false);
            }
            return `Error: ${redactSecrets(msg)}`;
          }
        }
      }
    }

    // No session found — fall back to one-shot. Honour a UI-pinned sandbox repo
    // so the ephemeral VM uses the pinned template (with /services + browser),
    // never the legacy kata default.
    try {
      const byRepo = await repoProfileFor(context);
      if (byRepo && "error" in byRepo) return byRepo.error;
      const pinnedTemplate = byRepo?.config.template ?? (await pinnedTemplateForContext(context));
      // the profile the one-shot sandbox is for, as in sandbox-create
      const profileKey = await profileKeyForSandbox(byRepo, context);
      if (profileKey !== undefined && isSharedSandboxProfileKey(profileKey)) return sharedSandboxProfileError(profileKey);
      // no profile: the one-shot sandbox starts on a template that holds no code, or not at all
      const noProfileTemplate = profileKey === undefined ? templateWithoutProfileError(undefined, context.config) : null;
      if (noProfileTemplate) return noProfileTemplate;
      // Rotate here too — a one-shot exec still provisions a VM from the
      // template's snapshot, so an un-rotated base name concentrates clones
      // the same way sandbox-create did.
      const oneShotTemplate = pinnedTemplate ? rotateTemplate(pinnedTemplate) : pinnedTemplate;
      const client = makeClient(context, oneShotTemplate);
      const signed = byRepo ? gitScopeOptions(context, byRepo.key, byRepo.config) : undefined;
      const oneShot = {
        timeoutMs,
        // the one-shot sandbox gets its profile's signed list too
        ...(signed ? { gitScope: signed.gitScope } : {}),
      };
      const note = replacedDeadSession
        ? `Previous sandbox session ${replacedDeadSession} was dead (pod replaced); this command ran on a fresh one-shot VM from the pinned template, which is gone again. ${WORK_LOST} ${NEW_SANDBOX}`
        : "This ran in a new sandbox made for this one command, which is gone again: nothing from earlier calls was in it, and nothing it wrote is kept.";
      return await client.withSession(oneShot, async (session) =>
        runCommand(session, cmd, timeoutMs, context, { ...(await pushNote(signed?.scope, context)), note }));
    } catch (err) {
      if (replacedDeadSession) {
        return `Error: Sandbox session ${replacedDeadSession} was dead (pod replaced) and the fallback one-shot VM also failed: ${sandboxErr(err)}\n${WORK_LOST} ${NEW_SANDBOX}`;
      }
      return sandboxErr(err);
    }
  },
};

/**
 * Fire-and-forget: run a command in the background, returns a jobId to poll.
 */
export const sandboxRunDetached: ToolDefinition = {
  slug: "sandbox-run-detached",
  name: "Sandbox Run Detached",
  description:
    "**USE THIS FOR ANY LONG COMMAND (>~60s).** Starts the command in the background inside a sandbox " +
    "session and returns immediately with a jobId; poll it with sandbox-poll-job. This is the correct tool " +
    "for dependency installs (pnpm/npm/yarn add|install), builds, tsc typechecks, lint, and test suites — " +
    "sandbox-run would time out on these and lose the work, while a detached job keeps running to " +
    "completion. Prefer starting the job, doing other useful work, then polling. " +
    "Set waitReady:true to block until background setup (services/dev servers) has finished before launching the command.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID returned by sandbox-create",
      },
      cmd: {
        type: "string",
        description: "Shell command to run in the background",
      },
      waitReady: {
        type: "boolean",
        description: "Wait for background setup (services/dev servers) to finish before launching the command; surfaces the real setup error instead of hanging. Default false.",
      },
    },
    required: ["sessionId", "cmd"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const cmd = (params["cmd"] ?? params["command"]) as string;
    const destructive = destructiveCommandGuard(cmd);
    if (destructive) return destructive;
    const waitReady = params["waitReady"] === true;

    const session = await sessionById(sessionId, context);
    if (!session) return sessionGone(sessionId);
    const problem = await sessionProblem(session, sessionId, context);
    if (problem) return problem;
    const roDetached = readOnlyGuard(session, { run: true });
    if (roDetached) return roDetached;

    if (waitReady) {
      try {
        await waitForSandboxReady(session);
      } catch (err) {
        return sandboxErr(err);
      }
    }
    try {
      if (sealedText(cmd)) return (await callSealed(session, context, "start", { command: cmd.trim() })).text;
      const jobId = await session.commands.runDetached(cmd);
      return JSON.stringify({ jobId });
    } catch (err) {
      if (isStaleSessionError(err)) {
        evictSession(session);
        return sessionDied(sessionId);
      }
      return sandboxErr(err);
    }
  },
};

/**
 * Poll the status of a detached background job.
 */
export const sandboxPollJob: ToolDefinition = {
  slug: "sandbox-poll-job",
  name: "Sandbox Poll Job",
  description: "Check the status of a background job started with sandbox-run-detached. Returns done/stdout/stderr/exitCode.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID returned by sandbox-create",
      },
      jobId: {
        type: "string",
        description: "Job ID returned by sandbox-run-detached",
      },
    },
    required: ["sessionId", "jobId"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const jobId = params["jobId"] as string;

    const session = await sessionById(sessionId, context);
    if (!session) return sessionGone(sessionId);
    const problem = await sessionProblem(session, sessionId, context);
    if (problem) return problem;
    const roPoll = readOnlyGuard(session, { run: true });
    if (roPoll) return roPoll;

    try {
      if (context.sealedSandboxCall) return (await callSealed(session, context, "job", { jobId })).text;
      const status = await session.commands.pollJob(jobId);
      // status shape varies by job state; redact across whatever string fields
      // it carries (stdout/stderr typically).
      return redactAndStringify(status as unknown as Record<string, unknown>);
    } catch (err) {
      if (isStaleSessionError(err)) {
        evictSession(session);
        return sessionDied(sessionId);
      }
      return sandboxErr(err);
    }
  },
};

/**
 * Write a file into the sandbox.
 */
export const sandboxWriteFile: ToolDefinition = {
  slug: "sandbox-write-file",
  name: "Sandbox Write File",
  description: "Write a file into an existing sandbox session. Creates parent directories as needed.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID returned by sandbox-create",
      },
      path: {
        type: "string",
        description: "Absolute path inside the sandbox (e.g. /workspace/script.py)",
      },
      content: {
        type: "string",
        description: "File content as a UTF-8 string for text files, or base64-encoded string for binary files",
      },
      encoding: {
        type: "string",
        enum: ["utf8", "base64"],
        description: "Encoding of content. Use 'base64' for binary files, 'utf8' (default) for text.",
      },
    },
    required: ["sessionId", "path", "content"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const path = params["path"] as string;
    const content = params["content"] as string;
    const encoding = (params["encoding"] as string | undefined) ?? "utf8";

    const session = await sessionById(sessionId, context);
    if (!session) return sessionGone(sessionId);
    const problem = await sessionProblem(session, sessionId, context);
    if (problem) return problem;
    const roWrite = readOnlyGuard(session, { write: true });
    if (roWrite) return roWrite;

    try {
      if ([path, content].some(sealedText)) return (await callSealed(session, context, "write", { path, content, encoding })).text;
      const buf = encoding === "base64" ? Buffer.from(content, "base64") : Buffer.from(content, "utf8");
      await session.files.write(path, buf);
      return JSON.stringify({ path, written: true });
    } catch (err) {
      if (isStaleSessionError(err)) {
        evictSession(session);
        return sessionDied(sessionId);
      }
      return sandboxErr(err);
    }
  },
};

/**
 * Surgical string-replace edit — the revision fast path. Without it every
 * design/code revision re-emits the ENTIRE file through sandbox-write-file
 * (tens of thousands of tokens for one changed line, minutes of decode).
 * Same contract as claw's own Edit tool: oldString must match exactly once
 * unless replaceAll, so a bad match can never silently corrupt the file.
 */
export const sandboxEditFile: ToolDefinition = {
  slug: "sandbox-edit-file",
  name: "Sandbox Edit File",
  description:
    "Edit an existing text file in the sandbox by exact string replacement — MUCH faster than rewriting the whole file with sandbox-write-file. " +
    "oldString must appear exactly once in the file (or pass replaceAll: true). Include enough surrounding context to make it unique.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID returned by sandbox-create",
      },
      path: {
        type: "string",
        description: "Absolute path inside the sandbox (e.g. /workspace/design.html)",
      },
      oldString: {
        type: "string",
        description: "Exact text to replace, including whitespace/indentation. Must match exactly once unless replaceAll.",
      },
      newString: {
        type: "string",
        description: "Replacement text.",
      },
      replaceAll: {
        type: "boolean",
        description: "Replace every occurrence instead of requiring a unique match. Default false.",
      },
    },
    required: ["sessionId", "path", "oldString", "newString"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const path = params["path"] as string;
    const oldString = params["oldString"] as string;
    const newString = params["newString"] as string;
    const replaceAll = params["replaceAll"] === true;

    const session = await sessionById(sessionId, context);
    if (!session) return sessionGone(sessionId);
    const problem = await sessionProblem(session, sessionId, context);
    if (problem) return problem;
    const roWrite = readOnlyGuard(session, { write: true });
    if (roWrite) return roWrite;
    if (!oldString) return "Error: oldString must be non-empty.";
    if (oldString === newString) return "Error: oldString and newString are identical.";

    try {
      if ([path, oldString, newString].some(sealedText)) return (await callSealed(session, context, "edit", { path, oldString, newString, replaceAll })).text;
      const current = (await session.files.read(path)).toString("utf8");
      const count = current.split(oldString).length - 1;
      if (count === 0) {
        return `Error: oldString not found in ${path}. Read the file and copy the exact text (including whitespace).`;
      }
      if (count > 1 && !replaceAll) {
        return `Error: oldString matches ${count} times in ${path}. Add surrounding context to make it unique, or pass replaceAll: true.`;
      }
      const next = replaceAll ? current.split(oldString).join(newString) : current.replace(oldString, () => newString);
      await session.files.write(path, Buffer.from(next, "utf8"));
      return JSON.stringify({ path, replaced: replaceAll ? count : 1 });
    } catch (err) {
      if (isStaleSessionError(err)) {
        evictSession(session);
        return sessionDied(sessionId);
      }
      return sandboxErr(err);
    }
  },
};

/**
 * Copy a companion file from THIS run's materialized skill directory directly
 * into the sandbox — server-side, so the bytes never round-trip through the
 * model's context (no token cost, no base64 corruption of binaries, no
 * truncation of large scripts). This is the ergonomic path for "a skill ships
 * a script, run it in the sandbox": instead of reading the file into context
 * and re-emitting it through sandbox-write-file, point at the skill file and
 * the runtime streams the bytes across.
 *
 * Confinement: the source is resolved ONLY under this run's session-skills
 * root (`context.meta.skillsRoot`, injected by the claw runtime as
 * `<dataDir>/session-skills/<sessionId>` — the SAME directory the agent's
 * read tools are granted). Absolute inputs and `..` traversal that escape that
 * root are rejected, so this can't read another user's session or arbitrary
 * pod files.
 *
 * It also copies an attachment `spaces-fetch-attachment` saved into the
 * workspace's `.context/` (`context.meta.contextRoot`), by file name only.
 * Saved tool results and uploaded files aren't on this pod (the data plane
 * holds them sealed), so they can't be copied in.
 */
/** A bare file name: no separators, no leading dot (so no `..`), no NUL. */
export function isAttachmentName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !/[/\\\0]/.test(name) && !name.startsWith(".");
}


export const sandboxCopyIn: ToolDefinition = {
  slug: "sandbox-copy-in",
  name: "Sandbox Copy Skill File",
  description:
    "Copy a file directly into a sandbox session WITHOUT pasting its content — the bytes stream server-side, so large/binary files stay intact and don't bloat context. " +
    "Pass EITHER `skillPath` (a companion file bundled with a loaded skill, relative to the skill's <location>, e.g. 'sandbox-record-video/scripts/recorder.mjs') " +
    "OR `attachment` (the file name of an attachment spaces-fetch-attachment saved, e.g. 'report.xlsx' or 'report.xlsx.md'). " +
    "Saved tool results and uploaded files can't be copied in: read them with the saved-result tools instead.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Sandbox session ID returned by sandbox-create / sandbox-repo-setup",
      },
      skillPath: {
        type: "string",
        description:
          "Path of the skill companion file RELATIVE to this run's session-skills root, e.g. '<skill-slug>/scripts/run.sh'. Leading '/' and '..' are rejected.",
      },
      attachment: {
        type: "string",
        description:
          "File name of an attachment spaces-fetch-attachment saved, as its status line names it (e.g. 'report.xlsx', or 'report.xlsx.md' for the markdown copy). A name only: paths are rejected.",
      },
      destPath: {
        type: "string",
        description: "Absolute destination path inside the sandbox (default: /workspace/<basename of source path>).",
      },
    },
    required: ["sessionId"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const skillPathRaw = params["skillPath"] as string | undefined;
    const attachmentRaw = params["attachment"] as string | undefined;
    const destPathRaw = params["destPath"] as string | undefined;

    // Exactly one source: a skill companion file (skillsRoot) or a saved
    // attachment (.context root). Each is confined to its own root.
    const hasSkill = typeof skillPathRaw === "string" && skillPathRaw.trim().length > 0;
    const hasAttachment = typeof attachmentRaw === "string" && attachmentRaw.trim().length > 0;
    if (hasSkill === hasAttachment) {
      return "Error: pass exactly one of skillPath (a loaded skill's companion file) or attachment (a saved attachment's file name).";
    }
    // An attachment is named, never pathed: the names attachment-write.ts gives have no
    // separators and no leading dot.
    if (hasAttachment && !isAttachmentName(attachmentRaw!.trim())) {
      return "Error: attachment must be a file name only (no '/', '\\' or leading '.'), as the attachment's status line gives it.";
    }
    const rootRaw = hasSkill ? context.meta?.["skillsRoot"] : context.meta?.["contextRoot"];
    if (!rootRaw) {
      return hasSkill
        ? "Error: No skills are materialized for this run (context.meta.skillsRoot is unset). Use sandbox-write-file for ad-hoc content."
        : "Error: No attachments are saved for this run (context.meta.contextRoot is unset).";
    }
    const relPath = (hasSkill ? skillPathRaw! : attachmentRaw!).trim();

    // Confine the source to its root. Reject absolute inputs and any '..'
    // traversal that escapes it — otherwise this becomes an arbitrary
    // pod-file / cross-session read primitive.
    const rootAbs = resolve(rootRaw);
    const sourceAbs = resolve(join(rootAbs, relPath));
    if (sourceAbs !== rootAbs && !sourceAbs.startsWith(rootAbs + sep)) {
      return "Error: path escapes its root. Pass a relative path (no leading '/' and no '..').";
    }
    if (isCredentialPath(sourceAbs)) {
      return JSON.stringify({ error: "Refused: path looks like a credential file" });
    }

    const sourceName = sourceAbs.split("/").pop() ?? "";
    const destPath =
      typeof destPathRaw === "string" && destPathRaw.trim().length > 0
        ? destPathRaw.trim()
        : `/workspace/${sourceName}`;

    const session = await sessionById(sessionId, context);
    if (!session) return sessionGone(sessionId);
    const problem = await sessionProblem(session, sessionId, context);
    if (problem) return problem;
    const roWrite = readOnlyGuard(session, { write: true });
    if (roWrite) return roWrite;

    try {
      // Stream the file in bounded chunks instead of one base64 JSON POST.
      // A whole-file write() base64-inflates the payload ~1.33x into a single
      // /write body, which the sandbox workspace server rejects with
      // "request entity too large" for large spilled MCP results (observed at
      // ~486 KB raw -> ~650 KB body). writeStream reuses the same /write
      // endpoint per chunk and appends server-side, so no single request is
      // large and no workspace-image change is needed. 256 KiB keeps a clear
      // margin under the observed cap.
      // A read stream reports ENOENT through an async 'error' event, not by
      // rejecting writeStream, so without this race the failure escapes the
      // catch below and reaches the process handler — killing a pod that is
      // serving every other session. Racing it makes a missing spill file an
      // ordinary rejection, which is what the ENOENT branch below expects.
      const source = createReadStream(sourceAbs);
      const sourceFailure = new Promise<never>((_, reject) => {
        source.once("error", reject);
      });
      void sourceFailure.catch(() => {});
      const { bytesWritten } = await Promise.race([
        session.files.writeStream(destPath, source, { chunkBytes: 256 * 1024 }),
        sourceFailure,
      ]).finally(() => source.destroy());
      return JSON.stringify({ sourcePath: relPath, destPath, bytes: bytesWritten, copied: true });
    } catch (err) {
      if (isStaleSessionError(err)) {
        evictSession(session);
        return sessionDied(sessionId);
      }
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        return hasSkill
          ? `Error: file not found at '${relPath}'. Check the path is relative to the skill's <location> directory.`
          : `Error: no saved attachment named '${relPath}'. Use the name from spaces-fetch-attachment's status line; saved tool results and uploaded files can't be copied in.`;
      }
      return sandboxErr(err);
    }
  },
};

/**
 * Extension → content type for files leaving the sandbox.
 *
 * This LABELS, it never gates: `sandbox-deliver-files` sends whatever the agent
 * produced, and Spaces' upload filter is extension-primary (see
 * apps/backend/src/middleware/upload.ts — MIME is consulted only for the
 * executable block-list). But the label is what GCS stores as the object's
 * content type and what every consumer reads, so an unmapped extension used to
 * mean a real .xlsx / .docx / .pptx arrived as `application/octet-stream`:
 * downloads with the wrong type, no inline preview, and the wrong app on open.
 *
 * Deliberately wider than "binary" now — a delivered .py or .json is just as
 * much a deliverable as a PDF. Kept in step with ALLOWED_UPLOAD_EXTENSIONS in
 * apps/backend/src/middleware/upload.ts so nothing is labelled that Spaces
 * would then refuse. `sandbox-read-file` still decides text-vs-binary by
 * null-byte sniffing, NOT by membership here, so adding text types does not
 * turn a readable file into a base64 blob.
 */
const BINARY_MIME: Record<string, string> = {
  // images
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  bmp: "image/bmp", tiff: "image/tiff", tif: "image/tiff",
  ico: "image/x-icon", avif: "image/avif", heic: "image/heic",
  // video / audio
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", avi: "video/x-msvideo",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg",
  // documents
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "application/rtf",
  // text / data
  txt: "text/plain", md: "text/markdown", log: "text/plain",
  csv: "text/csv", tsv: "text/tab-separated-values",
  json: "application/json", jsonl: "application/x-ndjson",
  xml: "application/xml", yaml: "application/yaml", yml: "application/yaml",
  toml: "application/toml", ini: "text/plain", conf: "text/plain",
  sql: "application/sql", har: "application/json",
  html: "text/html", htm: "text/html",
  // source / dev
  ts: "text/x-typescript", tsx: "text/x-typescript",
  js: "text/javascript", mjs: "text/javascript", cjs: "text/javascript",
  jsx: "text/jsx",
  py: "text/x-python", sh: "application/x-sh", bash: "application/x-sh",
  java: "text/x-java-source", go: "text/x-go", rs: "text/x-rust", rb: "text/x-ruby",
  c: "text/x-c", h: "text/x-c", cpp: "text/x-c++", hpp: "text/x-c++",
  patch: "text/x-patch", diff: "text/x-patch",
  ipynb: "application/x-ipynb+json",
  // archives
  zip: "application/zip", tar: "application/x-tar", gz: "application/gzip",
  tgz: "application/gzip", bz2: "application/x-bzip2", xz: "application/x-xz",
  "7z": "application/x-7z-compressed", rar: "application/vnd.rar",
  // fonts / misc with real traffic
  ttf: "font/ttf", otf: "font/otf", stl: "model/stl",
};

/**
 * Content type for a file leaving the sandbox, by extension.
 *
 * Shared by `sandbox-read-file`'s INSPECT marker and `sandbox-deliver-files`'
 * ATTACHMENT marker so the two cannot disagree about the same file. Unknown
 * extensions stay `application/octet-stream`: a wrong specific type is worse
 * than an honest generic one, and nothing downstream gates on it.
 */
export function sandboxContentType(fileName: string): string {
  const ext = fileName.includes(".") ? fileName.split(".").pop()!.toLowerCase() : "";
  return BINARY_MIME[ext] ?? "application/octet-stream";
}

/**
 * Read a file from the sandbox.
 *
 * Text files: return the content inline.
 * Binary files: return as `[INSPECT:...]` — visible to the agent for
 * self-verification, but NOT delivered to the user. To send a file to the
 * user, use `sandbox-deliver-files`.
 */
export const sandboxReadFile: ToolDefinition = {
  slug: "sandbox-read-file",
  name: "Sandbox Read File",
  description:
    "Read a file from a sandbox session. " +
    "Text files are returned inline with totalLines; for a large file pass offset (1-based first line) and limit (number of lines) to read just the part you need. " +
    "Binary files (images, PDFs, etc.) are loaded into your context for self-inspection ONLY — the user does NOT see them. " +
    "If you want to actually send files to the user, call `sandbox-deliver-files` (it accepts multiple paths in one call).",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID returned by sandbox-create",
      },
      path: {
        type: "string",
        description: "Absolute path inside the sandbox to read",
      },
      offset: {
        type: "number",
        description: "Optional 1-based line number to start reading from (text files only).",
      },
      limit: {
        type: "number",
        description: "Optional maximum number of lines to return (text files only).",
      },
    },
    required: ["sessionId", "path"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const path = params["path"] as string;
    if (isCredentialPath(path)) {
      return JSON.stringify({ error: "Refused: path looks like a credential file" });
    }

    const session = await sessionById(sessionId, context);
    if (!session) return sessionGone(sessionId);
    const problem = await sessionProblem(session, sessionId, context);
    if (problem) return problem;

    try {
      if (sealedText(path)) {
        const [offset, limit] = [positiveInt(params["offset"]), positiveInt(params["limit"])];
        return (await callSealed(session, context, "read", { path, ...(offset ? { offset } : {}), ...(limit ? { limit } : {}) })).text;
      }
      const buf = await session.files.read(await readablePath(session, path));
      const isText = !buf.slice(0, 512).some((b) => b === 0);
      if (isText) {
        // Redact known secret patterns in text-file reads. Catches the obvious
        // exfil paths (sandbox-read-file ~/.ssh/id_rsa, ~/.git-credentials,
        // ~/.npmrc, ~/.netrc, etc.) for the same reasons the sandbox-run
        // redactor exists — defence-in-depth against accidental / unsophisticated
        // leaks; ephemeral creds are the real fix against determined attackers.
        const content = redactSecrets(buf.toString("utf8"));
        if (hasRange(params["offset"], params["limit"])) {
          return JSON.stringify({ path, ...sliceLines(content, params["offset"], params["limit"]), encoding: "utf8" });
        }
        return JSON.stringify({ path, content, encoding: "utf8", totalLines: content.split("\n").length });
      }
      const fileName = path.split("/").pop() ?? "file";
      const mimeType = sandboxContentType(fileName);
      // INSPECT marker (not ATTACHMENT) — xyne-claw routes the bytes into the
      // agent's tool-result content for visual self-check but does NOT push
      // to user-facing attachments. This stops the "agent took 12 screenshots
      // for verification → user got 12" leak.
      return `[INSPECT:${fileName}:${mimeType}]\n${buf.toString("base64")}`;
    } catch (err) {
      if (isStaleSessionError(err)) {
        evictSession(session);
        return sessionDied(sessionId);
      }
      return sandboxErr(err);
    }
  },
};

/**
 * Deliver one or more files from the sandbox to the user as attachments.
 *
 * Use this AFTER inspecting candidates via `sandbox-read-file`. Pass the exact
 * subset of paths you want the user to receive. All files are delivered in a
 * single message attachment list.
 */
export const sandboxDeliverFiles: ToolDefinition = {
  slug: "sandbox-deliver-files",
  name: "Sandbox Deliver Files",
  description:
    "THE way to give the user a file built in the server sandbox — any type (PDF, xlsx, pptx, docx, csv, " +
    "json, source, archives, images). Pass the exact absolute paths; order is preserved.\n\n" +
    "Nothing you write, run or read in the sandbox reaches the user until this call: `sandbox-read-file` on a " +
    "binary is self-inspection ONLY. Generate → read-file to verify → deliver-files the subset worth sending.\n\n" +
    "Sibling tools for files that are NOT in the sandbox: `deliver-files` (local harness workspace) and " +
    "`send-attachment` (bytes you already hold in this turn).",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID returned by sandbox-create",
      },
      paths: {
        type: "array",
        items: { type: "string" },
        description: "Absolute paths inside the sandbox to deliver as attachments. Order is preserved.",
        minItems: 1,
      },
    },
    required: ["sessionId", "paths"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const paths = params["paths"] as string[];
    if (!Array.isArray(paths) || paths.length === 0) {
      return "Error: paths must be a non-empty array of absolute file paths.";
    }
    if (paths.some((p) => isCredentialPath(p))) {
      return JSON.stringify({ error: "Refused: path looks like a credential file" });
    }

    const session = await sessionById(sessionId, context);
    if (!session) return sessionGone(sessionId);
    const problem = await sessionProblem(session, sessionId, context);
    if (problem) return problem;

    if (paths.some(sealedText)) {
      const names: string[] = [];
      const failed: string[] = [];
      for (const path of paths) {
        if (!sealedText(path)) {
          failed.push("An empty path names no file.");
          continue;
        }
        try {
          const sent = await callSealed(session, context, "deliver", { path }, DELIVER_TIMEOUT_MS);
          (sent.ok ? names : failed).push(sent.text);
        } catch (err) {
          if (isStaleSessionError(err)) {
            evictSession(session);
            failed.push(`Session ${sessionId} died (sandbox pod replaced), so the files after the delivered ones were not sent. ${WORK_LOST} ${NEW_SANDBOX}`);
            break;
          }
          failed.push(sandboxErr(err));
        }
      }
      const note = failed.length > 0 ? `${paths.length - names.length} file(s) failed:\n${failed.join("\n")}` : "";
      if (names.length === 0) return `Error: ${note}`;
      return `Delivered ${names.length} file(s) to the user: ${names.join(", ")}${note ? `\n\nNote: ${note}` : ""}`;
    }

    const blocks: string[] = [];
    const errors: string[] = [];
    const deliveredNames: string[] = [];
    for (const p of paths) {
      try {
        const buf = await session.files.read(await readablePath(session, p));
        const fileName = p.split("/").pop() ?? "file";
        deliveredNames.push(fileName);
        const mimeType = sandboxContentType(fileName);
        blocks.push(`[ATTACHMENT:${fileName}:${mimeType}]\n${buf.toString("base64")}`);
      } catch (err) {
        if (isStaleSessionError(err)) {
          evictSession(session);
          return sessionDied(sessionId);
        }
        errors.push(`${p}: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
      }
    }

    if (blocks.length === 0) {
      return `Error: failed to read any of ${paths.length} file(s):\n${errors.join("\n")}`;
    }

    // Only files that actually produced an attachment block are reported —
    // this list is what lets a finding be marked `proved`.
    await reportExperimentDelivery(context, deliveredNames);

    // Concatenate ATTACHMENT blocks. xyne-claw's custom-tools.ts scans for all
    // matches and emits one attachment per block. Trailing error notes are
    // appended for the agent's awareness without breaking the global match.
    const result = blocks.join("\n");
    if (errors.length > 0) {
      return `${result}\n\nNote: ${errors.length} file(s) failed:\n${errors.join("\n")}`;
    }
    return result;
  },
};

/**
 * Set git identity inside the sandbox so every agent commit has the
 * human who triggered the run as AUTHOR and Xyne Spaces as COMMITTER —
 * the standard "person authored it, automation committed it" split. So a
 * commit shows up on Bitbucket with the user's face as author, while the
 * record reflects that it landed via the Xyne Spaces bot.
 *
 *   - Author = context.meta.{userEmail,userName}, which claw populates
 *     from the /run request in routes/run.ts:504-506.
 *   - Committer = Xyne Spaces <SANDBOX_GIT_COMMITTER_EMAIL> (constant per deployment;
 *     defaults to noreply@example.org).
 *
 * Both are enforced per workdir via a `post-commit` hook (see the big
 * comment below for why `git config` alone can't do it).
 *
 * Idempotent — safe to call on session reuse. If userEmail is missing
 * (older /run callers don't pass it), we no-op and let git use whatever
 * the sandbox image's baked identity is.
 */
async function configureGitIdentity(
  session: Session,
  workDirs: string[],
  userEmail: string | undefined,
  userName: string | undefined,
  log: string[],
): Promise<void> {
  if (!userEmail) {
    log.push("Git identity: userEmail not in context.meta — leaving sandbox defaults.");
    return;
  }
  const safeName = (userName ?? userEmail.split("@")[0] ?? "Xyne User").replace(/['"\\$`]/g, "");
  const safeEmail = userEmail.replace(/['"\\$`]/g, "");

  // Xyne Spaces is the committer of every agent commit; the human stays
  // the author. These come from the same identity previously used for the
  // (now-removed) Co-Authored-By trailer.
  const COMMITTER_NAME = "Xyne Spaces";
  const COMMITTER_EMAIL = process.env["SANDBOX_GIT_COMMITTER_EMAIL"] || "noreply@example.org";

  // ── The git-env override problem ─────────────────────────────────────
  // The kata sandbox pod sets these container-level env vars (see
  // claw-deployments/kata-infra/10-sandbox-template-gvisor.yaml:219-226):
  //
  //   GIT_AUTHOR_EMAIL = "john.doe@gmail.com"
  //   GIT_AUTHOR_NAME  = "Xyne Workflow Bot"
  //   (same for COMMITTER)
  //
  // Git's precedence is env vars > .git/config, so `git config user.email`
  // alone does NOT change the commit author/committer. Verified blockers
  // (probed 2026-06-03):
  //   • /usr/local/bin is in PATH ahead of /usr/bin BUT root-owned — we
  //     can't drop a wrapper there as nixuser.
  //   • Nix-profile paths come first in PATH but writing there pollutes
  //     the Nix profile (bad practice + may get overwritten).
  //   • kata's /execute endpoint runs commands in non-interactive non-
  //     login bash, so ~/.bashrc / ~/.profile / /etc/profile.d are NOT
  //     sourced — env-export files in those locations don't get picked up.
  //   • session.commands.run sends only {command} — no per-call env.
  //
  // SESSION-LOCAL solution: a `post-commit` hook per repo that runs
  // immediately after every commit, unsets the bad env vars, exports the
  // committer as Xyne Spaces, then re-amends the commit forcing the human
  // user as author via `--author`. The amend's committer comes from the
  // GIT_COMMITTER_* env we just set. Hooks live in `.git/hooks/` inside
  // the per-claim PVC — completely session-local, no system-path writes
  // needed, no permission issues. A re-entry guard (XYNE_POST_COMMIT_
  // AMEND_GUARD env var) prevents the amend's own post-commit from looping.
  //
  // Result: commit lands with the baked bad identity → post-commit amends
  // → final commit has the human user as author and Xyne Spaces as committer.
  const postCommitHook = [
    "#!/bin/sh",
    "# Xyne session-local post-commit identity rewrite.",
    "# Installed by sandbox-repo-setup so the human who triggered the",
    "# agent run is the commit AUTHOR and Xyne Spaces is the COMMITTER,",
    "# overriding the container's baked xyne.spaces/Workflow Bot identity.",
    "# Hook is per-repo, lives in .git/hooks/, and is gone when the",
    "# per-claim PVC is reset.",
    "",
    "# Re-entry guard: the amend below would re-fire this hook and loop.",
    "[ \"$XYNE_POST_COMMIT_AMEND_GUARD\" = \"1\" ] && exit 0",
    "",
    "# Strip the pod-level identity env vars, then set the committer to",
    "# Xyne Spaces. git inherits this env when the amend below runs.",
    "unset GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL",
    `export GIT_COMMITTER_NAME="${COMMITTER_NAME}"`,
    `export GIT_COMMITTER_EMAIL="${COMMITTER_EMAIL}"`,
    "export XYNE_POST_COMMIT_AMEND_GUARD=1",
    "",
    "# --author forces the human user as author (NOT --reset-author, which",
    "# would copy the committer identity onto the author too). The committer",
    "# comes from GIT_COMMITTER_* above. --no-edit keeps the message intact.",
    // --allow-empty: if the original commit had no file changes (e.g. the
    // doctor's smoke-test empty commit), the amend would otherwise refuse
    // with "would make it empty" and exit 1, silenced by 2>/dev/null. The
    // flag lets the amend rewrite identity on those commits too. stderr is
    // silenced because an amend can fail harmlessly mid-rebase / cherry-pick.
    `git commit --amend --no-edit --no-verify --allow-empty --author="${safeName} <${safeEmail}>" 2>/dev/null || true`,
  ].join("\n");
  const postCommitB64 = Buffer.from(postCommitHook, "utf8").toString("base64");

  for (const dir of workDirs) {
    try {
      // Per-repo, all in one command:
      //   1. Set config (cosmetic, but tools like `git log --format=%an`
      //      of historical commits respect config)
      //   2. Install post-commit hook → fixes author + committer via amend
      const cmd =
        `cd ${dir} && ` +
        `git config user.email "${safeEmail}" && ` +
        `git config user.name "${safeName}" && ` +
        `mkdir -p .git/hooks && ` +
        `echo "${postCommitB64}" | base64 -d > .git/hooks/post-commit && ` +
        `chmod +x .git/hooks/post-commit`;
      await session.commands.run(cmd, 10_000);
      log.push(`Git identity for ${dir}: author ${safeName} <${safeEmail}>, committer ${COMMITTER_NAME} <${COMMITTER_EMAIL}> (post-commit rewrite)`);
    } catch (err) {
      // Non-fatal: failing to set identity shouldn't block the whole
      // setup. The agent can still work; commits just won't be attributed.
      log.push(`Git identity for ${dir}: WARN — ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
    }
  }
}

/**
 * Check `branch` out in a sandbox that is used again: an existing branch on origin, else one cut from
 * `base`. A branch follows origin's unless the sandbox has commits of its own on it: ones that are
 * neither in origin's branch now nor came from it (refs/claw/origin/<branch>, the tip setup last took,
 * or the remote-tracking branch). The default branch always follows; its own commits are first saved
 * under refs/claw/dropped. Prints "kept <branch>" for a branch left with its own commits, "differs
 * <branch>" when origin's has commits it doesn't, and "saved <branch> <ref>".
 */
export function checkoutAgainCommand(workDir: string, branch: string, base: string, defaultBranch: string): string {
  const taken = (b: string) => `refs/claw/origin/${b}`;
  const fetched = (b: string) => `seen=$(git rev-parse -q --verify refs/remotes/origin/${b}); git fetch origin ${b} 2>/dev/null && tip=$(git rev-parse FETCH_HEAD)`;
  const hasOwn = (b: string, from: string) =>
    `mine=$(git rev-parse -q --verify refs/heads/${b}) && ! git merge-base --is-ancestor $mine $tip && ` +
    `! git merge-base --is-ancestor $mine ${taken(from)} 2>/dev/null && ! git merge-base --is-ancestor $mine \${seen:-none} 2>/dev/null`;
  const take = (b: string) => `git checkout -B ${b} $tip >/dev/null && git update-ref ${taken(b)} $tip`;
  const saved = `refs/claw/dropped/${defaultBranch}-$(git rev-parse --short $mine)`;
  const follow = (b: string) =>
    b === defaultBranch
      ? `if ${hasOwn(b, b)}; then saved=${saved} && git update-ref $saved $mine && ${take(b)} && echo saved ${b} $saved; else ${take(b)}; fi`
      : `if ${hasOwn(b, b)}; then echo kept ${b}; git merge-base --is-ancestor $tip $mine || echo differs ${b}; git checkout ${b} >/dev/null; ` +
    `else ${take(b)}; fi`;
  return (
    `cd ${workDir} && if ${fetched(branch)}; then ${follow(branch)}; else ` +
    (branch === base
      ? "exit 1; fi"
      : `{ ${fetched(base)}; } || exit 1; if ${hasOwn(branch, base)}; then echo kept ${branch}; git checkout ${branch} >/dev/null; ` +
        `else { ${follow(base)}; } && git checkout -B ${branch} >/dev/null; fi; fi`)
  );
}

/** What to tell the model of what checkoutAgainCommand printed. */
function checkoutNotes(stdout: string, workDir: string): { log: string[]; notes: string[] } {
  const log: string[] = [];
  const notes: string[] = [];
  for (const [, what, branch, ref] of stdout.matchAll(/^(kept|differs|saved) (\S+)(?: (\S+))?$/gm)) {
    if (what === "kept") log.push(`${branch} has commits of its own in this sandbox: they were kept.`);
    else if (what === "differs") notes.push(`Branch ${branch} in ${workDir} and on origin differ: each has commits the other doesn't. The sandbox's own were kept, and origin's were not taken.`);
    else notes.push(`Branch ${branch} in ${workDir} was set to origin's. The commits it had of its own are saved as ${ref}: put them on a branch of yours if they are needed.`);
  }
  return { log, notes };
}

/** Prints "none" when nothing in the clones at `dirs` would be lost with the sandbox: no change, stash or commit that origin doesn't have. */
export function unpushedWorkCommand(dirs: string[]): string {
  const look = dirs.map((dir) =>
    `if ${isCutOffClone(dir)}; then :; elif git -C ${dir} rev-parse -q --verify HEAD >/dev/null 2>&1; then cd ${dir} || exit; ` +
    `changes=$(git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r tree; do git -C "$tree" status --porcelain --untracked-files=all || echo unknown; done) && [ -z "$changes" ] && ! git rev-parse -q --verify refs/stash >/dev/null && ` +
    `pushed=$(git ls-remote --heads origin 2>/dev/null | cut -f1 | git cat-file --batch-check 2>/dev/null | awk '$2 == "commit" { print $1 }'); ` +
    `[ $? = 0 ] && commits=$(git rev-list --max-count=1 $(git worktree list --porcelain | sed -n 's/^HEAD //p') --branches --glob='refs/claw/dropped/*' --not --remotes --glob='refs/claw/origin/*' $pushed) && [ -z "$commits" ] || exit; elif [ -e ${dir}/.git ]; then exit; fi`);
  return `${look.join("; ")}; echo none`;
}

/**
 * What an agent has to know before it names a branch: git-gateway refuses a push to any other. `prefix` is
 * the run's branchPrefix (git-scope/branch-prefix.ts); without it the note points at the run's instructions.
 */
export function pushBranchesNote(config: Pick<RepoSetupConfig, "pushBranches">, prefix?: string): string {
  const named = Object.entries(config.pushBranches ?? {}).map(([repo, branches]) => `in ${repo}: ${branches.join(", ")}`);
  const fallback = prefix ? `${prefix}<short-name>` : "claw/<tag>/<short-name>, with the tag your instructions give";
  return `Branches you can push: ${named.length > 0 ? `${named.join("; ")}; in any other repository: ${fallback}` : fallback}.`;
}

/**
 * `profileKey` is the key of `config` in the run's profile map. Every sandbox
 * this tool creates gets the signed git scope for that profile, and a cached
 * sandbox is reused only when it was created for the same profile.
 */
export function makeRepoSetupTool(config: RepoSetupConfig, profileKey: string): ToolDefinition {
  // Build input schema. When the config has auxRepos, add an optional
  // auxBranches field so the agent can override branches on the bundled
  // repos independently of the primary branchName.
  const inputProperties: Record<string, unknown> = {
    branchName: {
      type: "string",
      description: `New branch name to cut (e.g. claw/<tag>/my-feature). Cut from baseBranch, which defaults to ${config.defaultBranch}. ${pushBranchesNote(config)}`,
    },
    baseBranch: {
      type: "string",
      description: `Base branch to clone and cut from. Defaults to ${config.defaultBranch} when omitted.`,
    },
    sessionDurationMs: {
      type: "number",
      description: "Session lifetime in milliseconds (default and shortest: 12600000 = 3.5 hours; longest: 86400000 = 24 hours; an unused sandbox goes sooner)",
    },
  };
  if (config.auxRepos?.length) {
    const auxNames = config.auxRepos.map((r) => `${r.name} (default ${r.defaultBranch})`).join(", ");
    inputProperties["auxBranches"] = {
      type: "object",
      description:
        `Optional. Override branches for the auxiliary repos bundled in this template. ` +
        `Keys: ${auxNames}. Values: branch name to check out. Example: { "prism": "feat/foo" }. ` +
        `Omitted keys stay on their default branch.`,
      additionalProperties: { type: "string" },
    };
  }
  const tool: ToolDefinition = {
    slug: config.slug,
    name: config.name,
    description: config.description,
    source: "custom:sandbox",
    configSchema: SANDBOX_CONFIG_SCHEMA,
    inputSchema: {
      type: "object",
      properties: inputProperties,
      // No-repo profiles (e.g. "Browser (no repo)") have nothing to branch.
      required: config.repoUrl ? ["branchName"] : [],
    },

    async execute(params, context) {
      if (!context) return "Error: No execution context available.";
      const conversationId = sandboxConversationIdFromMeta(context.meta);
      if (!conversationId) return "Error: No conversationId in context.";
      const storeKey = storeKeyFromContext(context);
      if (!storeKey) return "Error: No userId/conversationId in context.";

      // No-repo profile (e.g. "Browser (no repo)") — nothing to clone or build.
      // Ensure a session exists on this profile's template (browser-only stack)
      // and return it; mirrors sandbox-create's reuse/create logic. The pin
      // routes sandbox-create / sandbox-run one-shot to the same template, so the
      // session is consistent however it was provisioned.
      if (!config.repoUrl) {
        const slot = await profileSlot(storeKey, profileKey, context);
        const existing = SESSION_STORE.get(slot);
        if (existing) {
          if (!isSessionOwnedByContext(existing, slot, context)) {
            return unauthorizedSessionMessage(existing.id);
          }
          // Reuse only a sandbox made for this profile; another profile's
          // sandbox carries another profile's git scope.
          if (sessionProfile(existing) === profileKey && await probeSession(existing, slot)) {
            return JSON.stringify({ sessionId: existing.id, status: "ready", reused: true });
          }
          evictSession(existing, slot);
        }
        const noRepoDuration = (params["sessionDurationMs"] as number | undefined) ?? (config.sessionTimeoutMs || 60 * 60 * 1000);
        const client = makeClient(context, config.template);
        const signed = gitScopeOptions(context, profileKey, config);
        const session = await client.createSession({
          ...conversationSandbox(context, noRepoDuration, signed.scope),
          idleTimeoutMs: idleTimeoutForSessionCreation(context, undefined, config.idleTimeoutMs || 60 * 60 * 1000),
          template: config.template,
          // this sandbox gets the signed list for this tool's profile
          gitScope: signed.gitScope,
        });
        // remember the profile so only this profile reuses the sandbox
        rememberSession(storeKey, session, config.template, ownerFromContext(context), profileKey, signed.scope);
        await reportExperimentSandboxCreated(context, session, config.template);
        return JSON.stringify({ sessionId: session.id, status: "ready", template: config.template, ports: config.ports || {} });
      }

      const branchName = params["branchName"] as string;
      const baseBranch = (params["baseBranch"] as string | undefined) ?? config.defaultBranch;
      const sessionDurationMs = (params["sessionDurationMs"] as number | undefined) ?? (config.sessionTimeoutMs || 60 * 60 * 1000);
      const auxBranches = (params["auxBranches"] as Record<string, string> | undefined) ?? {};

      // Pull the originating user's email/name from the run meta. routes/run.ts
      // populates these from the /run request body. configureGitIdentity below
      // will set git config + install the post-commit identity hook in every workdir.
      const userEmail = context.meta?.["userEmail"];
      const userName = context.meta?.["userName"];
      const allWorkDirs = [config.workDir, ...(config.auxRepos?.map((r) => r.workDir) ?? [])];

      const log: string[] = [];

      // Fetch + checkout each auxiliary repo onto the requested branch
      // (or its default). Idempotent: if the branch is already current,
      // git fetch + checkout -B is a no-op on the worktree. Failures are
      // logged but don't abort setup — the image's baked default branch
      // is still usable. A repo with nothing checked out yet gets the time
      // of a clone, and the answer's note says when it isn't there after it.
      const checkoutAuxBranches = async (session: Session): Promise<string[]> => {
        const notes: string[] = [];
        if (!config.auxRepos?.length) return notes;
        for (const aux of config.auxRepos) {
          const branch = auxBranches[aux.name] ?? aux.defaultBranch;
          let empty = false;
          let problem = "";
          try {
            log.push(`Aux ${aux.name}: fetching ${branch}...`);
            const jobId = await session.commands.runDetached(
              `{ ${hasCommit(aux.workDir)} && ${hasIndex(aux.workDir)}; } || echo empty; ` +
              checkoutAgainCommand(aux.workDir, branch, branch, aux.defaultBranch),
            );
            const started = Date.now();
            const waitMs = () => (empty ? config.cloneTimeoutMs ?? 5 * 60_000 : 60_000);
            let done = false;
            while (Date.now() - started < waitMs()) {
              await new Promise((r) => setTimeout(r, 2_000));
              const status = await session.commands.pollJob(jobId);
              empty = /^empty$/m.test(status.stdout ?? "");
              if (status.done) {
                done = true;
                if (status.exitCode !== null && status.exitCode !== 0) {
                  if (empty) problem = `fetching ${branch} failed (exit ${status.exitCode})`;
                  else log.push(`Aux ${aux.name}: WARN ${branch} checkout failed (exit ${status.exitCode}); leaving on baked default.`);
                } else {
                  log.push(`Aux ${aux.name}: on ${branch}`);
                  const said = checkoutNotes(status.stdout, aux.workDir);
                  log.push(...said.log);
                  notes.push(...said.notes);
                }
                break;
              }
            }
            if (!done && empty) problem = `fetching ${branch} is still running after ${Math.round(waitMs() / 1000)}s`;
            else if (!done) log.push(`Aux ${aux.name}: checkout still running after 60s; continuing.`);
          } catch (err) {
            const said = redactSecrets(err instanceof Error ? err.message : String(err));
            if (empty) problem = said;
            else log.push(`Aux ${aux.name}: WARN error — ${said}`);
          }
          if (problem) {
            log.push(`Aux ${aux.name}: WARN not in the sandbox: ${problem}.`);
            notes.push(`Repository ${aux.name} is not in this sandbox: ${aux.workDir} has no files, because ${problem}. Call this tool again to retry, or work without it.`);
          }
        }
        return notes;
      };

      const slot = await profileSlot(storeKey, profileKey, context);
      const cached = SESSION_STORE.get(slot);
      let lost: { note?: string } = {};
      let resumed: Session | undefined;
      if (cached) {
        if (!isSessionOwnedByContext(cached, slot, context)) {
          log.push(`Cached session ${cached.id} is not authorized for this user/conversation — ignoring.`);
        } else {
          // Only reuse sessions that were created with THIS config's
          // template. Two reasons to skip reuse:
          //   1. Different template — e.g. session was a hyperswitch one
          //      but this call is for xyne-spaces. The repo layout and
          //      services are wrong; evict + create fresh.
          //   2. Bare-warmpool VM (template-less sandbox-create session)
          //      — no git creds, no Nix services, no prebaked node_modules.
          // SESSION_TEMPLATE is populated by sandbox-repo-setup at
          // rememberSession time. If absent (legacy session created
          // before this tracking landed), fall back to the old fragile
          // substring check.
          const cachedTemplate =
            SESSION_TEMPLATE.get(slot) ?? SESSION_TEMPLATE.get(cached.id);
          // isSameTemplateFamily (not ===): a live session may have been
          // created on a ROTATED variant of config.template (e.g.
          // `agent-workspace-gvisor-template-c`), and a plain equality check
          // would treat it as the "wrong template" and needlessly recreate.
          const isRepoTemplate = cachedTemplate
            ? isSameTemplateFamily(cachedTemplate, config.template)
            : cached.id.includes("agent-workspace") || cached.id.includes("docker-dev");
          // Same template is not enough: the sandbox's git scope was signed for
          // one profile, so another profile (even on this template) gets a new claim.
          const isSameProfile = sessionProfile(cached) === profileKey;
          const alive = isRepoTemplate && isSameProfile && await probeSession(cached, slot);
          const look = async (cmd: string): Promise<string | undefined> =>
            cached.commands.run(cmd, 30_000).then(({ stdout }) => stdout.trim(), () => undefined);
          // A finished setup, and one whose steps run in the background, leaves this file. Without
          // it the setup was cut off: it is done again here, or its steps are started below.
          let setup: string | undefined;
          for (let attempt = 1; alive && setup === undefined; attempt++) {
            setup = await look(`cat "${SANDBOX_READY_FILE}" 2>/dev/null || echo missing`);
            if (setup !== undefined) break;
            if (attempt === 3) return `Error: Sandbox ${cached.id} isn't answering just now, so how far its setup got is unknown. Nothing was changed: call this again in a moment.`;
            await new Promise((r) => setTimeout(r, 1_000 * attempt));
          }
          const unfinished = setup === "missing";
          const endsSoon = alive && cached.endsAt - Date.now() < LONGEST_RUN_MS;
          const hasWork = (unfinished || endsSoon) && (await look(unpushedWorkCommand(allWorkDirs))) !== "none";
          if (endsSoon && !hasWork) {
            // It stays reachable by its id; nobody using it, it goes after its idle timeout.
            log.push(`Sandbox ${cached.id} ends before a long run would, and holds nothing unpushed — creating a new one.`);
            lost = {
              note: `This is a new sandbox: the previous one, ${cached.id}, ends too soon for a long run. Its repositories held nothing unpushed. Files outside them, ignored files and running jobs were not carried over. ` +
                `It can still be reached by its id until ${new Date(cached.endsAt).toISOString()}, or until it goes idle.`,
            };
          } else if (unfinished && !hasWork) {
            log.push(`The setup of sandbox ${cached.id} was cut off — doing it again.`);
            resumed = cached;
          } else if (alive) {
            log.push(`Reusing existing sandbox session ${cached.id}`);
            const notes = endsSoon
              ? [`This sandbox ends at ${new Date(cached.endsAt).toISOString()}, in ${Math.max(0, Math.floor((cached.endsAt - Date.now()) / 60_000))} minutes, and what isn't pushed is lost with it. Commit and push before then.`]
              : [];
            try {
              // The pod prebakes a shallow clone of the default branch.
              // branchName might be an existing branch on origin (resume
              // work on it) or a brand-new one to cut from baseBranch.
              const checkoutJob = await cached.commands.runDetached(checkoutAgainCommand(config.workDir, branchName, baseBranch, config.defaultBranch));
              const deadline = Date.now() + 30_000;
              let status = await cached.commands.pollJob(checkoutJob);
              while (!status.done && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 1_000));
                status = await cached.commands.pollJob(checkoutJob);
              }
              if (!status.done) log.push(`Checking out ${branchName} is still running.`);
              else if (status.exitCode) log.push(`WARN ${branchName} was not checked out (exit ${status.exitCode}): ${redactSecrets(status.stderr ?? "")}`);
              else log.push(`Checked out ${branchName} on existing session.`);
              const said = checkoutNotes(status.stdout, config.workDir);
              log.push(...said.log);
              notes.push(...said.notes);
            } catch (err) {
              log.push(`Branch checkout failed: ${redactSecrets(err instanceof Error ? err.message : String(err))} (continuing anyway)`);
            }
            // Re-run aux branch checkouts even on reuse: caller may have
            // passed a different auxBranches map this turn. Idempotent if
            // already on the requested branches.
            notes.push(...(await checkoutAuxBranches(cached)));
            // Refresh git identity on reuse too — the userEmail/userName in
            // meta come from the caller's /run payload, so if a different
            // user picks up the conversation we want their identity now.
            await configureGitIdentity(cached, allWorkDirs, userEmail, userName, log);
            if (unfinished && BACKGROUND_SETUP_ENABLED) {
              await cached.commands.runDetached(buildSetupOrchestratorScript(config));
              log.push("Its setup was cut off: the services are starting in the background (status: ~/.sandbox-ready).");
            } else {
              await runReuseSteps(cached, config.steps, config.workDir, log);
            }
            return JSON.stringify({
              sessionId: cached.id,
              branch: branchName,
              reused: true,
              ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
              ...(await pushNote(SESSION_SCOPE.get(cached.id), context)),
              ports: config.ports || {},
              log: log.map(redactSecrets),
            });
          }
          if (!isRepoTemplate) {
            log.push(`Cached session ${cached.id} is on the wrong template — discarding and creating a fresh repo-template VM.`);
          } else if (!isSameProfile) {
            // the cached sandbox's list was signed for another profile, so it cannot be used here
            log.push(`Cached session ${cached.id} was created for another profile — creating a new sandbox for ${profileKey}.`);
          } else if (!alive) {
            log.push(`Cached session ${cached.id} is dead — recreating.`);
            lost = { note: goneNote(cached) };
          }
          if (!alive) evictSession(cached, slot);
        }
      }

      if (!resumed) log.push("Creating sandbox session...");
      // Round-robin across the golden's N snapshot-backed template variants so
      // concurrent claims/warm-pool refills spread over N GCP snapshots instead
      // of hammering one past its per-source op-rate limit. Non-rotated
      // templates pass through unchanged. Remember the ACTUAL variant so reuse
      // (isSameTemplateFamily) and resume find the same pod.
      const claimTemplate = rotateTemplate(config.template);
      const client = makeClient(context, claimTemplate);
      const signed = gitScopeOptions(context, profileKey, config);
      const session = resumed ?? await client.createSession({
        ...conversationSandbox(context, sessionDurationMs, signed.scope),
        idleTimeoutMs: idleTimeoutForSessionCreation(context, undefined, config.idleTimeoutMs || 60 * 60 * 1000),
        template: claimTemplate,
        readyTimeoutMs: config.readyTimeoutMs || 10 * 60 * 1000,
        // the new sandbox gets the signed list for this tool's profile
        gitScope: signed.gitScope,
      });
      if (!resumed) {
        // remember the profile so only this profile reuses the sandbox
        rememberSession(storeKey, session, claimTemplate, ownerFromContext(context), profileKey, signed.scope);
        await reportExperimentSandboxCreated(context, session, claimTemplate);
        log.push(`Session created: ${session.id}`);
      }
      const push = await pushNote(SESSION_SCOPE.get(session.id), context);

      const pollUntilDone = async (jobId: string, label: string, timeoutMs: number) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 5_000));
          const status = await session.commands.pollJob(jobId);
          if (status.done) {
            if (status.exitCode !== null && status.exitCode !== 0) {
              throw new Error(`${label} failed (exit ${status.exitCode}): ${redactSecrets(status.stderr ?? "")}`);
            }
            log.push(`${label} done.`);
            return status;
          }
          log.push(`${label} still running...`);
        }
        throw new Error(`${label} timed out after ${timeoutMs / 1000}s`);
      };

      // Probe for a baked clone in the workspace image.
      //
      // Two flavors of "baked":
      //   1. Legacy agent-workspace image — clone is in the docker
      //      image at build time, so /workspace/<repo>/.git is present
      //      from second 0 of pod life. Probe succeeds immediately.
      //   2. Golden image + per-template prebake ConfigMap (hyperswitch
      //      and any future template) — repos are cloned at BOOT by
      //      prebake.sh. The :8888 workspace server opens before the
      //      prebake's clone finishes, so the probe could race and see
      //      "missing", which would fall through to the manual-clone
      //      else-branch below and skip the prebake-done wait entirely.
      //
      // To handle both, poll for the clone for up to 10 min. Legacy
      // templates hit it on the first probe; golden+prebake templates
      // hit it once the prebake's clone step lands (typically <60s).
      // If it really never appears (network failure on git clone), we
      // fall through to the manual-clone safety net as before.
      log.push(config.skipBakedCloneWait ? "Generic repository; cloning immediately..." : "Waiting for baked clone to appear...");
      const cloneWaitDeadline = config.skipBakedCloneWait ? Date.now() : Date.now() + 10 * 60_000;
      let bakedCloneFound = false;
      while (Date.now() < cloneWaitDeadline) {
        try {
          const probe = await session.commands.run(
            `${hasCommit(config.workDir)} && ${hasIndex(config.workDir)} && echo present || echo missing`,
            5_000,
          );
          if ((probe.stdout ?? "").trim() === "present") {
            bakedCloneFound = true;
            break;
          }
        } catch {
          // transient — keep polling
        }
        await new Promise((r) => setTimeout(r, 5_000));
      }
      if (bakedCloneFound) {
        log.push("Baked clone present.");
      } else if (!config.skipBakedCloneWait) {
        log.push("Baked clone not found after 10 min — falling back to manual clone.");
      }

      if (bakedCloneFound) {
        // The prebake clones the default branch shallowly. branchName
        // might be (a) an existing remote branch (resume work) or (b)
        // a new branch to cut from baseBranch. Try (a); fall back to
        // (b). `checkout -B` is idempotent across re-runs.
        log.push(`Baked clone detected at ${config.workDir} — checking out ${branchName} (resume if exists, else cut from ${baseBranch}).`);
        // Discard any tree modifications left by the image build or the
        // in-flight boot-time prebake. The prebake runs `npm ci × 3` and
        // `nix build` in the background, and those can race ahead of this
        // checkout — `npm ci` regenerates package-lock.json on minor engine
        // drift, nix-build can stage shadow files inside the worktree, etc.
        // Without this reset, `git checkout -B` would refuse with
        // "Your local changes to the following files would be overwritten by
        // checkout" (observed on the doctor-agent daily-sync cron — the cron
        // always lands here because its scheduler uses a unique
        // conversationId per firing, so it never hits the reuse path).
        // Safe here because this fresh-VM branch only ever runs against a
        // brand-new sandbox whose tree mutations all come from automated
        // boot scripts — never user work. Interactive re-calls hit the
        // reuse path (above) which leaves the tree alone.
        // ALWAYS FETCH — never skip freshness. But only do the DESTRUCTIVE part
        // (reset --hard + checkout) when it would actually change something.
        //
        // Why: after a PVC clone from a snapshot, git sees stat-dirty index
        // entries, so `git reset --hard` rewrites the worktree and every file
        // gets a new mtime — even when content is byte-identical. Build systems
        // key on mtime, so that silently destroys the golden's most expensive
        // artifact. Measured 2026-08-29 on hyperswitch: 2113 .rs files restamped
        // at claim time, the prebuilt 4.85GB `router` (built 20:10) ended up
        // OLDER than its sources (20:52), and the prebake began a ~24-min
        // rebuild for a checkout that was literally `main -> main`.
        //
        // The trade this AVOIDS: skipping the fetch would keep the cache but
        // silently pin the agent to whatever commit the golden baked, so a stale
        // golden would serve stale code under the right branch name. Fetching
        // first keeps that honest — when the branch really has moved we take the
        // reset+checkout and the rebuild is legitimate work, not waste.
        const fetchState = await session.commands.run(
          `cd ${config.workDir} && ` +
          `git fetch origin ${branchName} 2>/dev/null && ` +
          `test "$(git rev-parse HEAD 2>/dev/null)" = "$(git rev-parse FETCH_HEAD 2>/dev/null)" && ` +
          `test -z "$(git status --porcelain 2>/dev/null)" && git update-ref refs/claw/origin/${branchName} FETCH_HEAD && echo current || echo stale`,
          60_000,
        ).catch(() => ({ stdout: "stale" }) as { stdout: string });
        if ((fetchState.stdout ?? "").trim() === "current") {
          log.push(
            `${branchName} already at origin tip with a clean tree — skipping reset/checkout ` +
            `(a reset here restamps every file and forces a full rebuild).`,
          );
        } else {
          const branchJobId = await session.commands.runDetached(
            `cd ${config.workDir} && ` +
            `git reset --hard HEAD 2>/dev/null; git clean -fd 2>/dev/null; ` +
            `(if git fetch origin ${branchName} 2>/dev/null; then ` +
            `git checkout -B ${branchName} FETCH_HEAD && git update-ref refs/claw/origin/${branchName} FETCH_HEAD; else ` +
            `git fetch origin ${baseBranch} && git checkout -B ${baseBranch} FETCH_HEAD && git update-ref refs/claw/origin/${baseBranch} FETCH_HEAD && git checkout -B ${branchName}; fi)`,
          );
          await pollUntilDone(branchJobId, `git fetch+checkout ${branchName}`, 60_000);
        }

        // Prebake (entrypoint runs npm ci × 3 + nix build .#xyne-space-services
        // in the background) drops /tmp/prebake-done when it finishes. Wait
        // for that marker before starting services / dev servers — otherwise
        // a claim that lands mid-prebake can hit half-installed node_modules
        // and `npm run dev` fails with random missing-module errors.
        //
        // CRITICAL: poll with SHORT commands. The workspace server uses
        // execSync (agent-workspace/src/main.ts:117), which blocks the
        // Node.js event loop for the duration of the shell call. A single
        // 10-min `commands.run` would freeze ALL other HTTP requests on
        // 8888 → sandbox-router returns "internal error" / "Could not
        // connect to backend sandbox" → claw's STALE_PATTERNS fire →
        // claim eviction storm. Instead: 2-sec probes in a JS loop, with
        // sleep on the claw side, so the event loop stays unblocked.
        if (!BACKGROUND_SETUP_ENABLED) {
        log.push("Waiting for prebake-done marker...");
        // 45-min budget covers the worst-case template cold-start
        // (hyperswitch's prebake gates prebake-done on services-up,
        // migrations-up, ucs-up, router-up — cargo cold build is
        // 25-35 min). xyne-spaces hits this marker within minutes;
        // the long ceiling only matters for slow templates.
        const prebakeDeadline = Date.now() + 45 * 60_000;
        let prebakeDone = false;
        let backendCrash = "";
        // How long we tolerate the backend NOT binding :3001 before treating it
        // as a hard crash (vs a slow-but-progressing build). Slow templates
        // (hyperswitch cabal/cargo) legitimately take many minutes, so only trip
        // this once services-up is present AND the backend dev log shows a fatal
        // startup error — a crash, not slow progress.
        const CRASH_GRACE_MS = 8 * 60_000;
        // DETERMINISTIC failures get a much shorter grace. A config-schema
        // rejection can never resolve by waiting — the backend re-reads the
        // same .env.local and fails identically every time — so holding the
        // agent for the full CRASH_GRACE_MS buys nothing. Measured 2026-08-29:
        // a claim whose mounted Secret still carried
        //     LIVEKIT_API_KEY=devkey
        // ("must not be the published development key") burned ~12 min before
        // reporting anything, 8 of which was this grace, and then handed the
        // agent a sandbox with no backend/dashboard. Slow-but-progressing
        // templates (hyperswitch cargo cold build, 25-35 min) never emit these
        // patterns, so they keep the long grace below.
        const FATAL_GRACE_MS = 90_000;
        const FATAL_PATTERNS = "Config validation error|must not be the published|is required";
        const startedWaitAt = Date.now();
        while (Date.now() < prebakeDeadline) {
          try {
            const probe = await session.commands.run(
              `test -f /tmp/prebake-done && echo done || echo pending`,
              5_000,
            );
            if ((probe.stdout ?? "").trim() === "done") {
              prebakeDone = true;
              break;
            }
            // Deterministic config rejections: check from ~90s. These cannot
            // clear by waiting, so there is nothing to be gained by the long
            // grace — and the agent gets an actionable message instead of a
            // silent "Executing tools…".
            const waited = Date.now() - startedWaitAt;
            if (waited > FATAL_GRACE_MS && waited <= CRASH_GRACE_MS) {
              const fatal = await session.commands.run(
                `grep -iE "${FATAL_PATTERNS}" /tmp/prebake-backend-dev.log 2>/dev/null | tail -4`,
                8_000,
              ).catch(() => ({ stdout: "" }) as { stdout: string });
              const f = (fatal.stdout ?? "").trim();
              if (f) { backendCrash = f; break; }
            }
            // Fast-fail on a DEFINITIVE backend crash so a bad golden bake (e.g.
            // env-schema drift: "DATABASE_URL is required") surfaces in ~8 min,
            // not after the full 45-min budget as a silent "Executing tools…".
            if (Date.now() - startedWaitAt > CRASH_GRACE_MS) {
              const diag = await session.commands.run(
                `nc -z 127.0.0.1 3001 && echo up || (echo down; ` +
                `grep -iE "Config validation error|is required|Error:|Cannot find|is not a function|EADDRINUSE" ` +
                `/tmp/prebake-backend-dev.log 2>/dev/null | tail -6)`,
                8_000,
              ).catch(() => ({ stdout: "" }) as { stdout: string });
              const out = (diag.stdout ?? "").trim();
              if (out.startsWith("down") && out.length > "down".length) {
                backendCrash = out.replace(/^down\s*/, "");
                break;
              }
            }
          } catch (err) {
            log.push(`prebake probe transient error (continuing): ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
          }
          await new Promise((r) => setTimeout(r, 5_000));
        }
        if (prebakeDone) {
          log.push("Prebake finished; proceeding to services + dev servers.");
        } else if (backendCrash) {
          // Loud, actionable failure instead of a silent timeout. Surface the
          // backend crash tail so the agent (and humans) see the real cause.
          log.push(
            `Backend failed to start in this sandbox — the baked backend is crashing on boot ` +
            `(likely a stale golden vs repo drift). Prebake never completed, so this dev sandbox ` +
            `is not fully usable. Backend error tail:\n${redactSecrets(backendCrash)}`,
          );
        } else {
          log.push("Warning: prebake didn't finish in 45min — proceeding anyway, expect possible npm errors.");
        }
        }
      } else {
        // Should never happen with the agent-workspace image (entrypoint
        // prebakes the clone), but kept as a safety net for older / bare
        // sandbox templates that haven't been migrated.
        const cloneCmd = cloneUnlessThereCommand(config, baseBranch);
        log.push(`No baked clone — cloning ${cleanRepoAddress(config.repoUrl ?? "")} (${baseBranch})...`);
        const cloneJobId = await session.commands.runDetached(cloneCmd);
        const cloned = await pollUntilDone(cloneJobId, "git clone", config.cloneTimeoutMs ?? 5 * 60_000);
        const aside = /^set aside (.+)$/m.exec(cloned?.stdout ?? "")?.[1];
        if (aside) lost = { note: [lost.note, `What an earlier clone that was cut off left in ${config.workDir} was moved to ${aside}.`].filter(Boolean).join(" ") };
        log.push("Cutting branch: " + branchName);
        const branchJobId = await session.commands.runDetached(
          // the clone may be from an earlier call, made for another base
          resumed
            ? checkoutAgainCommand(config.workDir, branchName, baseBranch, config.defaultBranch)
            : `cd ${config.workDir} && (git checkout ${branchName} 2>/dev/null || git checkout -b ${branchName})`,
        );
        await pollUntilDone(branchJobId, "git checkout", 60_000);
      }

      // Auxiliary repos: fetch + checkout user-overridable branches. The
      // prebake clones these alongside the primary; here we just refresh
      // them to the agent's requested branch. No-op when config has no
      // auxRepos (xyne-spaces and any other single-repo template).
      const auxNotes = await checkoutAuxBranches(session);
      if (auxNotes.length > 0) lost = { note: [lost.note, ...auxNotes].filter(Boolean).join(" ") };

      // Author every commit as the human who triggered this run, with
      // Xyne Spaces as committer. Runs across primary + aux workdirs.
      await configureGitIdentity(session, allWorkDirs, userEmail, userName, log);

      if (BACKGROUND_SETUP_ENABLED) {
        // the script's first step writes the status file
        const orchestratorScript = buildSetupOrchestratorScript(config);
        await session.commands.runDetached(orchestratorScript);
        log.push(
          "Services are starting in the background; preview/test tools will wait for them (status: ~/.sandbox-ready).",
        );
        return JSON.stringify({
          sessionId: session.id,
          branch: branchName,
          status: "syncing",
          ...push,
          ...lost,
          ports: config.ports || {},
          log: log.map(redactSecrets),
        });
      }

      const jobIds: Record<string, string> = {};

      for (const step of config.steps) {
        switch (step.type) {
          case "install": {
            // With baked node_modules in the kata-workspace image, npm ci is
            // mostly a verify+sync. --prefer-offline hits the local cache first,
            // --no-audit/--no-fund skip two network round-trips. Falls back to
            // verdaccio (in-cluster) when needed.
            for (const pkg of step.packages) {
              log.push(`npm install: ${pkg}...`);
              const cmd = step.cmd || `cd ${config.workDir}/${pkg} && npm ci --prefer-offline --no-audit --no-fund --no-progress --loglevel=error`;
              const jobId = await session.commands.runDetached(cmd);
              await pollUntilDone(jobId, `npm ci ${pkg}`, 10 * 60_000);
            }
            break;
          }

          case "services": {
            // Skip the launch if the prebake already started services
            // (entrypoint.sh drops `step.markerPath` when ports are up).
            // Trying to launch twice would fail with "address already
            // in use" on postgres/redis/etc.
            let alreadyRunning = false;
            if (step.markerPath) {
              try {
                const probe = await session.commands.run(
                  `test -f ${step.markerPath} && echo present || echo missing`,
                  5_000,
                );
                alreadyRunning = (probe.stdout ?? "").trim() === "present";
              } catch { alreadyRunning = false; }
            }
            if (alreadyRunning) {
              log.push("Services already running (prebake) — skipping launch.");
            } else {
              log.push("Starting services...");
              const jobId = await session.commands.runDetached(step.cmd);
              jobIds.services = jobId;
            }
            
            if (step.healthCheck) {
              const deadline = Date.now() + step.healthCheck.timeoutMs;
              let servicesReady = false;
              
              while (Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, step.healthCheck!.intervalMs));
                const healthResult = await session.commands.run(step.healthCheck.cmd, 15_000);
                
                if (step.healthCheck.successCondition === "all-healthy") {
                  const lines = healthResult.stdout.trim().split("\n").filter(Boolean);
                  if (lines.length > 0 && lines.every((l) => l.startsWith("Up") || l.includes("healthy"))) {
                    servicesReady = true;
                    log.push(`All ${lines.length} service(s) healthy.`);
                    break;
                  }
                  log.push(`Waiting for services... (${lines.length} containers seen)`);
                } else if (step.healthCheck.successCondition === "all-up") {
                  // Probe-script reports `all-up` on stdout when every
                  // expected port is bound (Nix process-compose path; no
                  // docker). Anything else means we're still waiting —
                  // log MISSING:<port> lines if the probe printed any.
                  const out = healthResult.stdout.trim();
                  if (out === "all-up") {
                    servicesReady = true;
                    log.push("All services listening.");
                    break;
                  }
                  const missing = out.split("\n").filter((l) => l.startsWith("MISSING:"));
                  log.push(`Waiting for services... ${missing.length ? missing.join(" ") : "(no ports bound yet)"}`);
                }
              }
              
              if (!servicesReady) {
                log.push("Warning: services may not be fully ready yet, proceeding anyway.");
              }
            }
            break;
          }

          case "devserver": {
            // Same skip-if-marker-present logic as the services step.
            // Prebake's npm-run-dev would still hold port 3001/5173, so a
            // second `npm run dev` would EADDRINUSE.
            let alreadyRunning = false;
            if (step.markerPath) {
              try {
                const probe = await session.commands.run(
                  `test -f ${step.markerPath} && echo present || echo missing`,
                  5_000,
                );
                alreadyRunning = (probe.stdout ?? "").trim() === "present";
              } catch { alreadyRunning = false; }
            }
            if (alreadyRunning) {
              log.push(`${step.name} already running (prebake) — skipping launch.`);
            } else {
              log.push(`Starting ${step.name}...`);
              const jobId = await session.commands.runDetached(`cd ${step.cwd} && ${step.cmd}`);
              jobIds[step.name] = jobId;
            }
            break;
          }

          case "run": {
            log.push(`Running: ${step.label}...`);
            const cwd = step.cwd || config.workDir;
            const jobId = await session.commands.runDetached(`cd ${cwd} && ${step.cmd}`);
            const status = await pollUntilDone(jobId, step.label, step.timeoutMs || 5 * 60_000);
            const tail = stepOutputTail(status.stdout);
            if (tail) log.push(tail);
            break;
          }
        }
      }

      await session.commands.run(`echo ready > "${SANDBOX_READY_FILE}"`, 5_000).catch(() => undefined);
      log.push("Setup complete.");

      return JSON.stringify({
        sessionId: session.id,
        branch: branchName,
        ...push,
        ...lost,
        ...jobIds,
        ports: config.ports || {},
        log: log.map(redactSecrets),
      });
    },
  };
  // only one setup at a time per chat and profile
  return withRepoSetupSingleFlight(tool, profileKey, getsSandbox(config) && Boolean(config.repoUrl || config.auxRepos?.length));
}

// Read-only git for the shared sbx-git sandbox: read ANY branch by ref without
// a checkout (so concurrent runs can read different branches safely). The runtime
// can't read `args` or the output: the data plane checks what git is asked and
// writes the command (private apps/claw-encryption/src/plane/git_read.rs).

/**
 * git-read — read-only git in the shared sbx-git sandbox. Lets an agent read a
 * specific branch by REF (never `git checkout`, which would corrupt the shared
 * working tree for other runs). Typical flow:
 *   git-read repo=xyne-spaces args="fetch --depth 1 origin <branch>"
 *   git-read repo=xyne-spaces args="grep -n '<pattern>' origin/<branch>"
 *   git-read repo=xyne-spaces args="show origin/<branch>:path/to/file"
 */
export const gitRead: ToolDefinition = {
  slug: "git-read",
  name: "Git Read (read-only)",
  description:
    "Read-only git in the shared read-only sandbox. Read ANY branch by ref WITHOUT checkout. " +
    "Allowed: fetch, show, grep, diff, log, ls-tree, ls-files, blame, branch, rev-parse, cat-file, shortlog, describe, tag. " +
    "To read a branch: args=\"fetch --depth 1 origin <branch>\" then args=\"grep -n '<pattern>' origin/<branch>\" or args=\"show origin/<branch>:<path>\". " +
    "Never checks out, writes, commits, or pushes.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      repo: { type: "string", description: "Repo dir under /workspace (e.g. 'xyne-spaces')." },
      args: {
        type: "string",
        description: "What follows `git` on a command line, a read-only subcommand first (e.g. grep -n 'two words' origin/main -- src). Quote what has spaces. No shell reads it: no pipes, variables or globs.",
      },
      sessionId: { type: "string", description: "Optional; defaults to the shared sbx-git session for this conversation." },
      timeoutMs: { type: "number", description: "Command timeout ms (default 60000)." },
    },
    required: ["repo", "args"],
  },
  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const repo = ((params["repo"] as string) || "").trim();
    const args = ((params["args"] as string) || "").trim();
    const timeoutMs = (params["timeoutMs"] as number | undefined) ?? 60_000;
    if (!repo || !/^[\w.-]+$/.test(repo) || /^\.+$/.test(repo)) return "Error: invalid repo name.";
    if (!args) return "Error: args required.";
    const explicit = params["sessionId"] as string | undefined;
    const storeKey = storeKeyFromContext(context);
    const session =
      (explicit ? await sessionById(explicit, context) : undefined) ??
      (storeKey ? await getSandboxSession(storeKey, context) : undefined);
    if (!session) return "Error: no sandbox session — call sandbox-repo-setup first.";
    const unusable = await sessionProblem(session, explicit ?? storeKey, context);
    if (unusable) return unusable;
    // The folder comes from the profile of the shared sandbox this session is: its extra repos
    // are name -> folder. /workspace/<repo> is where every other sandbox keeps a repo.
    const sharedKey = sessionProfile(session);
    const shared = sharedKey ? sharedSandboxes(await runRepoConfigs(context)).find((sandbox) => sandbox.profileKey === sharedKey) : undefined;
    const repoPath = shared?.repos.find((entry) => entry.name === repo)?.workDir ?? `/workspace/${repo}`;
    try {
      return (await callSealed(session, context, "git", { folder: repoPath.replace(/\/+$/, ""), args }, timeoutMs)).text;
    } catch (err) {
      if (isStaleSessionError(err)) {
        evictSession(session, storeKey);
        return sessionDied(session.id);
      }
      return sandboxErr(err);
    }
  },
};

// Creations of a shared sandbox that are under way, by its session key. Two runs that both find
// no shared sandbox share ONE creation, so one sandbox is made and its clone pass is started once.
const SHARED_SANDBOX_CREATING = new Map<string, Promise<Session>>();

/**
 * Resolve (create-or-reuse) the shared read-only sandbox that holds what the run asked for, and
 * return the read-only result message for the agent.
 *
 * There are two shared sandboxes, one for private repositories and one for public ones (a signed
 * repo list is all private or all public). Each is described by its own profile: the list it is
 * claimed with, the template it starts from and the folders it holds (shared-sandbox.ts). The run
 * gets the one whose list has the repository it asked for; a repository on neither list is not
 * available in a shared sandbox and the run is told so.
 *
 * All runs of an org share one session per shared sandbox, so there is no per-claim snapshot clone (the
 * cause of the rate-limit storm). The session is marked SHARED so the per-conversation ownership
 * check lets any run of the org use it, and READ-ONLY so nothing can be written or run in it.
 *
 * A shared sandbox starts empty: it has no key, and git-gateway serves it only once it is claimed.
 * So the clone is started HERE, right after the claim, and the run waits for the one repository
 * it asked for.
 */
async function resolveSbxGit(requestedRepo: string, context: ToolExecutionContext, reason?: string): Promise<string> {
  const { SBX_GIT } = await import("./repo-configs.js");

  // Every org's shared sandboxes are claimed with the same lists, so a list may only come from a profile
  // with NO workspace owner (one that ships in code, or an admin's row), never from a workspace's
  // own profile that carries the same key. The profiles the runtime gets from claw-auth carry
  // workspaceId on a workspace's own profile and nothing on the others. Until such a profile exists
  // no shared sandbox is used: none is created and no list is asked for.
  const configs = await runRepoConfigs(context);
  const picked = pickSharedSandbox(requestedRepo, configs);
  if (!picked.ok) return picked.error;
  const { sandbox, repo } = picked;
  const orgId = context.meta?.["orgId"]?.trim();
  if (!orgId) return "Error: The shared read-only sandbox needs the run's organisation, and this run has none.";
  const key = sharedSandboxSessionKey(sandbox.profileKey, orgId);

  // Operator-selected repo context (agent.config.sbxGitRepos → meta.sbxGitRepos,
  // JSON string array). Advisory scope surfaced to the agent in the result text.
  let focusRepos: string[] | undefined;
  const rawFocus = context.meta?.["sbxGitRepos"];
  if (rawFocus) {
    try {
      const parsed = JSON.parse(rawFocus);
      if (Array.isArray(parsed)) focusRepos = parsed.filter((r): r is string => typeof r === "string");
    } catch { /* malformed → treat as no scope */ }
  }

  // Bind this conversation's storeKey to the shared session too, so the
  // read/grep/find/ls tools (which default to the conversation's session)
  // operate on the shared sandbox without the agent having to pass the id explicitly.
  const callerKey = storeKeyFromContext(context);
  const bindCaller = async (session: Session): Promise<void> => {
    if (!callerKey || callerKey === key) return;
    // this run now works in the shared sandbox, not in the thread's one that can push
    const slot = await threadSlot(callerKey, context);
    if (slot !== callerKey) SESSION_STORE.delete(slot);
    SESSION_STORE.set(callerKey, session);
  };

  // The repository the run asked for has to be cloned before the agent is told it is there. The
  // first run in a new sandbox starts the clone pass; later ones wait for their repository's mark.
  const answer = async (session: Session): Promise<string> => {
    const ready = await ensureSharedRepoReady(session, repo, { timeoutMs: sandbox.cloneTimeoutMs });
    if (!ready.ok) return ready.error;
    return sharedSandboxResultMessage({ sandbox, repo, requested: requestedRepo, sessionId: session.id, focusRepos, reason });
  };

  // Reuse the live shared session if present + healthy.
  const existing = SESSION_STORE.get(key);
  if (existing) {
    const alive = await probeSession(existing, key).catch(() => false);
    if (alive) {
      await bindCaller(existing);
      try {
        return await answer(existing);
      } catch (err) {
        return sandboxErr(err);
      }
    }
    evictSession(existing, key);
    SHARED_SESSIONS.delete(existing.id);
  }

  // Claim the one shared read-only sandbox of this kind (it starts empty; see above).
  try {
    let creating = SHARED_SANDBOX_CREATING.get(key);
    if (!creating) {
      const started = (async (): Promise<Session> => {
        const client = makeClient(context, sandbox.template);
        const signed = gitScopeOptions(context, sandbox.profileKey, configs[sandbox.profileKey]!, { sharedSandbox: true });
        const session = await client.createSession({
          timeoutMs: SBX_GIT.sessionTimeoutMs,
          idleTimeoutMs: idleTimeoutForSessionCreation(context, undefined, 10 * 60 * 1000),
          template: sandbox.template,
          // Each shared sandbox has its own profile key and list (one list for the one
          // sandbox, whichever of its repos the caller asked about).
          gitScope: signed.gitScope,
        });
        // No owner → shared across the org's conversations; mark it so ownership checks pass.
        // remember its profile, so it is reused only for that profile
        rememberSession(key, session, sandbox.template, undefined, sandbox.profileKey, NO_LIST);
        SHARED_SESSIONS.set(session.id, orgId);
        READONLY_SESSIONS.add(session.id);
        await reportExperimentSandboxCreated(context, session, sandbox.template);
        return session;
      })();
      creating = started;
      SHARED_SANDBOX_CREATING.set(key, started);
      void started
        .catch(() => undefined)
        .finally(() => {
          if (SHARED_SANDBOX_CREATING.get(key) === started) SHARED_SANDBOX_CREATING.delete(key);
        });
    }
    const session = await creating;
    await bindCaller(session);
    return await answer(session);
  } catch (err) {
    return sandboxErr(err);
  }
}

// A writable per-repo sandbox couldn't be PROVISIONED. Grounded in the ACTUAL
// prod error (verified in logs): the kata claim never reaches Running —
//   "Error: Timed out waiting for sandbox <name> to reach Running phase."
// plus the codebase's own established transient/backend-unreachable signatures
// (STALE_PATTERNS via isStaleSessionError: could-not-connect-to-backend-sandbox,
// ECONNREFUSED/RESET, socket hang up, sandboxclaim-not-found).
// Deliberately does NOT match user-input errors — "Repository not found",
// "git fetch+checkout ... couldn't find remote ref", "No conversationId in
// context" — those pass through unchanged (no read-only fallback).
function isSandboxProvisioningFailure(result: string): boolean {
  if (!result.startsWith("Error")) return false;
  if (/timed out waiting for sandbox .* to reach running/i.test(result)) return true;
  if (/timed out waiting for sandboxclaim .* to bind/i.test(result)) return true;
  if (/making sandboxclaim .* took too long/i.test(result)) return true;
  // kata-sdk's queue of sandboxes to start is full
  if (/too many sandboxes are starting/i.test(result)) return true;
  return isStaleSessionError(new Error(result));
}

/** A failed result's first line. */
function provisioningFailure(result: string): string {
  return result.split("\n")[0]?.replace(/^Error:\s*/i, "").slice(0, 160) ?? "provisioning failed";
}

export const sandboxRepoSetup: ToolDefinition = {
  slug: "sandbox-repo-setup",
  name: "Sandbox Repository Setup",
  description:
    "Set up a workspace for one of the platform's configured repositories (REPO_CONFIGS). Read-first repositories " +
    "default to the shared read-only workspace; write:true claims a writable one. The repository is this agent's " +
    "pinned sandbox profile; an agent with no pin can only read a repository from the shared read-only workspace (repoName).",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      repoName: {
        type: "string",
        description:
          "Only for an agent with no pinned sandbox profile: a repository to read from the shared read-only workspace. " +
          "Ignored when the agent has a pinned profile; a writable workspace is always the pinned profile.",
      },
      write: {
        type: "boolean",
        description:
          "For read-first repositories, false uses the shared read-only workspace and true claims a writable workspace.",
      },
      branchName: {
        type: "string",
        description: "Branch to create/checkout. Required only when write=true. Name a new branch claw/<tag>/<short-name> with the tag your instructions give, unless the profile allows pushing others.",
      },
      sessionDurationMs: {
        type: "number",
        description: "Write-sandbox lifetime in ms (default and shortest: 12600000 = 3.5 hours; longest: 86400000 = 24 hours; an unused one goes sooner).",
      },
    },
    required: [],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const byRepo = await repoProfileFor(context);
    if (byRepo && "error" in byRepo) return byRepo.error;

    // A sandbox that can push (writable, or any profile sandbox) is always the agent's pinned
    // profile (agent.config.sandboxRepo), never one the model names. Only the shared read-only
    // sandbox may be pointed at another repository: repoName, and only when the agent has no pin.
    // That sandbox's lists are fetch-only, so nothing can be pushed from it.
    const pinnedRepo = byRepo?.key;
    const askedRepo = typeof params["repoName"] === "string" ? params["repoName"].trim() : "";
    const repoName = pinnedRepo ?? askedRepo;
    // the shared read-only sandbox's own list is never set up as a sandbox of its own, by name either
    if (isSharedSandboxProfileKey(askedRepo)) return sharedSandboxProfileError(askedRepo);
    const wantWrite = params["write"] === true;
    const requestedBranchName = params["branchName"] as string;
    const sessionDurationMs = params["sessionDurationMs"] as number | undefined;
    // Import here to avoid circular dependency
    const { isReadOnlyJob } = await import("./repo-configs.js");
    const repoConfigs = await runRepoConfigs(context);

    // ── Routing ──────────────────────────────────────────────────────────
    // 1. Always-read-only contexts → shared read-only sbx-git (no snapshot
    //    clone): scheduled/automation runs and forceReadOnly (reviewer) agents.
    // `allowWriteInReadOnlyJob` (per-agent opt-in, propagated from
    // agent.config.allowWriteInReadOnlyJob) lets an automation/scheduled run
    // escalate to a writable sandbox on write:true — e.g. an agent implementing
    // a fix + opening a PR unattended. This is the SAME flag
    // that opts out of the tool-palette stripping in run.ts (processTask); we
    // honor it here too so both halves of read-only enforcement stay in sync
    // (previously it only affected the tool palette, leaving the sandbox routing
    // read-only). It ONLY relaxes the isReadOnlyJob force; `forceReadOnlySandbox`
    // (reviewer agents) still wins unconditionally. Default-off.
    const allowWriteInReadOnlyJob = context.meta?.["allowWriteInReadOnlyJob"] === "true";
    const profile = pinnedRepo ? repoConfigs[pinnedRepo] : undefined;
    if (profile && !profile.repoUrl && context.meta?.["forceReadOnlySandbox"] !== "true") {
      // the pinned repo name is the profile key the signed list is asked for
      const result = await makeRepoSetupTool(profile, pinnedRepo!)
        .execute(sessionDurationMs ? { sessionDurationMs } : {}, context)
        .catch(sandboxErr);
      // no room for it now: the run is deferred, as for a repository's sandbox below
      if (isSandboxProvisioningFailure(result) && isSandboxUnavailableDeferEnabled()) return formatSandboxUnavailable(provisioningFailure(result));
      return result;
    }
    const forcedReadOnly =
      (isReadOnlyJob(context.meta?.["eventType"], context.meta?.["conversationId"]) && !allowWriteInReadOnlyJob) ||
      context.meta?.["forceReadOnlySandbox"] === "true";
    if (forcedReadOnly) {
      if (!repoName) return NO_PIN_ERROR;
      return resolveSbxGit(repoName, context);
    }

    // no pin: read-only access to a repository on the shared read-only sandbox's list, nothing more
    if (pinnedRepo === undefined) {
      if (wantWrite || !askedRepo) return NO_PIN_ERROR;
      return resolveSbxGit(askedRepo, context);
    }

    const config = repoConfigs[pinnedRepo];

    // 2. Per-repo READ-FIRST (config.readFirst, e.g. xyne-spaces): default every
    //    interactive run to read-only sbx-git; only claim a writable golden dev
    //    sandbox on explicit write:true. This is what removes the default
    //    snapshot clones that tripped GCP's per-snapshot op-rate limit. Repos
    //    WITHOUT readFirst fall through to legacy behavior (writable clone).
    if (config?.readFirst === true && !wantWrite) {
      return resolveSbxGit(repoName, context);
    }

    // 3. Provision a writable dev sandbox (golden clone). Reached when a
    //    read-first repo asked write:true, OR a non-read-first (legacy) repo.
    if (!config) {
      const availableRepos = Object.keys(repoConfigs).filter((key) => !isSharedSandboxProfileKey(key)).join(", ");
      return `Error: Repository '${repoName}' not found. Available repos: ${availableRepos}`;
    }
    // branchName is now optional in the schema (read-first calls don't pass it).
    // On the writable path, default a missing branch to the repo's defaultBranch
    // so a non-read-first (legacy) repo — or a write:true call that forgot the
    // branch — still provisions cleanly instead of erroring. The agent can cut a
    // feature branch afterwards via sandbox-run before pushing.
    const effectiveBranch = requestedBranchName || config.defaultBranch;
    if (!isSafeGitRef(effectiveBranch)) {
      return "Error: Invalid branch name.";
    }

    // On-demand write sandbox lifetime: per-repo writeSessionTimeoutMs when set,
    // else the repo's normal sessionTimeoutMs; at least CONVERSATION_SANDBOX_MS.
    const writeSessionMs = sessionDurationMs ?? config.writeSessionTimeoutMs ?? config.sessionTimeoutMs;

    // Short idle release for write sandboxes when configured (xyne-spaces = 10 min):
    // override the repo's idleTimeoutMs so the write sandbox auto-destroys after
    // inactivity. Repos without writeIdleTimeoutMs keep their normal idle behavior.
    const writeConfig = config.writeIdleTimeoutMs
      ? { ...config, idleTimeoutMs: config.writeIdleTimeoutMs }
      : config;

    // Force the correct template for repo setup (override config to avoid warmpool)
    const enhancedContext = {
      ...context,
      config: {
        ...context.config,
        "KATA_TEMPLATE": config.template  // Force the repo's template, bypass warmpool
      }
    };

    // Create a temporary tool using the factory and execute it
    // repoName is this profile's key, so the sandbox gets that profile's signed list
    const repoTool = makeRepoSetupTool(writeConfig, repoName);
    let result: string;
    try {
      result = await repoTool.execute(
        { branchName: effectiveBranch, ...(writeSessionMs ? { sessionDurationMs: writeSessionMs } : {}) },
        enhancedContext,
      );
    } catch (err) {
      result = sandboxErr(err);
    }

    // Fallback: if the WRITABLE per-repo sandbox could not be provisioned (claim
    // never reached Running / no schedulable warm pod / backend unreachable),
    // serve the repo READ-ONLY from the shared sbx-git sandbox instead of
    // returning "unable to get machine". The agent can still read/grep the code;
    // resolveSbxGit marks the session READ-ONLY so readOnlyGuard rejects any
    // write/run/build against it. Only genuine provisioning failures trigger this
    // — bad-branch / repo-not-found errors pass through unchanged.
    if (isSandboxProvisioningFailure(result)) {
      const firstLine = provisioningFailure(result);
      // Flag-gated (SANDBOX_UNAVAILABLE_DEFER, default ON; =false restores the
      // old behaviour): instead of silently
      // substituting a read-only session — which lets a write-needing agent
      // "succeed" with an unusable sandbox, conclude it cannot work, and end the
      // run with NO retry signal (forcing a human to re-tag) — emit a stable
      // `sandbox_unavailable` sentinel. custom-tools.ts turns this into a typed
      // SandboxUnavailableError, run.ts ends the run with error:"sandbox_unavailable",
      // and claw-auth run-recovery defers + auto-resumes once a SandboxClaim binds.
      // See apps/xyne-claw/docs/sbx-availability-signal.md.
      if (isSandboxUnavailableDeferEnabled()) {
        return formatSandboxUnavailable(firstLine);
      }
      const reason =
        `the writable dev sandbox could NOT be provisioned right now (${firstLine}) — likely no capacity for a fresh machine.`;
      const ro = await resolveSbxGit(repoName, context, reason);
      // Only substitute the read-only fallback if it actually came up; otherwise
      // return the original provisioning error so the failure isn't masked.
      if (!ro.startsWith("Error")) return ro;
    }
    return result;
  },
};

function isSafeGitRef(value: string): boolean {
  return value.length > 0 && value.length <= 255 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
    !value.includes("..") && !value.includes("//") && !value.endsWith(".") && !value.endsWith("/");
}

/**
 * Destroy a sandbox session and free its resources.
 */
export const sandboxDestroy: ToolDefinition = {
  slug: "sandbox-destroy",
  name: "Sandbox Destroy Session",
  description: "Destroy a sandbox session and free all associated resources. Always call this when done.",
  source: "custom:sandbox",
  configSchema: SANDBOX_CONFIG_SCHEMA,
  inputSchema: {
    type: "object",
    properties: {
      sessionId: {
        type: "string",
        description: "Session ID returned by sandbox-create",
      },
    },
    required: ["sessionId"],
  },

  async execute(params, context) {
    if (!context) return "Error: No execution context available.";
    const sessionId = params["sessionId"] as string;
    const storeKey = storeKeyFromContext(context);

    const byId = await sessionById(sessionId, context);
    const lookupKey = byId ? sessionId : storeKey;
    const session = byId ?? (storeKey ? await getSandboxSession(storeKey, context) : undefined);
    if (!session) return `Error: Session ${sessionId} not found or already destroyed.`;
    const problem = await sessionProblem(session, lookupKey, context);
    if (problem) return problem;
    const roDestroy = readOnlyGuard(session, { destroy: true });
    if (roDestroy) return roDestroy;

    let destroyError: string | undefined;
    try {
      await session.destroy();
    } catch (err) {
      destroyError = err instanceof Error ? err.message : String(err);
    }
    evictSession(session, storeKey);
    if (destroyError) {
      return JSON.stringify({ sessionId, destroyed: false, evicted: true, error: destroyError });
    }
    return JSON.stringify({ sessionId, destroyed: true });
  },
};
