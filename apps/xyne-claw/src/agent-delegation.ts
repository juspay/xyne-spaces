/**
 * Agent-to-Agent (A2A) delegation — the "one heavy loop at a time" governor
 * and the callable-agent tool factory.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * WHY THIS IS SEPARATE FROM SUBAGENTS (subagent-tools.ts)
 * ─────────────────────────────────────────────────────────────────────────
 * Subagents are CHEAP and PARALLEL by design:
 *   - makeSubagentTool() tags each tool "[Subagent — nested LLM run, expensive]"
 *     and tells the parent to BATCH them / fire them in ONE turn so they run
 *     concurrently.
 *   - identical (subagent, question) pairs SHARE one in-flight promise
 *     (subagentResultCache), so fan-out is close to free.
 *
 * Callable AGENTS are the opposite: each is a FULL agent loop with its own
 * system prompt, toolset, MCP servers and provider — a genuinely heavy,
 * expensive nested run. So the governance is inverted:
 *   - CONCURRENCY (default 1): at most one agent delegation runs at a time per
 *     parent run — if the model fires two in one turn they SERIALIZE behind a
 *     mutex. Orchestrator-tier runs get CONCURRENCY_ORCHESTRATOR: fanning a
 *     multi-part request out to N specialists costs the slowest one, not the
 *     sum. Over it, and over CONCURRENCY_PER_POD for all runs of this pod
 *     together, a delegation waits its turn.
 *   - DEPTH CAP (default 1): a callee cannot itself delegate to another agent.
 *     No A → B → C. (Subagents already forbid nesting; this is the A2A analog.)
 *   - COUNT BUDGET: a hard cap on total delegations per parent run.
 *   - CYCLE GUARD: an agent already on the delegation stack cannot be called
 *     again (no A → A, and at higher caps no A → B → A).
 *   - Tool tag: batch INDEPENDENT calls in one turn (they run in parallel when
 *     concurrency allows); go sequential only when one task needs another's output.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * WHERE THIS PLUGS IN (production wiring)
 * ─────────────────────────────────────────────────────────────────────────
 *  1. claw-auth  (xyne-claw-auth/backend/src/routes/run.ts): resolve the
 *     agents the running agent is ALLOWED to delegate to. Standard callers get
 *     full, grant-approved `CallableAgentSpec[]` rows. Orchestrator-tier callers
 *     get lightweight specs and a generic `call-agent` tool; the selected
 *     callee's full spec is fetched from claw-auth at execute time after the
 *     resolver re-checks authorization server-side.
 *  2. xyne-claw  (routes/run.ts + agent.ts tool assembly): call
 *     buildCallableAgentTools() alongside buildSubagentTools() and splice the
 *     result into the parent palette (and the global `tools:[...]` allowlist).
 *  3. The NestedAgentRunner is wired to spawn a fresh pi agent session seeded
 *     from the callee agent definition — mirroring makeSubagentTool's
 *     createAgentSession() call — running a SINGLE blocking session.prompt().
 *     The parent's tool `execute()` awaits it: that await IS the
 *     "pause → wait for result → resume" the feature asks for.
 *
 * This module has NO runtime dependency on the pi packages so it stays unit-
 * testable in isolation (outside a run it just doesn't seal the task). `CallableAgentTool` is structurally compatible with
 * pi's `ToolDefinition` (name/label/description/parameters/execute), so the
 * factory output drops straight into the parent tool array.
 */

import { track, type ChildTaskRegistry } from "./child-tasks.js";
import { currentDataPlaneRun, sealArgsFor } from "./data-plane.js";
import { isValidFollowUpHandle } from "./subagent-followup.js";

// ── Structural tool shape (compatible with pi ToolDefinition) ──────────────

export interface ToolResultContent {
  content: Array<{ type: "text"; text: string }>;
  details: Record<string, unknown>;
  isError?: boolean;
}

