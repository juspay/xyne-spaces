/**
 * The backstop's scope (acl/backstop.ts) as SQL, for raw queries ($queryRaw), which the Prisma
 * extension doesn't see. `rawScope("AgentRun")` is a condition on the model's own columns: the
 * acting person's rows, OR a grant a policy opened for this request; a service listed for the
 * model sees every row; anyone else is refused.
 *
 * Grants are translated field by field; only strings, booleans and `{ in: [...] }` are supported, so a
 * grant this file can't express refuses rather than widening.
 */
import { Prisma } from "@prisma/client";
import { AclBackstopError, ownAgentOf } from "./backstop.js";
import { MODEL_RULES } from "./models.js";
import { currentPrincipal, grantsFor } from "./principal.js";

let columns: Map<string, Map<string, string>> | undefined;

/** The column behind a model's field: a field may be `@map`ped to another name. */
function columnName(model: string, field: string): string | undefined {
  columns ??= new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, new Map(m.fields.map((f) => [f.name, f.dbName ?? f.name]))]));
  return columns.get(model)?.get(field);
}

function column(model: string, field: string, alias: string | undefined): Prisma.Sql {
  const name = columnName(model, field);
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new AclBackstopError(`raw scope: bad field ${model}.${field}`);
  return Prisma.raw(alias ? `${alias}."${name}"` : `"${name}"`);
}

function grantSql(model: string, where: object, alias: string | undefined): Prisma.Sql {
  const parts = Object.entries(where).map(([field, value]) => {
    if (typeof value === "string") return Prisma.sql`${column(model, field, alias)} = ${value}`;
    if (typeof value === "boolean") return Prisma.sql`${column(model, field, alias)} = ${value}`;
    const list = (value as { in?: unknown } | null)?.in;
    if (Array.isArray(list) && list.every((v) => typeof v === "string")) {
      return Prisma.sql`${column(model, field, alias)} = ANY(${list}::text[])`;
    }
    throw new AclBackstopError(`raw scope: ${model} grant on ${field} can't be expressed in SQL`);
  });
  if (!parts.length) throw new AclBackstopError(`raw scope: empty ${model} grant`);
  return Prisma.sql`(${Prisma.join(parts, " AND ")})`;
}

/** The rows of `model` the acting principal may read, as a SQL condition (columns optionally prefixed by `alias`). */
export function rawScope(model: string, alias?: string): Prisma.Sql {
  const rule = MODEL_RULES[model];
  if (!rule) throw new AclBackstopError(`raw scope: ${model} has no rule`);
  const p = currentPrincipal();
  if (!p) throw new AclBackstopError(`${model} raw query with no principal`);
  if (p.kind === "service") {
    if (rule.services?.[p.name]) return Prisma.sql`TRUE`;
    throw new AclBackstopError(`${model} raw query is not open to the ${p.name} service`);
  }
  const own: Prisma.Sql[] = [];
  if (rule.owner) own.push(Prisma.sql`${column(model, rule.owner, alias)} = ANY(${[...p.ids]}::text[])`);
  if (rule.org) own.push(p.orgId ? Prisma.sql`${column(model, rule.org, alias)} = ${p.orgId}` : Prisma.sql`FALSE`);
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null) own.push(agent ? Prisma.sql`${column(model, rule.agent, alias)} = ${agent}` : Prisma.sql`FALSE`);
  const ownSql = own.length ? Prisma.sql`(${Prisma.join(own, " AND ")})` : Prisma.sql`TRUE`;
  const grants = grantsFor(model).map((g) => grantSql(model, g, alias));
  return grants.length ? Prisma.sql`(${Prisma.join([ownSql, ...grants], " OR ")})` : ownSql;
}
