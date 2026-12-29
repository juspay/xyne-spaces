/**
 * The Prisma backstop: every query on a model in acl/models.ts runs as the acting principal
 * (acl/principal.ts), whatever the code that issued it remembered to filter.
 *
 *   person (user or run)   reads, updates and deletes get the principal's scope ANDed into their
 *                          `where` (its own rows, or a grant a policy opened for this request);
 *                          a create must name the principal as owner and its org, or, for a table
 *                          that belongs to a parent row, a parent in the principal's scope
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

/** A filter on a column, or on a parent's: `agent.orgId` is `{ agent: { orgId: value } }`. */
function at(path: string, value: unknown): Record<string, unknown> {
  return path.split(".").reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<string, unknown>;
}

/** What the rule asks of a row, field by field: the person's ids, their org, an agent-owned run's agent. */
function conditions(p: PersonPrincipal, rule: ModelRule): Array<[path: string, value: unknown]> {
  const out: Array<[string, unknown]> = [];
  if (rule.owner) out.push([rule.owner, { in: [...p.ids] }]);
  if (rule.org) out.push([rule.org, p.orgId ?? { in: [] }]);
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null) out.push([rule.agent, agent ?? { in: [] }]);
  return out;
}

/** The rows of `model` the person may read (or, `write`, update and delete) in this request. */
export function personScope(p: PersonPrincipal, model: string, rule: ModelRule, write = false): Record<string, unknown> {
  const own = conditions(p, rule).map(([path, value]) => at(path, value));
  const grants = grantsFor(model, write ? "write" : "read");
  return grants.length ? { OR: [{ AND: own }, ...grants] } : { AND: own };
}

interface Relation {
  /** The relation's field (`agent`), its foreign key (`agentId`) and the model it points to (`Agent`). */
  name: string;
  key: string;
  parent: string;
}
let relations: Map<string, Relation[]> | undefined;

/** The relations of `model` held by one foreign key of its own. */
export function relationsOf(model: string): Relation[] {
  relations ??= new Map((Prisma.dmmf?.datamodel.models ?? []).map((m) => [
    m.name,
    m.fields.flatMap((f) => (f.relationFromFields?.length === 1 ? [{ name: f.name, key: f.relationFromFields[0]!, parent: f.type }] : [])),
  ]));
  return relations.get(model) ?? [];
}

/**
 * What a write sets `field` to: the column itself (`orgId: id`) or its relation
 * (`org: { connect: { id } }`). Empty when it sets neither; any other write to the relation
 * (create, disconnect, ...) counts as undefined, which matches no one.
 */
function valuesSet(model: string, field: string, data: Record<string, unknown>): unknown[] {
  const values: unknown[] = field in data ? [data[field]] : [];
  const relation = relationsOf(model).find((r) => r.key === field)?.name;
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
  // A field of a parent (`agent.orgId`) is checked on the parent's row: parentsNamed.
  if (rule.owner && !rule.owner.includes(".") && !names(rule.owner, (v) => p.ids.includes(v as string))) {
    throw new AclBackstopError(`${model}.${op} must name the acting person as ${rule.owner}`);
  }
  if (rule.org && !rule.org.includes(".") && (!p.orgId || !names(rule.org, (v) => v === p.orgId))) {
    throw new AclBackstopError(`${model}.${op} must name the acting org as ${rule.org}`);
  }
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && !rule.agent.includes(".") && agent !== null && (!agent || !names(rule.agent, (v) => v === agent))) {
    throw new AclBackstopError(`${model}.${op} must name the acting agent as ${rule.agent}`);
  }
}