export interface CallableAgentTool {
  name: string;
  label: string;
  description: string;
  progressLabels?: string[];
  parameters: unknown;
  execute(toolCallId: string, params: unknown): Promise<ToolResultContent>;
}

// ── Wire contract ──────────────────────────────────────────────────────────

/** How the callee run is attributed. Default 'user' = callee runs under the
 *  SAME human user as the top-level run (a callee can never exceed what the
 *  human is already allowed — contains the confused-deputy risk). 'callee_app'
 *  runs it under the callee agent's own app identity (opt-in, per grant). */
export type DelegationIdentityMode = "user" | "callee_app";

/** A full agent the running agent is allowed to delegate to. Resolved by
 *  claw-auth from the `agents` table + RBAC grant and forwarded in /run. */
export interface CallableAgentSpec {
  slug: string;
  name: string;
  description: string;
  systemPrompt: string;
  agentConfig?: Record<string, unknown>;
  /** The callee's tier; absent from older claw-auth builds (read as standard). */
  delegationTier?: "standard" | "orchestrator";
  /** Tool param the parent fills with the delegated task. Defaults to "task". */
  paramName?: string;
  paramDescription?: string;
  model?: string;
  provider?: string;
  providerOrder?: string[];
  providerConfigs?: Record<string, { apiKey: string; model: string; baseUrl?: string; authType?: string; reasoningEffort?: string }>;
  subagentProviders?: Record<string, string>;
  customSubagents?: Array<{
    name: string;
    description: string;
    progressLabels: string[];
    systemPrompt: string;
    paramName: string;
    paramDescription: string;
    tools: { direct?: string[]; custom?: string[] };
    mcpInstanceMap?: Record<string, string>;
    skills: Array<{ slug: string; name: string; description: string; content: string }>;
  }>;
  skills?: Array<{
    slug?: string;
    name: string;
    description?: string;
    content: string;
    files?: Array<{ relativePath: string; content: string; contentType?: string | null }>;
  }>;
  sessionToken?: string;
  spacesAppId?: string | null;
  identityMode?: DelegationIdentityMode;
  progressLabels?: string[];
}

export interface CallableAgentLightSpec {
  slug: string;
  name: string;
  description: string;
  /** Tool param the parent fills with the delegated task. Defaults to "task". */
  paramName?: string;
  paramDescription?: string;
  identityMode?: DelegationIdentityMode;
  progressLabels?: string[];
}

/** Injected implementation that actually runs the callee agent loop. In prod
 *  this spawns a nested pi session seeded from `spec` and returns the callee's
 *  final assistant text. In tests/POT a stub simulates the callee. */
export type NestedAgentRunner = (args: {
  spec: CallableAgentSpec;
  question: string;
  /** Depth at which the callee will run (parent depth + 1). */
  depth: number;
  /** Governor to hand the callee so ITS own delegation attempts are governed
   *  (and, at the depth cap, refused). */
  childGovernor: AgentDelegationGovernor;
  /** The spawning tool call. The runner keys the callee's trace on it so the
   *  child run nests under this row in the caller's debug tree. */
  toolCallId: string;
  /** Resume the callee session this handle names instead of starting cold. */
  followUpId?: string;
  signal?: AbortSignal;
  onProgress?: (label: string) => void;
}) => Promise<{ text: string; toolsUsed?: string[]; followUpId?: string }>;

/** Runtime wiring handed to the delegation tools. All optional: without a
 *  registry `run_in_background` is not exposed, and without a signal the only
 *  cancellation is the per-call one the tool creates for itself. */
export interface DelegationToolOpts {
  signal?: AbortSignal;
  onProgress?: (label: string) => void;
  /** Present on the top-level run only, where results can be drained back. */
  registry?: ChildTaskRegistry;
}

// ── Observability ───────────────────────────────────────────────────────────

