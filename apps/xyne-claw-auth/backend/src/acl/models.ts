/**
 * Which rows of each person- or org-owned model a principal may touch (acl/backstop.ts enforces
 * it on every Prisma query). A model listed here is never read or written without a principal.
 *
 *   owner     the field holding the person's id: a user or run principal sees rows whose owner is
 *             one of its ids
 *   org       the field holding the org: always the principal's own org
 *   agent     the field holding the agent's slug: a run the agent itself owns (owner "agent",
 *             lib/agent-owned-run.ts) has only its own agent's rows, not every agent's in the org
 *   services  services that act on the model across people, and how ("read" or "write"; write
 *             includes read). A service not listed is refused.
 *
 * A model with no rule isn't checked here. Each one is listed with its reason in acl/unruled.ts.
 *
 * Rows beyond a person's own (a Spaces thread's other members, an admin's org view) are opened
 * per request by a policy decision (acl/policies), never by widening a rule here.
 */
import type { Prisma } from "@prisma/client";
import type { ServicePrincipalName } from "./principal.js";
import { CONVERSATION_MODELS } from "./models/conversation.js";
import { MEMORY_MODELS } from "./models/memory.js";
import { AGENT_VIEW_MODELS } from "./models/agent-views.js";
import { RUNTIME_MODELS } from "./models/runtime.js";
import { CATALOG_MODELS } from "./models/catalog.js";
import type { UNRULED } from "./unruled.js";

export interface ModelRule {
  owner?: string;
  org?: string;
  agent?: string;
  services?: Partial<Record<ServicePrincipalName, "read" | "write">>;
}

/** A column of `M`, from the generated client: a rule can't name one the schema doesn't have. */
type Column<M extends Prisma.ModelName> = keyof Prisma.TypeMap["model"][M]["payload"]["scalars"] & string;

/**
 * What an area's rule file satisfies: real model names, each rule naming that model's columns. A rule
 * names an owner or an org: one with neither would let every signed-in person see every row.
 */
export type ModelRules = {
  [M in Prisma.ModelName]?: { owner?: Column<M>; org?: Column<M>; agent?: Column<M>; services?: ModelRule["services"] } & (
    | { owner: Column<M> }
    | { org: Column<M> }
  );
};

/** Every area's rules: MODEL_RULES enforces them and the check below counts them, from this one list. */
const AREAS = [CONVERSATION_MODELS, MEMORY_MODELS, AGENT_VIEW_MODELS, RUNTIME_MODELS, CATALOG_MODELS] as const;
type KeysOf<Area> = Area extends unknown ? keyof Area : never;
type Ruled = KeysOf<(typeof AREAS)[number]>;

/**
 * Every model has a rule or a reason in acl/unruled.ts, never both, so a new model doesn't compile
 * until someone decides. The type error names the models: `missing` has neither, `both` has both.
 */
type Missing = Exclude<Prisma.ModelName, Ruled | keyof typeof UNRULED>;
type Both = Ruled & keyof typeof UNRULED;
const everyModelDecided: [Missing, Both] extends [never, never] ? true : { missing: Missing; both: Both } = true;
void everyModelDecided;

function merge(...groups: Record<string, ModelRule>[]): Record<string, ModelRule> {
  const out: Record<string, ModelRule> = {};
  for (const group of groups) {
    for (const [model, rule] of Object.entries(group)) {
      if (out[model]) throw new Error(`acl: ${model} has two rules`);
      out[model] = rule;
    }
  }
  return out;
}

/** Keyed by the Prisma model name (as the query extension's `model` gives it). */
export const MODEL_RULES: Readonly<Record<string, ModelRule>> = merge(...AREAS);
