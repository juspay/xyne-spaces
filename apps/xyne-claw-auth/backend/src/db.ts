import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma, PrismaClient } from "@prisma/client";
import { TOOL_ERROR_CLASSES } from "xyne-claw-shared";
import { configTexts } from "xyne-claw-shared/agent-config-texts";
import { isRefsOnly, isSealedAnswer, isTextMarker, refIdOf } from "xyne-claw-shared/text-refs";
import { withRetry, retryForever } from "./retry.js";
import { createLogger } from "./logger.js";
import { aclExtension } from "./acl/backstop.js";
import { HttpError } from "./lib/http.js";
import { isLocalFolderContextItem, PLAIN_CONTEXT_KEYS } from "./lib/local-folder-context.js";
import { RUN_ERROR_CLASSES } from "./lib/run-error-class.js";
import { isTwinEventError } from "./lib/twin-event-error.js";
import { flowTokenIds, holdsDraftPrompt, isAgentCardFlow, isPlatformText, PLATFORM_TEXT } from "./lib/transit.js";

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
  ScheduledJob: ["task", "context", "label"],
  DesignSystem: ["designMd", "tokensCss"],
  CustomConnector: ["reviewNote"],
  AgentDelegationGrant: ["requestReason"],
};

export class SealedColumnError extends HttpError {
  constructor(
    readonly model: string,
    readonly field: string,
  ) {
    super(500, `${model}.${field} holds only markers`, "sealed-column");
    this.name = "SealedColumnError";
  }
}

type Violation = { model: string; field: string; in: "data" | "where" };