export type DelegationEventKind =
  | "requested"     // parent asked to delegate
  | "blocked"       // refused by a guard (depth / budget / cycle)
  | "queued"        // waiting for a free slot (this run's or this pod's)
  | "started"       // callee loop began
  | "completed"     // callee loop returned
  | "failed";       // callee loop threw

export interface DelegationEvent {
  ts: number;
  kind: DelegationEventKind;
  caller: string;
  callee: string;
  depth: number;
  reason?: string;
  detail?: string;
}

export type DelegationEventSink = (ev: DelegationEvent) => void;

// ── Config ──────────────────────────────────────────────────────────────────

export interface DelegationGovernorOptions {
  /** Max delegation depth. 1 = a callee cannot delegate further. */
  maxDepth?: number;
  /** Hard cap on total delegations across the whole parent run. */
  maxDelegationsPerRun?: number;
  /** How many delegations may run at once. Defaults to A2A_DEFAULTS.CONCURRENCY
   *  (1 = serialize). Orchestrator-tier runs pass CONCURRENCY_ORCHESTRATOR so
   *  independent parallel tool_use blocks actually run in parallel. */
  concurrency?: number;
  /** Depth of THIS governor (0 at the top-level run). */
  depth?: number;
  /** Slugs already on the delegation stack (for the cycle guard). */
  visited?: string[];
  /** Slug of the agent that owns this governor (the caller at this level). */
  ownerSlug?: string;
  onEvent?: DelegationEventSink;
  /** Shared across the whole run tree so the count budget is global, not
   *  per-level. Created internally when omitted. */
  sharedCounter?: { count: number };
}

export const A2A_DEFAULTS = {
  MAX_DEPTH: 1,
  MAX_DELEGATIONS_PER_RUN: 3,
  MAX_DELEGATIONS_PER_RUN_ORCHESTRATOR: 20,
  CONCURRENCY: 1, // fixed: agents are heavy; one loop at a time.
  CONCURRENCY_ORCHESTRATOR: 8,
  CONCURRENCY_PER_POD: 40,
} as const;

/** At most `limit` calls at once; the others wait, first come first served. */
class Slots {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(readonly limit: number) {}

  async run<T>(onQueued: () => void, fn: () => Promise<T>): Promise<T> {
    if (this.active < this.limit) this.active += 1;
    else {
      onQueued();
      // The call that ends hands its slot on.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

/** The delegations of every run on this pod. A callee can't delegate (MAX_DEPTH), so a waiting one never waits on itself. */
const podSlots = new Slots(A2A_DEFAULTS.CONCURRENCY_PER_POD);

/**
 * Bounds for the per-agent, per-run delegation budget. The default
 * (A2A_DEFAULTS.MAX_DELEGATIONS_PER_RUN) applies when an agent has not set a
 * value. The upper bound is a cost/blast-radius guard: each delegation is a full
 * nested agent run, so an unbounded budget could fan out an expensive tree.
 * Keep these values in sync with the dashboard behaviour-config helper
 * (apps/dashboard/src/services/claw/behaviourConfig.ts).
 */
export const MAX_DELEGATIONS_PER_RUN_BOUNDS = {
  MIN: 1,
  MAX: 25,
  DEFAULT: A2A_DEFAULTS.MAX_DELEGATIONS_PER_RUN,
} as const;

/**
 * Coerce an untrusted config value (from an agent's free-form config bag) into a
 * valid delegation budget. Non-integers, out-of-range, and missing values fall
 * back to the default; in-range values are clamped to [MIN, MAX].
 */
export function clampMaxDelegationsPerRun(
  value: unknown,
  fallback: number = MAX_DELEGATIONS_PER_RUN_BOUNDS.DEFAULT,
): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    return fallback;
  }
  return Math.min(
    MAX_DELEGATIONS_PER_RUN_BOUNDS.MAX,
    Math.max(MAX_DELEGATIONS_PER_RUN_BOUNDS.MIN, n),
  );
}

/**
 * Per-parent-run governor. One instance is created for the top-level run and
 * threaded through progressCtx. `childGovernor()` produces the governor handed
 * to a callee so the whole tree shares one count budget and one visited stack.
 */
export class AgentDelegationGovernor {
  readonly maxDepth: number;
  readonly maxDelegationsPerRun: number;
  readonly depth: number;
  readonly ownerSlug: string;
  private readonly visited: Set<string>;
  private readonly onEvent: DelegationEventSink | undefined;
  private readonly sharedCounter: { count: number };

