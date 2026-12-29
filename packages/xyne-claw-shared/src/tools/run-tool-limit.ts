/**
 * A run's tool limit: the tools, skills, sub-agents, callable agents and knowledge one run may use,
 * set by whoever started it rather than by the agent's own config.
 *
 * A Spaces workflow names, on each agent step, what its run may use (`allowedTools`). The list is
 * part of the workflow, so go-live approval covers it, and something added to the agent afterwards
 * is not on it. The run gets only what is both the agent's and on the list:
 *
 *   - claw-auth narrows the run's `agentConfig.tools`, its skills and its callable agents
 *     (start-run.ts) and its knowledge (the knowledge-base dispatch);
 *   - claw narrows the tools it builds the same way (routes/run.ts), so neither gate can widen
 *     what the other cut.
 *
 * The limit rides in the run's agentConfig under {@link RUN_TOOL_LIMIT_KEY} through every queue and
 * retry. "Nothing listed" means nothing: a limited run never falls back to the "unrestricted"
 * reading an orchestrator's empty selection has.
 */
import type { AgentToolsConfig } from "./subagents/definitions.js";

export const RUN_TOOL_LIMIT_KEY = "runToolLimit";

export interface RunToolLimit {
  /** Sub-agent wrappers (`tools.subagents`): built-in ones such as "spaces", or custom ones. */
  subagents: string[];
  /** Direct tool picks (`tools.direct`). */
  direct: string[];
  /** Custom tools by slug (`tools.custom`), web search included. */
  custom: string[];
  /** Agents this one may call (`tools.callableAgents`). */
  callableAgents: string[];
  /** Skills by slug. */
  skills: string[];
  /** Knowledge collections (root collection ids) the run may search. */
  collections: string[];
  /** The knowledge the agent reads as whoever it runs as (`kbScope: USER`). */
  allKnowledge: boolean;
}

const LISTS = ["subagents", "direct", "custom", "callableAgents", "skills", "collections"] as const;

/** At most this many ids in one list: a limit names an agent's few tools, not a catalog. */
const MAX_IDS = 500;

/**
 * Read a limit someone sent. `undefined` when none was sent; `"invalid"` when one was sent that
 * is not a limit, which the caller refuses rather than run unlimited.
 */
export function parseRunToolLimit(value: unknown): RunToolLimit | undefined | "invalid" {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return "invalid";
  const raw = value as Record<string, unknown>;
  const limit: RunToolLimit = {
    subagents: [],
    direct: [],
    custom: [],
    callableAgents: [],
    skills: [],
    collections: [],
    allKnowledge: false,
  };
  for (const key of LISTS) {
    const list = raw[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > MAX_IDS) return "invalid";
    if (!list.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256)) return "invalid";
    limit[key] = [...new Set(list as string[])];
  }
  if (raw["allKnowledge"] !== undefined && typeof raw["allKnowledge"] !== "boolean") return "invalid";
  limit.allKnowledge = raw["allKnowledge"] === true;
  return limit;
}

/**
 * The limit a run's agentConfig carries. One that does not read as a limit limits to nothing:
 * the key comes from claw-auth (or a stored or internal agentConfig, where it can only narrow), so
 * a broken one is a fault, never "no limit".
 */
export function runToolLimitOf(agentConfig: Record<string, unknown> | null | undefined): RunToolLimit | undefined {
  if (!agentConfig || !(RUN_TOOL_LIMIT_KEY in agentConfig)) return undefined;
  const limit = parseRunToolLimit(agentConfig[RUN_TOOL_LIMIT_KEY]);
  if (limit === undefined || limit === "invalid") return parseRunToolLimit({}) as RunToolLimit;
  return limit;
}

const within = (granted: string[] | undefined, allowed: string[]): string[] =>
  granted === undefined ? [...allowed] : granted.filter((id) => allowed.includes(id));

/**
 * The tools selection a limited run enforces: what the agent is granted (`granted`, as
 * `resolveAgentToolsConfig` gave it; `undefined` for an unrestricted orchestrator) narrowed to the
 * limit. Never `undefined`, and never an open palette: a limited run is exactly its lists.
 */
export function limitToolsConfig(
  granted: AgentToolsConfig | undefined,
  limit: RunToolLimit,
): AgentToolsConfig & { callableAgents: string[] } {
  const callable = (granted as { callableAgents?: unknown } | undefined)?.callableAgents;
  const grantedCallable = granted === undefined ? undefined : Array.isArray(callable) ? (callable as string[]) : [];
  return {
    subagents: within(granted === undefined ? undefined : (granted.subagents ?? []), limit.subagents),
    direct: within(granted === undefined ? undefined : (granted.direct ?? []), limit.direct),
    custom: within(granted === undefined ? undefined : (granted.custom ?? []), limit.custom),
    callableAgents: within(grantedCallable, limit.callableAgents),
  };
}

/** Whether a limited run may use `name` from one of its lists (a skill's slug, a callee's, a subagent's name). */
export function runToolLimitAllows(limit: RunToolLimit | undefined, list: (typeof LISTS)[number], name: string): boolean {
  return limit === undefined || limit[list].includes(name);
}

/**
 * A run's knowledge scope under its limit. An agent that reads as whoever it runs as (`USER`) keeps
 * that only when the limit allows all knowledge, and otherwise reads nothing: the collection grants
 * such an agent still stores are not in use (they are kept for when it is switched back), so a limit
 * that lists one must not have its bot read it for someone who cannot. An agent of collections keeps
 * the grants the limit lists (none when it lists none).
 */
export function limitKnowledgeScope<G extends { collectionId: string }>(
  scope: { kbScope: string; grants: G[] },
  limit: RunToolLimit | undefined,
): { kbScope: string; grants: G[] } {
  if (!limit) return scope;
  if (scope.kbScope === "USER") return limit.allKnowledge ? scope : { kbScope: "COLLECTIONS", grants: [] };
  return { kbScope: "COLLECTIONS", grants: scope.grants.filter((grant) => limit.collections.includes(grant.collectionId)) };
}