/** An update may not move a row out of the person's scope. */
function staysOwned(p: PersonPrincipal, rule: ModelRule, data: unknown, model: string, op: string): void {
  if (!data || typeof data !== "object") return;
  const keeps = (field: string, ok: (value: unknown) => boolean): boolean => valuesSet(model, field, data as Record<string, unknown>).every(ok);
  if (rule.owner && !rule.owner.includes(".") && !keeps(rule.owner, (v) => p.ids.includes(v as string))) {
    throw new AclBackstopError(`${model}.${op} may not change ${rule.owner} to another person`);
  }
  if (rule.org && !rule.org.includes(".") && !keeps(rule.org, (v) => !!p.orgId && v === p.orgId)) {
    throw new AclBackstopError(`${model}.${op} may not change ${rule.org} to another org`);
  }
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && !rule.agent.includes(".") && agent !== null && !keeps(rule.agent, (v) => !!agent && v === agent)) {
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

/** A parent row a write puts its row under: it must be in the person's scope. */
export interface ParentCheck {
  model: string;
  id: string;
  scope: Record<string, unknown>;
}

/**
 * The parents a write names, for a table whose rule is a field of its parent (`agent.orgId`). A
 * create must name each one; an update only when it moves the row.
 */
export function parentsNamed(model: string, operation: string, args: Args): ParentCheck[] {
  const rule = MODEL_RULES[model];
  const p = currentPrincipal();
  if (!rule || !p || p.kind === "service") return [];
  const byRelation = new Map<string, Record<string, unknown>[]>();
  for (const [path, value] of conditions(p, rule)) {
    const dot = path.indexOf(".");
    if (dot === -1) continue;
    const name = path.slice(0, dot);
    byRelation.set(name, [...(byRelation.get(name) ?? []), at(path.slice(dot + 1), value)]);
  }
  if (!byRelation.size) return [];
  const list = (data: unknown): unknown[] => (Array.isArray(data) ? data : data ? [data] : []);
  const created = CREATES.has(operation) ? list(args.data) : operation === "upsert" ? list(args.create) : [];
  const updated = UPDATES.has(operation) ? list(args.data) : operation === "upsert" ? list(args.update) : [];
  const checks = new Map<string, ParentCheck>();
  for (const [name, scope] of byRelation) {
    const relation = relationsOf(model).find((r) => r.name === name);
    if (!relation) throw new AclBackstopError(`${model} has no relation ${name}`);
    for (const row of [...created, ...updated]) {
      const ids = valuesSet(model, relation.key, row as Record<string, unknown>);
      if (!ids.length && updated.includes(row)) continue;
      if (!ids.length || !ids.every((id) => typeof id === "string")) throw new AclBackstopError(`${model}.${operation} must name its ${name}`);
      for (const id of ids as string[]) checks.set(`${name}:${id}`, { model: relation.parent, id, scope: { AND: scope } });
    }
  }
  return [...checks.values()];
}

/** How many rows of `model` match (the client underneath, with no rules of its own). */
export type CountRows = (model: string, where: Record<string, unknown>) => Promise<number>;

/**
 * Refuse a write under a parent outside the person's scope. A parent that isn't there yet passes: it
 * is either made in this same transaction, by a create checked here, or the foreign key refuses it.
 */
export async function checkParents(model: string, operation: string, args: Args, count: CountRows): Promise<void> {
  for (const parent of parentsNamed(model, operation, args)) {
    if (await count(parent.model, { AND: [{ id: parent.id }, parent.scope] })) continue;
    if (await count(parent.model, { id: parent.id })) {
      throw new AclBackstopError(`${model}.${operation} names a ${parent.model} outside the acting person's scope`);
    }
  }
}

/** The Prisma client extension (db.ts). */
export const aclExtension = Prisma.defineExtension((client) => {
  const count: CountRows = (model, where) => {
    const table = (client as unknown as Record<string, { count(args: object): Promise<number> }>)[model[0]!.toLowerCase() + model.slice(1)]!;
    return table.count({ where });
  };
  return client.$extends({
    name: "acl-backstop",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const next = enforce(model, operation, args as Args) as typeof args;
          await checkParents(model, operation, args as Args, count);
          return query(next);
        },
      },
    },
  });
});