  private readonly slots: Slots;
  /** How many of this run's delegations may run at once (see A2A_DEFAULTS). */
  readonly concurrency: number;

  constructor(opts: DelegationGovernorOptions = {}) {
    this.maxDepth = opts.maxDepth ?? A2A_DEFAULTS.MAX_DEPTH;
    this.maxDelegationsPerRun = opts.maxDelegationsPerRun ?? A2A_DEFAULTS.MAX_DELEGATIONS_PER_RUN;
    this.concurrency = opts.concurrency ?? A2A_DEFAULTS.CONCURRENCY;
    this.slots = new Slots(this.concurrency);
    this.depth = opts.depth ?? 0;
    this.ownerSlug = opts.ownerSlug ?? "root";
    this.visited = new Set(opts.visited ?? []);
    this.onEvent = opts.onEvent;
    this.sharedCounter = opts.sharedCounter ?? { count: 0 };
  }

  /** True when this level is allowed to expose callable-agent tools at all.
   *  At the depth cap we expose NONE, so a callee never even sees a delegate
   *  tool — the cleanest way to enforce depth=1. */
  canExposeDelegationTools(): boolean {
    return this.depth < this.maxDepth;
  }

  get delegationsUsed(): number {
    return this.sharedCounter.count;
  }

  emit(ev: DelegationEvent): void {
    try {
      this.onEvent?.(ev);
    } catch {
      /* observability must never break the run */
    }
  }

  /** Pre-flight authorization for a single delegation. Returns a machine- and
   *  human-readable reason on refusal so the parent tool can hand it back to
   *  the LLM instead of throwing. */
  canDelegate(calleeSlug: string): { ok: true } | { ok: false; reason: string } {
    if (this.depth >= this.maxDepth) {
      return {
        ok: false,
        reason: `depth cap reached (maxDepth=${this.maxDepth}); a delegated agent cannot itself delegate.`,
      };
    }
    if (this.sharedCounter.count >= this.maxDelegationsPerRun) {
      return {
        ok: false,
        reason: `delegation budget exhausted (${this.maxDelegationsPerRun} per run). Finish with the information you have.`,
      };
    }
    if (this.visited.has(calleeSlug) || this.ownerSlug === calleeSlug) {
      return {
        ok: false,
        reason: `cycle guard: '${calleeSlug}' is already on the delegation stack.`,
      };
    }
    return { ok: true };
  }

  /** Reserve one unit of the count budget. Call AFTER canDelegate() passes and
   *  BEFORE running, so two racing calls can't both slip past the budget. */
  reserve(): void {
    this.sharedCounter.count += 1;
  }

  /** Run `fn` when this run and this pod each have a free slot, signalling `queued` when it has to wait. */
  runExclusive<T>(onQueued: () => void, fn: () => Promise<T>): Promise<T> {
    return this.slots.run(onQueued, () => podSlots.run(onQueued, fn));
  }

