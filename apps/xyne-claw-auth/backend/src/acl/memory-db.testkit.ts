/**
 * An in-memory stand-in for the Prisma client, for route tests that should run the real ACL
 * backstop (acl/backstop.ts `enforce`) rather than stub ownership out. Each delegate call passes
 * through `enforce` exactly as db.ts does, then runs against plain row arrays.
 *
 *   const db = memoryDb({ ChatProject: [...] });
 *   vi.mock("../db.js", () => ({ prisma: db.client }));
 *
 * Covers the where operators the conversation stores use (equals, in, notIn, not, AND, OR, NOT,
 * compound unique keys, array_contains on JSON arrays); anything else throws so a test can't pass
 * by ignoring a filter. A relation filter (`agent: { orgId }`) is checked against the parent's row,
 * or the row's own field of that name if it carries one, and a list one (`members: { some }`) against
 * the child table's rows; includes and selects are not modelled (rows
 * come back whole).
 */
import { Prisma } from "@prisma/client";
import { checkParents, enforce, relationsOf } from "./backstop.js";

type Row = Record<string, unknown>;
type Where = Record<string, unknown> | undefined;

/** Fields of each compound unique key, by key name (`conversationId_userId_agentSlug` → its parts). */
function expandUnique(where: Where): Where {
  if (!where) return where;
  const out: Row = {};
  for (const [key, value] of Object.entries(where)) {
    if (key.includes("_") && value && typeof value === "object" && !Array.isArray(value) && !("in" in value)) {
      Object.assign(out, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

function fieldMatches(value: unknown, filter: unknown): boolean {
  if (filter === null || typeof filter !== "object" || filter instanceof Date) return same(value ?? null, filter);
  const f = filter as Row;
  for (const [op, arg] of Object.entries(f)) {
    switch (op) {
      case "equals": if (!same(value, arg)) return false; break;
      case "in": if (!(arg as unknown[]).some((v) => same(v, value))) return false; break;
      case "notIn": if ((arg as unknown[]).some((v) => same(v, value))) return false; break;
      case "not": if (fieldMatches(value, arg)) return false; break;
      case "gt": if (!((value as number) > (arg as number))) return false; break;
      case "gte": if (!((value as number) >= (arg as number))) return false; break;
      case "lt": if (!((value as number) < (arg as number))) return false; break;
      case "lte": if (!((value as number) <= (arg as number))) return false; break;
      case "startsWith": if (typeof value !== "string" || !value.startsWith(arg as string)) return false; break;
      case "array_contains": {
        if (!Array.isArray(value)) return false;
        for (const want of arg as Row[]) {
          if (!value.some((v) => v && typeof v === "object" && Object.entries(want).every(([k, w]) => (v as Row)[k] === w))) return false;
        }
        break;
      }
      default: throw new Error(`memory-db: unsupported operator ${op}`);
    }
  }
  return true;
}

/** Where a relation filter finds the parent's row. */
interface Tables {
  model: string;
  tables: Record<string, Row[]>;
}

/** The rows of `row`'s list relation `name` (an Organization's `members`). */
function childrenOf(row: Row, name: string, { model, tables }: Tables): { model: string; rows: Row[] } {
  const child = Prisma.dmmf.datamodel.models.find((m) => m.name === model)?.fields.find((f) => f.name === name && f.isList)?.type;
  const key = child && relationsOf(child).find((r) => r.parent === model)?.key;
  if (!key) throw new Error(`memory-db: ${model} has no list relation ${name}`);
  return { model: child, rows: (tables[child] ?? []).filter((r) => r[key] === row["id"]) };
}

export function matches(row: Row, where: Where, from?: Tables): boolean {
  if (!where) return true;
  for (const [key, filter] of Object.entries(expandUnique(where) ?? {})) {
    if (filter === undefined) continue;
    if (key === "AND") {
      if (!(Array.isArray(filter) ? filter : [filter]).every((w) => matches(row, w as Where, from))) return false;
    } else if (key === "OR") {
      if (!(filter as Where[]).some((w) => matches(row, w, from))) return false;
    } else if (key === "NOT") {
      if ((Array.isArray(filter) ? filter : [filter]).some((w) => matches(row, w as Where, from))) return false;
    } else if (key === "org" || (from && relationsOf(from.model).some((r) => r.name === key))) {
      const relation = from && relationsOf(from.model).find((r) => r.name === key);
      const parent = (row[key] as Row | undefined) ?? (relation && from!.tables[relation.parent]?.find((r) => r["id"] === row[relation.key]));
      if (!parent || !matches(parent, filter as Where, relation && { model: relation.parent, tables: from!.tables })) return false;
    } else if (from && filter && typeof filter === "object" && "some" in filter) {
      const child = childrenOf(row, key, from);
      if (!child.rows.some((r) => matches(r, filter.some as Where, { model: child.model, tables: from.tables }))) return false;
    } else if (!fieldMatches(row[key], filter)) return false;
  }
  return true;
}

function order(rows: Row[], orderBy: unknown): Row[] {
  const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Array<Record<string, "asc" | "desc">>;
  if (keys.length === 0) return rows;
  return [...rows].sort((a, b) => {
    for (const key of keys) {
      const [field, dir] = Object.entries(key)[0]!;
      const x = a[field] as number | string | Date;
      const y = b[field] as number | string | Date;
      if (x < y) return dir === "desc" ? 1 : -1;
      if (x > y) return dir === "desc" ? -1 : 1;
    }
    return 0;
  });
}

function notFound(): Error {
  return new Prisma.PrismaClientKnownRequestError("Record not found", { code: "P2025", clientVersion: "test" });
}

function duplicate(): Error {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
}

export interface MemoryDb {
  /** Rows per Prisma model name (`ChatMessage`, …). */
  tables: Record<string, Row[]>;
  client: Record<string, unknown>;
  /** Fields that must be unique together, per model, beyond `id`. */
  unique: Record<string, string[][]>;
  /** Foreign keys with ON DELETE CASCADE: per model, the child model and its key field. */
  cascade: Record<string, Array<[string, string]>>;
}

let ids = 0;

export function memoryDb(
  seed: Record<string, Row[]> = {},
  unique: Record<string, string[][]> = {},
  cascade: Record<string, Array<[string, string]>> = {},
): MemoryDb {
  const db: MemoryDb = { tables: seed, client: {}, unique, cascade };
  const table = (model: string): Row[] => (db.tables[model] ??= []);

  function clashes(model: string, row: Row, except?: Row): boolean {
    const keys = [["id"], ...(db.unique[model] ?? [])];
    return table(model).some((other) => other !== except && keys.some((fields) => fields.every((f) => row[f] !== undefined && same(other[f], row[f]))));
  }

  function insert(model: string, data: Row): Row {
    const row: Row = { id: `${model.toLowerCase()}-${++ids}`, createdAt: new Date(), updatedAt: new Date(), ...data };
    if (clashes(model, row)) throw duplicate();
    table(model).push(row);
    return row;
  }

  function drop(model: string, gone: Row[]): void {
    db.tables[model] = table(model).filter((r) => !gone.includes(r));
    for (const [child, key] of db.cascade[model] ?? []) {
      drop(child, table(child).filter((r) => gone.some((g) => g["id"] === r[key])));
    }
  }

  function delegate(model: string): Record<string, (args?: Row) => Promise<unknown>> {
    const ops: Record<string, (args: Row) => unknown> = {
      findUnique: (a) => table(model).find((r) => matches(r, a["where"] as Where, { model, tables: db.tables })) ?? null,
      findUniqueOrThrow: (a) => { const r = ops["findUnique"]!(a); if (!r) throw notFound(); return r; },
      findFirst: (a) => order(table(model).filter((r) => matches(r, a["where"] as Where, { model, tables: db.tables })), a["orderBy"])[0] ?? null,
      findFirstOrThrow: (a) => { const r = ops["findFirst"]!(a); if (!r) throw notFound(); return r; },
      findMany: (a) => {
        const rows = order(table(model).filter((r) => matches(r, a["where"] as Where, { model, tables: db.tables })), a["orderBy"]);
        return typeof a["take"] === "number" ? rows.slice(0, a["take"]) : rows;
      },
      count: (a) => table(model).filter((r) => matches(r, a["where"] as Where, { model, tables: db.tables })).length,
      create: (a) => insert(model, a["data"] as Row),
      createMany: (a) => {
        let count = 0;
        for (const data of (Array.isArray(a["data"]) ? a["data"] : [a["data"]]) as Row[]) {
          try { insert(model, data); count += 1; } catch (err) { if (!a["skipDuplicates"]) throw err; }
        }
        return { count };
      },
      update: (a) => {
        const row = table(model).find((r) => matches(r, a["where"] as Where, { model, tables: db.tables }));
        if (!row) throw notFound();
        return Object.assign(row, a["data"], { updatedAt: new Date() });
      },
      updateMany: (a) => {
        const rows = table(model).filter((r) => matches(r, a["where"] as Where, { model, tables: db.tables }));
        rows.forEach((r) => Object.assign(r, a["data"]));
        return { count: rows.length };
      },
      upsert: (a) => {
        const row = table(model).find((r) => matches(r, a["where"] as Where, { model, tables: db.tables }));
        return row ? Object.assign(row, a["update"]) : insert(model, a["create"] as Row);
      },
      delete: (a) => {
        const row = table(model).find((r) => matches(r, a["where"] as Where, { model, tables: db.tables }));
        if (!row) throw notFound();
        drop(model, [row]);
        return row;
      },
      deleteMany: (a) => {
        const gone = table(model).filter((r) => matches(r, a["where"] as Where, { model, tables: db.tables }));
        drop(model, gone);
        return { count: gone.length };
      },
      groupBy: (a) => {
        const by = a["by"] as string[];
        const groups = new Map<string, Row[]>();
        for (const r of table(model).filter((row) => matches(row, a["where"] as Where, { model, tables: db.tables }))) {
          const key = JSON.stringify(by.map((f) => r[f]));
          groups.set(key, [...(groups.get(key) ?? []), r]);
        }
        return [...groups.values()].map((rows) => {
          const out: Row = Object.fromEntries(by.map((f) => [f, rows[0]![f]]));
          if (a["_count"]) out["_count"] = { _all: rows.length, ...Object.fromEntries(Object.keys(a["_count"] as Row).map((k) => [k, rows.length])) };
          for (const agg of ["_min", "_max"] as const) {
            if (!a[agg]) continue;
            out[agg] = Object.fromEntries(Object.keys(a[agg] as Row).map((f) => {
              const sorted = order(rows, { [f]: "asc" });
              return [f, (agg === "_min" ? sorted[0] : sorted[sorted.length - 1])![f]];
            }));
          }
          return out;
        });
      },
    };
    return Object.fromEntries(Object.entries(ops).map(([op, fn]) => [op, async (args: Row = {}) => {
      const next = enforce(model, op, args) as Row;
      await checkParents(model, op, args, async (parent, where) => table(parent).filter((r) => matches(r, where, { model: parent, tables: db.tables })).length);
      return fn(next);
    }]));
  }

  db.client = new Proxy({}, {
    get(_c, name) {
      if (name === "$transaction") {
        return async (arg: unknown) => (typeof arg === "function" ? arg(db.client) : Promise.all(arg as unknown[]));
      }
      if (typeof name !== "string" || name.startsWith("$") || name === "then") return undefined;
      return delegate(name[0]!.toUpperCase() + name.slice(1));
    },
  });
  return db;
}
