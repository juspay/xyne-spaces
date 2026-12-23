/**
 * The backstop's scope (acl/backstop.ts) as SQL, for raw queries ($queryRaw), which the Prisma
 * extension doesn't see. `rawScope("AgentRun")` is a condition on the model's own columns: the
 * acting person's rows, OR a grant a policy opened for this request; a service listed for the
 * model sees every row; anyone else is refused. A rule on a parent's field (`agent.orgId`) becomes an
 * EXISTS on the parent's table.
 *
 * Grants are translated field by field; only strings, booleans and `{ in: [...] }` are supported, so a
 * grant this file can't express refuses rather than widening.
 */
import { Prisma } from "@prisma/client";
import { AclBackstopError, ownAgentOf, relationsOf } from "./backstop.js";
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

let tables: Map<string, string> | undefined;

function tableName(model: string): string {
  tables ??= new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m.dbName ?? m.name]));
  const name = tables.get(model);
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new AclBackstopError(`raw scope: bad table for ${model}`);
  return name;
}

/** `test` on the column `path` names: the row's own, or its parent's (`agent.orgId`). */
function on(model: string, path: string, alias: string | undefined, test: (column: Prisma.Sql) => Prisma.Sql, depth = 0): Prisma.Sql {
  const dot = path.indexOf(".");
  if (dot === -1) return test(column(model, path, alias));
  const relation = relationsOf(model).find((r) => r.name === path.slice(0, dot));
  if (!relation) throw new AclBackstopError(`raw scope: ${model} has no relation ${path.slice(0, dot)}`);
  const parent = `acl_p${depth}`;
  // The row's own column by its table's name when the query gives no alias, so it can't read as the parent's.
  const key = column(model, relation.key, alias ?? `"${tableName(model)}"`);
  return Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(`"${tableName(relation.parent)}" ${parent}`)} WHERE ${column(relation.parent, "id", parent)} = ${key} AND ${on(relation.parent, path.slice(dot + 1), parent, test, depth + 1)})`;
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
  if (rule.owner) own.push(on(model, rule.owner, alias, (c) => Prisma.sql`${c} = ANY(${[...p.ids]}::text[])`));
  if (rule.org) own.push(p.orgId ? on(model, rule.org, alias, (c) => Prisma.sql`${c} = ${p.orgId}`) : Prisma.sql`FALSE`);
  const agent = rule.agent ? ownAgentOf(p) : null;
  if (rule.agent && agent !== null) own.push(agent ? on(model, rule.agent, alias, (c) => Prisma.sql`${c} = ${agent}`) : Prisma.sql`FALSE`);
  const ownSql = own.length ? Prisma.sql`(${Prisma.join(own, " AND ")})` : Prisma.sql`TRUE`;
  const grants = grantsFor(model).map((g) => grantSql(model, g, alias));
  return grants.length ? Prisma.sql`(${Prisma.join([ownSql, ...grants], " OR ")})` : ownSql;
}
