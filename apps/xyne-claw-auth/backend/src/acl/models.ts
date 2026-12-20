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
 * Rows beyond a person's own (a Spaces thread's other members, an admin's org view) are opened
 * per request by a policy decision (acl/policies), never by widening a rule here.
 */
import type { ServicePrincipalName } from "./principal.js";

export interface ModelRule {
  owner?: string;
  org?: string;
  agent?: string;
  services?: Partial<Record<ServicePrincipalName, "read" | "write">>;
}

import { CONVERSATION_MODELS } from "./models/conversation.js";
import { MEMORY_MODELS } from "./models/memory.js";
import { AGENT_VIEW_MODELS } from "./models/agent-views.js";
import { RUNTIME_MODELS } from "./models/runtime.js";
import { CATALOG_MODELS } from "./models/catalog.js";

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

/** Keyed by the Prisma model name (as the query extension's `model` gives it), one file per area. */
export const MODEL_RULES: Readonly<Record<string, ModelRule>> = merge(
  CONVERSATION_MODELS,
  MEMORY_MODELS,
  AGENT_VIEW_MODELS,
  RUNTIME_MODELS,
  CATALOG_MODELS,
);