const isNullType = (v: unknown) => v === Prisma.DbNull || v === Prisma.JsonNull || v === Prisma.AnyNull;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && !isNullType(v);
const emptyOrMarker = (v: unknown) => v === undefined || v === null || v === "" || isNullType(v) || isTextMarker(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

// ── Run-text columns ──────────────────────────────────────────────────────────
// A run's text lives in the data plane. These columns hold its markers (`⟦ref:…⟧`, or a
// `{ sealedJson }` for JSON), or a notice claw-auth wrote itself (PLATFORM_TEXT): never the text.
// The error columns hold one class of RUN_ERROR_CLASSES, checked on writes only: a filter on a class is fine.
type Rule = (v: unknown) => boolean;
const nothing = (v: unknown) => v === undefined || v === null || v === "" || isNullType(v);
const refs: Rule = (v) => nothing(v) || (typeof v === "string" && (isRefsOnly(v) || isPlatformText(v)));
/** A run's answer: an agent's output format makes it JSON whose texts are markers. */
const answer: Rule = (v) => refs(v) || (typeof v === "string" && isSealedAnswer(v));
const sealedJson = (...plain: string[]): Rule => (v) =>
  nothing(v) || (isObject(v) && refIdOf(v["sealedJson"]) !== undefined && Object.keys(v).every((k) => k === "sealedJson" || plain.includes(k)));
const each = (rule: Rule): Rule => (v) => nothing(v) || (Array.isArray(v) && v.every(rule));
const errorClass: Rule = (v) => nothing(v) || (typeof v === "string" && RUN_ERROR_CLASSES.includes(v));

/** A tool call's args hold markers in every string leaf, but for the keys the follow-up recorders write plain. */
const PLAIN_ARG_KEYS = new Set(["questionId", "purpose", "outcome", "generationInput", "generationSource", "generationModel", "failureCode", "agentContextName"]);
const argsOk = (v: unknown, key = ""): boolean =>
  typeof v === "string" ? PLAIN_ARG_KEYS.has(key) || v === "Related questions" || isRefsOnly(v)
  : Array.isArray(v) ? v.every((x) => argsOk(x, key))
  : isObject(v) ? Object.entries(v).every(([k, x]) => argsOk(x, k))
  : true;

/** A card's result is the JSON `{ content, details? }` the runtime sealed: text blocks hold markers, no block holds data. */
const resultOk: Rule = (v) => {
  if (nothing(v) || typeof v !== "string") return nothing(v);
  if (isRefsOnly(v) || v === PLATFORM_TEXT.toolEndDropped || /^Follow-up (suggestions recorded|generation [a-z_]+)\.$/.test(v)) return true;
  let card: unknown;
  try {
    card = JSON.parse(v);
  } catch {
    return false;
  }
  return (
    isObject(card) &&
    Object.keys(card).every((k) => k === "content" || k === "details") &&
    (card["content"] === undefined || (Array.isArray(card["content"]) && card["content"].every((b) => isObject(b) && !("data" in b) && refs(b["text"])))) &&
    (card["details"] === undefined || (isObject(card["details"]) && Object.keys(card["details"]).every((k) => k === "clfTokens")))
  );
};

/** What a card says about its call besides markers: numbers, flags, a class and the artifacts' marker titles. */
const factsOk: Rule = (v) =>
  nothing(v) ||
  (isObject(v) &&
    Object.entries(v).every(([k, x]) =>
      k === "artifacts" ? each((a) => isObject(a) && refs(a["title"]))(x)
      : k === "errorClass" ? (TOOL_ERROR_CLASSES as readonly unknown[]).includes(x)
      : k === "argsHash" ? typeof x === "string" && /^[0-9a-f]{64}$/.test(x)
      : typeof x === "number" || typeof x === "boolean"));

const invocation: Rule = (v) =>
  isObject(v) && argsOk(v["args"]) && resultOk(v["result"]) && each(sealedJson())(v["citations"]) && sealedJson()(v["debug"]) && factsOk(v["facts"]);

/** An agent card stays a plain flow, a draft's without its prompt; any other card is `{ screenId, sealedJson }`, with at most its two token ids as `data`. */
const flow: Rule = (v) =>
  isObject(v) && (isAgentCardFlow(v["screenId"]) ? !holdsDraftPrompt(v) : (sealedJson("screenId", "data")(v) && (v["data"] === undefined || (isObject(v["data"]) && Object.keys(v["data"]).length === 2 && !!flowTokenIds(v)))));

/** An attached item keeps its kind and ids plain; every other value is a marker or a `{ sealedJson }`. A local folder stays plain. */
const contextItem: Rule = (v) =>
  isLocalFolderContextItem(v) || (isObject(v) && Object.entries(v).every(([k, x]) => PLAIN_CONTEXT_KEYS.has(k) || x == null || (typeof x === "string" ? isRefsOnly(x) : sealedJson()(x))));

/** A plan's texts and a pull request's title and description are markers. */
const planData: Rule = (v) => !isObject(v) || (each((t) => isObject(t) && refs(t["title"]))(v["todos"]) && refs(v["title"]) && refs(v["desc"]) && refs(v["document"]));

/** What a twin event's trace says besides its sealed JSON: which run, how far, and a gate's decision. */
const twinTrace: Rule = (v) =>
  nothing(v) ||
  (isObject(v) &&
    Object.entries(v).every(([k, x]) =>
      k === "sealedJson" ? refIdOf(x) !== undefined
      : k === "kind" ? x === "curate" || x === "synthesize" || x === "gate"
      : k === "decisionSource" ? typeof x === "string" && /^[a-z-]{1,40}$/.test(x)
      : k === "running" || k === "respond" ? typeof x === "boolean"
      : (k === "attempt" || k === "maxAttempts" || k === "confidence") && typeof x === "number"));

/** A search-eval hit holds its ids, rank and score (repositories/searchEvalRepository.ts toTopResults). */
const SEARCH_HIT_IDS = ["id", "xyneId", "messageId", "conversationId"];
const searchHit: Rule = (v) =>
  isObject(v) && Object.entries(v).every(([k, x]) => x === null || (SEARCH_HIT_IDS.includes(k) ? typeof x === "string" : (k === "rank" || k === "relevanceScore") && typeof x === "number"));

export const RUN_TEXT_COLUMNS: Readonly<Record<string, Readonly<Record<string, Rule>>>> = {
  AgentRun: { task: refs, result: answer, reasoning: refs, ratingComment: refs, toolInvocations: each(invocation) },
  ChatMessage: {
    content: answer,
    reasoning: refs,
    parts: each((p) => isObject(p) && refs(p["text"])),
    pendingActions: each(sealedJson("tool", "signature", "userId", "subagentId", "queuedBy", "resolution")),
    uiFlows: each(flow),
    attachedContext: each(contextItem),
  },
  ChatConversationMeta: { title: refs },
  ScheduledJobRun: { result: answer },
  GeneratedContent: { content: refs, data: sealedJson() },
  ArtifactAppAgentRun: { prompt: refs },
  AgentWidgetBinding: { data: planData },
  UserMemoryCandidate: { text: refs, editedText: refs },
  DigitalTwinPipelineEvent: { records: sealedJson(), trace: twinTrace, error: (v) => nothing(v) || isTwinEventError(v) },
  TwinBehaviorSignal: { triggerPreview: refs, gateReason: refs },
  TwinResponseFeedback: { incomingTask: refs, draftMessage: refs, finalMessage: refs },
  SearchEvalResult: { topResults: each(searchHit) },
  ArtifactComment: { body: refs, anchor: (v) => nothing(v) || (isObject(v) && refs(v["quote"])) },
};

const RUN_ERROR_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  AgentRun: ["error", "lastRetryReason"],
  ScheduledJobRun: ["error"],
  ArtifactAppAgentRun: ["error"],
};

