import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma, PrismaClient } from "@prisma/client";
import { isTextMarker } from "xyne-claw-shared/text-refs";
import { withRetry, retryForever } from "./retry.js";
import { createLogger } from "./logger.js";
import { aclExtension } from "./acl/backstop.js";
import { HttpError } from "./lib/http.js";

const log = createLogger("db");

const basePrisma = new PrismaClient();

// ── Sealed content columns ────────────────────────────────────────────────────
// These columns hold a stored text's marker (lib/data-plane.ts, texts), never the text: "",
// null or `⟦text:…⟧`. `snapshot` holds markers in its `instruction` and `judgeQuestion` (steps'
// `args` stay plain: server-parsed flags, loop-sequence.ts); `samples`/`evalReport` a JSON string marker.
// Raw SQL is out of the guard's sight (scripts/validate-no-raw-sql.sh blocks new raw calls).
export const SEALED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  Agent: ["systemPrompt"],
  AgentPromptVersion: ["systemPrompt", "note"],
  UserAgentInstruction: ["instructions"],
  ChatProject: ["instructions"],
  SubagentDefinition: ["systemPrompt", "samples", "evalReport"],
  Skill: ["content"],
  SkillFile: ["content"],
  AgentMemoryFile: ["content"],
  LoopCommandDefinition: ["instruction", "judgeQuestion"],
  LoopCommandVersion: ["snapshot"],
};

export class SealedColumnError extends HttpError {
  constructor(
    readonly model: string,
    readonly field: string,
  ) {
    super(500, `${model}.${field} holds only a text marker`, "sealed-column");
    this.name = "SealedColumnError";
  }
}

type Violation = { model: string; field: string; in: "data" | "where" };

const isNullType = (v: unknown) => v === Prisma.DbNull || v === Prisma.JsonNull || v === Prisma.AnyNull;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && !isNullType(v);
const emptyOrMarker = (v: unknown) => v === undefined || v === null || v === "" || isNullType(v) || isTextMarker(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

function sealedValueOk(field: string, v: unknown): boolean {
  if (field === "snapshot") return isObject(v) && emptyOrMarker(v["instruction"]) && emptyOrMarker(v["judgeQuestion"]);
  if (isObject(v) && Object.keys(v).length === 1 && "set" in v) return emptyOrMarker(v["set"]);
  return emptyOrMarker(v);
}

/** A filter that compares nothing but "", null and markers: a filter on the text itself is an oracle. */
function onlyMarkers(v: unknown): boolean {
  if (typeof v === "string") return v === "" || isTextMarker(v);
  if (Array.isArray(v)) return v.every(onlyMarkers);
  return isObject(v) ? Object.values(v).every(onlyMarkers) : true;
}

let relations: Map<string, Map<string, string>> | undefined;
/** Models whose writes or filters can reach a sealed column, themselves or through relations. */
let reaching: Set<string> | undefined;
function relationsOf(model: string): Map<string, string> | undefined {
  if (!relations || !reaching) {
    relations = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, new Map(m.fields.filter((f) => f.kind === "object").map((f) => [f.name, f.type]))]));
    const r = new Set(Object.keys(SEALED_COLUMNS));
    for (let grew = true; grew; ) {
      grew = false;
      for (const [m, rels] of relations) {
        if (r.has(m) || ![...rels.values()].some((t) => r.has(t))) continue;
        r.add(m);
        grew = true;
      }
    }
    reaching = r;
  }
  return reaching.has(model) ? (relations.get(model) ?? new Map()) : undefined;
}

function writes(model: string, data: unknown, out: Violation[]): void {
  if (Array.isArray(data)) return data.forEach((d) => writes(model, d, out));
  const rels = relationsOf(model);
  if (!rels || !isObject(data)) return;
  for (const [key, v] of Object.entries(data)) {
    if (SEALED_COLUMNS[model]?.includes(key)) {
      if (!sealedValueOk(key, v)) out.push({ model, field: key, in: "data" });
    } else if (rels.has(key) && isObject(v)) {
      nestedWrites(rels.get(key)!, v, out);
    }
  }
}

/** A relation field's nested write: `{ create }`, `{ createMany: { data } }`, `{ upsert }`, … */
function nestedWrites(model: string, ops: Record<string, unknown>, out: Violation[]): void {
  for (const [op, v] of Object.entries(ops)) {
    for (const x of list(v)) {
      const o = isObject(x) ? x : {};
      if (op === "create") writes(model, x, out);
      else if (op === "createMany") writes(model, o["data"], out);
      else if (op === "upsert" || op === "connectOrCreate") {
        writes(model, o["create"], out);
        writes(model, o["update"], out);
        filters(model, o["where"], out);
      } else if ((op === "update" || op === "updateMany") && "data" in o) {
        writes(model, o["data"], out);
        filters(model, o["where"], out);
      } else if (op === "update") writes(model, x, out);
      else filters(model, x, out);
    }
  }
}

