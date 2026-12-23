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

let relations: Map<string, Map<string, string>> | undefined;

/** The relation behind a foreign key field: `org` for `orgId`. */
function relationOf(model: string, field: string): string | undefined {
  relations ??= new Map((Prisma.dmmf?.datamodel.models ?? []).map((m) => [
    m.name,
    new Map(m.fields.flatMap((f) => (f.relationFromFields?.length === 1 ? [[f.relationFromFields[0]!, f.name] as const] : []))),
  ]));
  return relations.get(model)?.get(field);
}

/**
 * What a write sets `field` to: the column itself (`orgId: id`) or its relation
 * (`org: { connect: { id } }`). Empty when it sets neither; any other write to the relation
 * (create, disconnect, ...) counts as undefined, which matches no one.
 */
function valuesSet(model: string, field: string, data: Record<string, unknown>): unknown[] {
  const values: unknown[] = field in data ? [data[field]] : [];
  const relation = relationOf(model, field);
  if (relation && data[relation] !== undefined) {
    const write = data[relation] as { connect?: { id?: unknown } } | null;
    const connect = write?.connect;
    const byId = !!write && !!connect && Object.keys(write).length === 1 && Object.keys(connect).length === 1;
    values.push(byId ? connect.id : undefined);
  }
  return values;
}

function ownedBy(p: PersonPrincipal, rule: ModelRule, row: unknown, model: string, op: string): void {
  if (!row || typeof row !== "object") return;
  const names = (field: string, ok: (value: unknown) => boolean): boolean => {
    const values = valuesSet(model, field, row as Record<string, unknown>);
    return values.length > 0 && values.every(ok);
  };
  if (rule.owner && !names(rule.owner, (v) => p.ids.includes(v as string))) {
    throw new AclBackstopError(`${model}.${op} must name the acting person as ${rule.owner}`);
  }
  if (rule.org && (!p.orgId || !names(rule.org, (v) => v === p.orgId))) {
    throw new AclBackstopError(`${model}.${op} must name the acting org as ${rule.org}`);
  }
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null && (!agent || !names(rule.agent, (v) => v === agent))) {
    throw new AclBackstopError(`${model}.${op} must name the acting agent as ${rule.agent}`);
  }
}

/** An update may not move a row out of the person's scope. */
function staysOwned(p: PersonPrincipal, rule: ModelRule, data: unknown, model: string, op: string): void {
  if (!data || typeof data !== "object") return;
  const keeps = (field: string, ok: (value: unknown) => boolean): boolean => valuesSet(model, field, data as Record<string, unknown>).every(ok);
  if (rule.owner && !keeps(rule.owner, (v) => p.ids.includes(v as string))) {
    throw new AclBackstopError(`${model}.${op} may not change ${rule.owner} to another person`);
  }
  if (rule.org && !keeps(rule.org, (v) => !!p.orgId && v === p.orgId)) {
    throw new AclBackstopError(`${model}.${op} may not change ${rule.org} to another org`);
  }
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null && !keeps(rule.agent, (v) => !!agent && v === agent)) {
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