/** An agent's config is readable but for the texts in it, each a marker. Checked on writes only. */
const isAgentConfig = (model: string, field: string) => model === "Agent" && field === "config";
function configOk(v: unknown): boolean {
  try {
    return configTexts(v).every((t) => isTextMarker(t.holder[t.field]));
  } catch {
    return false; // a list entry with a text and no id
  }
}

const runRule = (model: string, field: string): Rule | undefined => (Object.hasOwn(RUN_TEXT_COLUMNS[model] ?? {}, field) ? RUN_TEXT_COLUMNS[model]![field] : undefined);
const sealedOrRun = (model: string, field: string) => !!SEALED_COLUMNS[model]?.includes(field) || !!runRule(model, field);
const written = (model: string, field: string) => sealedOrRun(model, field) || isAgentConfig(model, field) || !!RUN_ERROR_COLUMNS[model]?.includes(field);

function sealedValueOk(field: string, v: unknown): boolean {
  if (field === "snapshot") return isObject(v) && emptyOrMarker(v["instruction"]) && emptyOrMarker(v["judgeQuestion"]);
  if (isObject(v) && Object.keys(v).length === 1 && "set" in v) return emptyOrMarker(v["set"]);
  return emptyOrMarker(v);
}

/** Whether `v` is what column `model.field` may be written with: a marker, a notice, a class (the scan imports this). */
export function storedValueOk(model: string, field: string, v: unknown): boolean {
  const set = isObject(v) && Object.keys(v).length === 1 && "set" in v;
  if (RUN_ERROR_COLUMNS[model]?.includes(field)) return errorClass(set ? v["set"] : v);
  if (isAgentConfig(model, field)) return configOk(set ? v["set"] : v);
  const rule = runRule(model, field);
  return rule ? rule(set ? v["set"] : v) : sealedValueOk(field, v);
}

/** A filter that compares nothing but "", null and markers: a filter on the text itself is an oracle. */
function onlyMarkers(v: unknown): boolean {
  if (typeof v === "string") return v === "" || isTextMarker(v);
  if (Array.isArray(v)) return v.every(onlyMarkers);
  return isObject(v) ? Object.values(v).every(onlyMarkers) : true;
}

/** A filter on a run column: "", markers, null, or an id-keyed `array_contains`: never a comparison with the text. */
const FILTER_ID_KEYS = ["signature", "screenId"];
function runFilterOk(v: unknown): boolean {
  if (typeof v === "string") return isRefsOnly(v);
  if (Array.isArray(v)) return v.every(runFilterOk);
  if (!isObject(v)) return true;
  return Object.entries(v).every(([k, x]) =>
    k === "array_contains" ? Array.isArray(x) && x.every((i) => isObject(i) && Object.keys(i).every((id) => FILTER_ID_KEYS.includes(id))) : runFilterOk(x));
}

let relations: Map<string, Map<string, string>> | undefined;
/** Models whose writes or filters can reach a sealed column, themselves or through relations. */
let reaching: Set<string> | undefined;
function relationsOf(model: string): Map<string, string> | undefined {
  if (!relations || !reaching) {
    relations = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, new Map(m.fields.filter((f) => f.kind === "object").map((f) => [f.name, f.type]))]));
    const r = new Set([...Object.keys(SEALED_COLUMNS), ...Object.keys(RUN_TEXT_COLUMNS), ...Object.keys(RUN_ERROR_COLUMNS)]);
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
    if (written(model, key)) {
      if (!storedValueOk(model, key, v)) out.push({ model, field: key, in: "data" });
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
    else if (sealedOrRun(model, key)) {
      if (!(runRule(model, key) ? runFilterOk(v) : onlyMarkers(v))) out.push({ model, field: key, in: "where" });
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
      if (sealedOrRun(model, key)) out.push({ model, field: key, in: "where" });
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
    if (typeof f === "string" && sealedOrRun(model, f)) out.push({ model, field: f, in: "where" });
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