const REL_FILTERS = ["some", "every", "none", "is", "isNot"];

function filters(model: string, where: unknown, out: Violation[]): void {
  if (Array.isArray(where)) return where.forEach((w) => filters(model, w, out));
  const rels = relationsOf(model);
  if (!rels || !isObject(where)) return;
  for (const [key, v] of Object.entries(where)) {
    if (key === "AND" || key === "OR" || key === "NOT") filters(model, v, out);
    else if (SEALED_COLUMNS[model]?.includes(key)) {
      if (!onlyMarkers(v)) out.push({ model, field: key, in: "where" });
    } else if (rels.has(key) && isObject(v)) {
      const rel = rels.get(key)!;
      if (Object.keys(v).some((k) => REL_FILTERS.includes(k))) for (const k of REL_FILTERS) filters(rel, v[k], out);
      else filters(rel, v, out);
    }
  }
}

function orders(model: string, orderBy: unknown, out: Violation[]): void {
  const rels = relationsOf(model);
  if (!rels) return;
  for (const o of list(orderBy)) {
    if (!isObject(o)) continue;
    for (const [key, v] of Object.entries(o)) {
      if (SEALED_COLUMNS[model]?.includes(key)) out.push({ model, field: key, in: "where" });
      else if (rels.has(key)) orders(rels.get(key)!, v, out);
    }
  }
}

/** where, cursor, orderBy, distinct, groupBy's `by`, and the same inside included relations. */
function reads(model: string, args: Record<string, unknown>, out: Violation[]): void {
  const rels = relationsOf(model);
  if (!rels) return;
  filters(model, args["where"], out);
  filters(model, args["cursor"], out);
  orders(model, args["orderBy"], out);
  for (const f of [...list(args["distinct"]), ...list(args["by"])]) {
    if (typeof f === "string" && SEALED_COLUMNS[model]?.includes(f)) out.push({ model, field: f, in: "where" });
  }
  for (const sel of [args["select"], args["include"]]) {
    if (!isObject(sel)) continue;
    for (const [key, v] of Object.entries(sel)) if (rels.has(key) && isObject(v)) reads(rels.get(key)!, v, out);
  }
}

/** Every sealed column `args` writes something other than a marker into, or filters, orders or groups by. */
export function sealedColumnViolations(model: string, operation: string, args: unknown): Violation[] {
  const out: Violation[] = [];
  if (!isObject(args) || !relationsOf(model)) return out;
  writes(model, args["data"], out);
  if (operation === "upsert") {
    writes(model, args["create"], out);
    writes(model, args["update"], out);
  }
  reads(model, args, out);
  return out;
}

const sealedImport = new AsyncLocalStorage<true>();

/**
 * Run `fn` as a legacy text import (lib/data-plane.ts ensureText): its updates may compare a
 * sealed column with the plaintext the marker replaces (compare-and-set). Writes still need markers.
 * Awaited inside the scope: a PrismaPromise only starts when awaited.
 */
export const asSealedImport = <T>(fn: () => PromiseLike<T>): Promise<T> => sealedImport.run(true, async () => await fn());

/** Refuse a query that breaks the sealed columns' rule. Logs model and field, never a value. A backfill compares inside asSealedImport. */
export function guardSealedColumns(model: string | undefined, operation: string, args: unknown): void {
  if (!model) return;
  const cas = (operation === "update" || operation === "updateMany") && sealedImport.getStore() === true;
  const first = sealedColumnViolations(model, operation, args).find((v) => !(cas && v.in === "where"));
  if (!first) return;
  log.warn(`[sealed-columns] refused ${first.in} ${first.model}.${first.field} in ${model}.${operation}`);
  throw new SealedColumnError(first.model, first.field);
}

// Every query runs as the acting principal (acl/backstop.ts), then retries on a transient error.
export const prisma = basePrisma.$extends(aclExtension).$extends({
  query: {
    $allOperations({ operation, model, args, query }) {
      guardSealedColumns(model, operation, args);
      return withRetry(() => query(args), `prisma.${model ?? "raw"}.${operation}`);
    },
  },
});

export type AppPrismaClient = typeof prisma;

export type AppTransactionClient = Omit<
  AppPrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

export async function connectDb(): Promise<void> {
  await retryForever(() => basePrisma.$connect(), "prisma.connect");
  log.info("[db] Connected successfully");
}
