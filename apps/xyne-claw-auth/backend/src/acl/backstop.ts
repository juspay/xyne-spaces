/**
 * The Prisma backstop: every query on a model in acl/models.ts runs as the acting principal
 * (acl/principal.ts), whatever the code that issued it remembered to filter.
 *
 *   person (user or run)   reads, updates and deletes get the principal's scope ANDed into their
 *                          `where` (its own rows, or a grant a policy opened for this request);
 *                          a create must name the principal as owner and its org
 *   service                only what acl/models.ts lists for that service, unscoped
 *   none                   refused
 *
 * It refuses by throwing AclBackstopError: a query that reaches it unscoped is a bug, not a
 * user's mistake. Raw SQL ($queryRaw) doesn't pass through here; those queries carry their own
 * scope. Nested reads and writes (include, nested create) aren't checked: the top-level model's
 * scope bounds them.
 */
import { Prisma } from "@prisma/client";
import { AGENT_RUN_USER } from "../lib/agent-owned-run.js";
import { MODEL_RULES, type ModelRule } from "./models.js";
import { currentPrincipal, grantsFor, type PersonPrincipal } from "./principal.js";

export class AclBackstopError extends Error {
  constructor(message: string) {
    super(`acl: ${message}`);
    this.name = "AclBackstopError";
  }
}

const READS = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]);
const WHERE_MANY = new Set(["findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy", "updateMany", "updateManyAndReturn", "deleteMany"]);
const WHERE_UNIQUE = new Set(["findUnique", "findUniqueOrThrow", "update", "delete", "upsert"]);
const CREATES = new Set(["create", "createMany", "createManyAndReturn"]);
const UPDATES = new Set(["update", "updateMany", "updateManyAndReturn"]);

type Args = Record<string, unknown> & { where?: Record<string, unknown>; data?: unknown; create?: unknown; update?: unknown };

/**
 * The agent whose rows an agent-owned run has (acl/models.ts `agent`), or null when the principal
 * isn't one. Every agent's own runs share the owner id "agent", so the agent narrows them;
 * undefined (no agent named) has no rows.
 */
export function ownAgentOf(p: PersonPrincipal): string | undefined | null {
  if (!p.ids.includes(AGENT_RUN_USER)) return null;
  return p.kind === "run" ? p.agentSlug : undefined;
}

/** The rows of `model` the person may read (or, `write`, update and delete) in this request. */
export function personScope(p: PersonPrincipal, model: string, rule: ModelRule, write = false): Record<string, unknown> {
  const own: Record<string, unknown>[] = [];
  if (rule.owner) own.push({ [rule.owner]: { in: [...p.ids] } });
  if (rule.org) own.push({ [rule.org]: p.orgId ?? { in: [] } });
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null) own.push({ [rule.agent]: agent ?? { in: [] } });
  const grants = grantsFor(model, write ? "write" : "read");
  return grants.length ? { OR: [{ AND: own }, ...grants] } : { AND: own };
}

function ownedBy(p: PersonPrincipal, rule: ModelRule, row: unknown, model: string, op: string): void {
  if (!row || typeof row !== "object") return;
  const r = row as Record<string, unknown>;
  if (rule.owner && !p.ids.includes(r[rule.owner] as string)) {
    throw new AclBackstopError(`${model}.${op} must name the acting person as ${rule.owner}`);
  }
  if (rule.org && (!p.orgId || r[rule.org] !== p.orgId)) {
    throw new AclBackstopError(`${model}.${op} must name the acting org as ${rule.org}`);
  }
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null && (!agent || r[rule.agent] !== agent)) {
    throw new AclBackstopError(`${model}.${op} must name the acting agent as ${rule.agent}`);
  }
}

/** An update may not move a row out of the person's scope. */
function staysOwned(p: PersonPrincipal, rule: ModelRule, data: unknown, model: string, op: string): void {
  if (!data || typeof data !== "object") return;
  const d = data as Record<string, unknown>;
  if (rule.owner && rule.owner in d && !p.ids.includes(d[rule.owner] as string)) {
    throw new AclBackstopError(`${model}.${op} may not change ${rule.owner} to another person`);
  }
  if (rule.org && rule.org in d && d[rule.org] !== p.orgId) {
    throw new AclBackstopError(`${model}.${op} may not change ${rule.org} to another org`);
  }
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null && rule.agent in d && d[rule.agent] !== agent) {
    throw new AclBackstopError(`${model}.${op} may not change ${rule.agent} to another agent`);
  }
}

function scoped(where: Record<string, unknown> | undefined, scope: Record<string, unknown>, unique: boolean): Record<string, unknown> {
  if (!unique) return { AND: [where ?? {}, scope] };
  const and = where?.["AND"];
  return { ...where, AND: [...(Array.isArray(and) ? and : and ? [and] : []), scope] };
}

/** Apply the acting principal to one query on `model`; returns the args to run it with. */
export function enforce(model: string, operation: string, args: Args): Args {
  const rule = MODEL_RULES[model];
  if (!rule) return args;
  const p = currentPrincipal();
  if (!p) throw new AclBackstopError(`${model}.${operation} with no principal`);
  if (p.kind === "service") {
    const allowed = rule.services?.[p.name];
    if (allowed === "write" || (allowed === "read" && READS.has(operation))) return args;
    throw new AclBackstopError(`${model}.${operation} is not open to the ${p.name} service`);
  }
  const next: Args = { ...args };
  if (WHERE_MANY.has(operation) || WHERE_UNIQUE.has(operation)) {
    next.where = scoped(args.where, personScope(p, model, rule, !READS.has(operation)), WHERE_UNIQUE.has(operation));
  }
  if (CREATES.has(operation)) {
    for (const row of Array.isArray(args.data) ? args.data : [args.data]) ownedBy(p, rule, row, model, operation);
  }
  if (UPDATES.has(operation)) staysOwned(p, rule, args.data, model, operation);
  if (operation === "upsert") {
    ownedBy(p, rule, args.create, model, operation);
    staysOwned(p, rule, args.update, model, operation);
  }
  return next;
}

/** The Prisma client extension (db.ts). */
export const aclExtension = Prisma.defineExtension({
  name: "acl-backstop",
  query: {
    $allModels: {
      $allOperations({ model, operation, args, query }) {
        return query(enforce(model, operation, args as Args) as typeof args);
      },
    },
  },
});