  /** Governor to hand a callee running at depth+1. Shares the count budget and
   *  extends the visited stack with the callee's slug. */
  childGovernor(calleeSlug: string): AgentDelegationGovernor {
    return new AgentDelegationGovernor({
      maxDepth: this.maxDepth,
      maxDelegationsPerRun: this.maxDelegationsPerRun,
      concurrency: this.concurrency,
      depth: this.depth + 1,
      ownerSlug: calleeSlug,
      visited: [...this.visited, calleeSlug],
      ...(this.onEvent ? { onEvent: this.onEvent } : {}),
      sharedCounter: this.sharedCounter,
    });
  }
}

// ── Tool factory ────────────────────────────────────────────────────────────

/** Flipped counterpart of the "[Subagent … batch/parallel]" tag. Tells the
 *  parent LLM that agents are heavy and must be called one at a time. */
export function callableAgentDescription(spec: CallableAgentSpec): string {
  return (
    `[Agent delegation — heavyweight full agent loop] Delegate a self-contained task to the '${spec.name}' agent. ${spec.description} ` +
    `Delegate to AT MOST ONE agent at a time and do NOT batch agent calls in a single turn — ` +
    `each runs a full, expensive agent loop and they are serialized. Wait for the result before deciding whether another delegation is needed.`
  );
}

const paramSchema = (spec: CallableAgentSpec, withBackground: boolean): unknown => ({
  type: "object",
  additionalProperties: false,
  required: [spec.paramName ?? "task"],
  properties: {
    [spec.paramName ?? "task"]: {
      type: "string",
      description:
        spec.paramDescription ??
        `The complete, self-contained task for ${spec.name}. Include all context it needs — it does not see this conversation.`,
    },
    session_id: {
      type: "string",
      description:
        `Optional. To ask ${spec.name} a follow-up WITH the full context of a previous call, pass the session_id that call returned. Omit to start a fresh session.`,
    },
    ...(withBackground
      ? {
          run_in_background: {
            type: "boolean",
            description:
              `Run ${spec.name} in the BACKGROUND (non-blocking). You get an immediate acknowledgement and keep working; its answer is delivered to you automatically before you finish your reply. Do NOT poll for it.`,
          },
        }
      : {}),
  },
});

/** The task the model writes for a callee arrives as a marker, which the callee's own model call fills. */
function sealTask(tool: string, paramName: string): void {
  if (currentDataPlaneRun()) sealArgsFor(tool, { type: "object", properties: { [paramName]: { type: "string" } } });
}

/** Reads the two control params shared by both delegation tool shapes. A
 *  malformed handle starts a fresh session rather than failing the call. */
function readDelegationControls(
  raw: Record<string, unknown> | null | undefined,
  opts: DelegationToolOpts,
): { followUpId?: string; background?: boolean } {
  const handle = raw?.["session_id"];
  return {
    ...(isValidFollowUpHandle(handle) ? { followUpId: handle } : {}),
    ...(raw?.["run_in_background"] === true && opts.registry ? { background: true } : {}),
  };
}

async function runGovernedDelegation(args: {
  spec: CallableAgentSpec;
  question: string;
  governor: AgentDelegationGovernor;
  runner: NestedAgentRunner;
  toolCallId: string;
  followUpId?: string | undefined;
  background?: boolean;
  opts?: DelegationToolOpts;
}): Promise<ToolResultContent> {
  const { spec, question, governor, runner, toolCallId, followUpId, background, opts = {} } = args;
  const caller = governor.ownerSlug;
  governor.emit({
    ts: Date.now(),
    kind: "requested",
    caller,
    callee: spec.slug,
    depth: governor.depth,
    detail: question.slice(0, 120),
  });

  // 1) Pre-flight guards (depth / budget / cycle). Hand refusals back to
  //    the LLM as tool output — never throw — so it can adapt.
  const verdict = governor.canDelegate(spec.slug);
  if (!verdict.ok) {
    governor.emit({
      ts: Date.now(), kind: "blocked", caller, callee: spec.slug, depth: governor.depth, reason: verdict.reason,
    });
    return {
      isError: true,
      content: [{ type: "text", text: `Delegation to '${spec.name}' refused: ${verdict.reason}` }],
      details: {},
    };
  }

  // 2) Reserve budget, then serialize behind the concurrency-1 mutex.
  governor.reserve();

  // Per-call cancellation: the run's signal stops every delegation, this stops
  // just this callee, so `task-stop` can kill one slow agent and leave the
  // others fanned out alongside it running.
  const callAbort = new AbortController();
  if (opts.signal?.aborted) callAbort.abort();
  else opts.signal?.addEventListener("abort", () => callAbort.abort(), { once: true });

  const invoke = async (): Promise<{ text: string; toolsUsed?: string[]; followUpId?: string }> =>
    governor.runExclusive(
      () => {
        governor.emit({
          ts: Date.now(), kind: "queued", caller, callee: spec.slug, depth: governor.depth,
        });
      },
      async () => {
        // Stopped while it waited: don't start it.
        if (callAbort.signal.aborted) throw new Error("the delegation was stopped before it started");
        governor.emit({
          ts: Date.now(), kind: "started", caller, callee: spec.slug, depth: governor.depth,
        });
        const childGovernor = governor.childGovernor(spec.slug);
        const out = await runner({
          spec,
          question,
          depth: governor.depth + 1,
          childGovernor,
          toolCallId,
          ...(followUpId ? { followUpId } : {}),
          signal: callAbort.signal,
          ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
        });
        governor.emit({
          ts: Date.now(), kind: "completed", caller, callee: spec.slug, depth: governor.depth,
          detail: `${out.text.length} chars`,
        });
        return out;
      },
    );

  // 3) Background: hand the parent an immediate ack and let the drain loop in
  //    runTask deliver the answer. Budget is already reserved, so a detached
  //    delegation still counts against the run.
  if (background && opts.registry) {
    const detached = invoke().then(
      (out) => ({
        content: [{ type: "text" as const, text: out.text }],
        details: out.followUpId ? { session_id: out.followUpId } : {},
      }),
      (err: unknown) => {
        // The blocking path emits this from its catch. A detached one has none,
        // and a delegation missing from the event stream reads as never run.
        governor.emit({
          ts: Date.now(),
          kind: "failed",
          caller,
          callee: spec.slug,
          depth: governor.depth,
          reason: err instanceof Error ? err.message : String(err),
        });
        throw err;
      },
    );
    track(opts.registry, {
      taskId: toolCallId,
      kind: "agent",
      name: spec.slug,
      question,
      startedAt: Date.now(),
      promise: detached,
      cancel: () => callAbort.abort(),
    });
    return {
      content: [{
        type: "text",
        text:
          `Started "${spec.name}" in the background (task ${toolCallId}). It is running now — ` +
          `continue with other work. Its answer will be delivered to you automatically before you ` +
          `finish your reply; do NOT block on it or poll for it.`,
      }],
      details: { taskId: toolCallId, background: true },
    };
  }

  try {
    const result = await invoke();
    const followUpFooter = result.followUpId
      ? `\n\n---\n_Follow-up:_ to ask ${spec.name} another question WITH the full context of this run, call \`call-agent\` again with \`session_id: "${result.followUpId}"\`. Omit it to start fresh.`
      : "";
    return {
      content: [{ type: "text", text: `${result.text}${followUpFooter}` }],
      details: result.followUpId ? { session_id: result.followUpId } : {},
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    governor.emit({
      ts: Date.now(), kind: "failed", caller, callee: spec.slug, depth: governor.depth, reason: msg,
    });
    return { isError: true, content: [{ type: "text", text: `Delegation to '${spec.name}' failed: ${msg}` }], details: {} };
  }
}

/**
 * Build one callable-agent tool per allowed callee. Returns [] when this
 * governor is at the depth cap (so a callee never receives delegate tools).
 */
export function buildCallableAgentTools(
  specs: CallableAgentSpec[],
  governor: AgentDelegationGovernor,
  runner: NestedAgentRunner,
  opts: DelegationToolOpts = {},
): CallableAgentTool[] {
  if (!governor.canExposeDelegationTools()) return [];
  if (!specs || specs.length === 0) return [];

  return specs.map((spec) => {
    const paramName = spec.paramName ?? "task";
    const name = `ask_${spec.slug.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    sealTask(name, paramName);
    return {
      name,
      label: spec.name,
      description: callableAgentDescription(spec),
      progressLabels: spec.progressLabels ?? [`Delegating to ${spec.name}…`],
      parameters: paramSchema(spec, opts.registry !== undefined),
      async execute(_toolCallId: string, params: unknown): Promise<ToolResultContent> {
        const raw = params as Record<string, unknown> | null | undefined;
        const question = String(raw?.[paramName] ?? "").trim();
        return runGovernedDelegation({
          spec,
          question,
          governor,
          runner,
          toolCallId: _toolCallId,
          ...readDelegationControls(raw, opts),
          opts,
        });
      },
    };
  });
}

export function buildOrchestratorCallableAgentTool(
  specs: CallableAgentLightSpec[],
  governor: AgentDelegationGovernor,
  hydrateSpec: (calleeSlug: string) => Promise<CallableAgentSpec>,
  runner: NestedAgentRunner,
  opts: DelegationToolOpts = {},
): CallableAgentTool[] {
  if (!governor.canExposeDelegationTools()) return [];
  if (!specs || specs.length === 0) return [];

  const bySlug = new Map(specs.map((spec) => [spec.slug, spec]));
  const available = specs.map((spec) => spec.slug).sort();
  sealTask("call-agent", "task");
  return [{
    name: "call-agent",
    label: "Call Agent",
    description:
      "Delegate a self-contained task to another agent. When a request has several INDEPENDENT parts, " +
      "emit one call-agent block PER PART IN THE SAME TURN — they run concurrently, so the wait is the " +
      "slowest agent instead of the sum. Only call sequentially when one task genuinely needs a previous " +
      "task's output.",
    progressLabels: ["Delegating to agent…"],
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["agentSlug", "task"],
      properties: {
        agentSlug: {
          type: "string",
          description: `Agent slug to call. Available slugs: ${available.join(", ")}`,
        },
        task: {
          type: "string",
          description: "The complete, self-contained task for the selected agent. Include all context it needs — it does not see this conversation.",
        },
        session_id: {
          type: "string",
          description:
            "Optional. To ask THIS SAME agent a follow-up WITH the full context of a previous call, pass the session_id that call returned. Omit to start a fresh session. Never pass a session_id another agent returned.",
        },
        ...(opts.registry
          ? {
              run_in_background: {
                type: "boolean",
                description:
                  "Run this agent in the BACKGROUND (non-blocking). You get an immediate acknowledgement and keep working; its answer is delivered to you automatically before you finish your reply. Use for slow, independent work. Leave unset when you need the answer to decide your very next step. Do NOT poll for it.",
              },
            }
          : {}),
      },
    },
    async execute(_toolCallId: string, params: unknown): Promise<ToolResultContent> {
      const raw = params as Record<string, unknown> | null | undefined;
      const agentSlug = String(raw?.["agentSlug"] ?? "").trim();
      const question = String(raw?.["task"] ?? "").trim();
      const light = bySlug.get(agentSlug);
      if (!light) {
        return {
          isError: true,
          content: [{
            type: "text",
            text: `Unknown agentSlug '${agentSlug || "(empty)"}'. Available slugs: ${available.join(", ") || "(none)"}`,
          }],
          details: { availableSlugs: available },
        };
      }
      opts.onProgress?.(light.progressLabels?.[0] ?? `Delegating to ${light.name}…`);
      const fullSpec = await hydrateSpec(agentSlug);
      return runGovernedDelegation({
        spec: fullSpec,
        question,
        governor,
        runner,
        toolCallId: _toolCallId,
        ...readDelegationControls(raw, opts),
        opts,
      });
    },
  }];
}
