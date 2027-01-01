/**
 * Subagent CRUD + share management.
 *
 * Visibility model:
 *  - All custom subagents (subagent_definitions rows where enabled=true) are
 *    globally visible to every authenticated user. GET routes are open.
 *  - Anyone authenticated can CREATE a new subagent (the requester becomes
 *    the owner via createdByUserId).
 *  - Edit / delete / share-management require: owner OR agent admin OR an
 *    explicit share row with role EDITOR.
 *  - Built-in subagents (xyne-claw-shared SUBAGENT_DEFINITIONS) are
 *    surfaced read-only and validation rejects creating a custom row with
 *    a built-in name, so the runtime resolver's "built-in wins" rule is
 *    unambiguous.
 */

import { Router, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { asyncHandler, ok, badRequest, unauthorized, notFound, HttpError, G4_PAUSED } from "../lib/http.js";
import { prisma } from "../db.js";
import { writeAuditLog } from "../lib/audit.js";
import { connectorBox, connectorIntake, sealTypedConnector } from "../lib/connector-credentials.js";
import {
  subagentDefinitionRepository,
  subagentShareRepository,
  userRepository,
} from "../repositories/index.js";
import { getRequesterId, getOrgId, isAgentAdmin } from "../middleware/agent-acl.js";
import { guard } from "../acl/guard.js";
import { isPersonInOrg, isSelf, principalOf } from "../acl/principal.js";
import { handleTarget, requireAdminPasskey } from "../lib/admin-passkey.js";
import * as org from "../acl/policies/org.js";
import * as subagent from "../acl/policies/subagent.js";
import { resolveCanonicalUserIdOrSelf } from "../lib/users-jit.js";
import {
  ValidationError,
  validateSubagentInput,
  nextChecksVersion,
  type ValidatedSubagentInput,
} from "../lib/subagent-resolver.js";
import { storeText, TEXT_AGENT, type TextSource } from "../lib/data-plane.js";
import { hasAnyMarker, isTextMarker } from "xyne-claw-shared/text-refs";
import { TextInput, textSource } from "./texts.js";
import { SUBAGENT_DEFINITIONS, SUBAGENT_TEMPLATES, getSubagentTemplate, loadTemplateSamples, validateDecideQuestions } from "xyne-claw-shared";
import { evalChecksViaClaw, tryChecksViaClaw } from "../services/xorTryClient.js";
import { aggregateCalls } from "../lib/fast-subagent-ops.js";
import { runDriftCheck } from "../queue/fast-drift-sweeper.js";
import { runRegressionGate } from "../lib/subagent-eval-gate.js";
import type { DecideQuestion } from "xyne-claw-shared";
import type { SubagentSample } from "../lib/subagent-resolver.js";

import { createLogger } from "../logger.js";
import { SPACES_SERVERS } from "../lib/spaces-session-server-types.js";
const log = createLogger("subagents");
const router = Router();

// Instance-slug convention, identical to AgentMcpConnection.slug.
const SUBAGENT_MCP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const isValidInstanceSlug = (v: unknown): v is string =>
  typeof v === "string" && SUBAGENT_MCP_SLUG_RE.test(v);

const jsonOrNull = (v: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull =>
  v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue);

function fastColumns(
  v: Awaited<ReturnType<typeof validateSubagentInput>>,
  existing: { checks: unknown; checksVersion: number } | null,
) {
  const checksVersion = nextChecksVersion(existing, v.checks);
  return {
    ...(v.fast !== undefined ? { fast: v.fast } : {}),
    ...(v.checks !== undefined ? { checks: jsonOrNull(v.checks) } : {}),
    ...(checksVersion !== undefined ? { checksVersion } : {}),
    ...(v.model !== undefined ? { model: v.model } : {}),
    ...(v.budget !== undefined ? { budget: jsonOrNull(v.budget) } : {}),
  };
}

/**
 * The prompt and samples put at the data plane: what their columns hold (a marker, or null
 * samples). A field the row already holds (its marker, or the same legacy text) is not put again.
 * A sealed field was validated in the browser; the server sees only its size.
 * `changed` gets the name of each text that differs from before, as it is stored: a text keeps its
 * marker, and is live even when a later one is refused.
 */
async function storeSubagentTexts(
  req: Request,
  row: { orgId: string; subagentId: string },
  v: Pick<ValidatedSubagentInput, "systemPrompt" | "samples">,
  existing: { systemPrompt: string; samples: unknown } | null,
  reason?: "clone",
  changed: string[] = [],
): Promise<{ systemPrompt?: string; samples?: string | typeof Prisma.JsonNull }> {
  const actor = { orgId: row.orgId, userId: getRequesterId(req) ?? TEXT_AGENT };
  const put = async (kind: "subagent-prompt" | "subagent-samples", field: string, raw: unknown, current: unknown) => {
    if (raw === current) return undefined;
    const input = TextInput.safeParse(raw);
    if (!input.success || (typeof input.data === "string" && hasAnyMarker(input.data))) throw badRequest(`${field}: send the text, a sealed text or the marker the row holds`);
    const { source, base }: { source: TextSource; base?: number } = reason && typeof input.data === "string" ? { source: { plain: input.data, reason } } : textSource(req, input.data);
    const stored = await storeText(actor, kind, row, source, { base });
    if (stored.changed) changed.push(field);
    if (kind === "subagent-prompt" && stored.facts.empty) throw badRequest("systemPrompt cannot be empty");
    return stored.marker;
  };
  const systemPrompt = await put("subagent-prompt", "systemPrompt", v.systemPrompt, existing?.systemPrompt);
  const current = existing?.samples;
  const samples =
    v.samples === undefined
      ? undefined
      : v.samples === null
        ? Prisma.JsonNull
        : await put("subagent-samples", "samples", Array.isArray(v.samples) ? JSON.stringify(v.samples) : v.samples, isTextMarker(current) ? current : JSON.stringify(current ?? null));
  return { ...(systemPrompt ? { systemPrompt } : {}), ...(samples ? { samples } : {}) };
}

/** A sealed create names its row (texts/intake with create): the subagent is made with that id. */
function sealedRowId(req: Request, v: Pick<ValidatedSubagentInput, "systemPrompt" | "samples">): { id?: string } {
  const sealed = [v.systemPrompt, v.samples].some((f) => !!f && typeof f === "object" && !Array.isArray(f));
  if (!sealed) return {};
  const id = (req.body as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string" || !/^c[0-9a-f]{24}$/.test(id)) throw badRequest("id (the intake's rowId) is required with a sealed text");
  return { id };
}

/** Create a subagent row with its texts put after it (their slots name the row); a failed put removes the row. */
async function createWithTexts(req: Request, v: Pick<ValidatedSubagentInput, "systemPrompt" | "samples">, data: Prisma.SubagentDefinitionCreateInput, reason?: "clone") {
  const created = await subagentDefinitionRepository.create({ ...sealedRowId(req, v), ...data, systemPrompt: "" });
  const orgId = created.orgId!;
  try {
    const texts = await storeSubagentTexts(req, { orgId, subagentId: created.id }, v, null, reason);
    return await subagentDefinitionRepository.update(created.name, orgId, texts);
  } catch (err) {
    await prisma.subagentDefinition.delete({ where: { id: created.id } }).catch(() => {});
    throw err;
  }
}

// ── Audit ────────────────────────────────────────────────────────────────

type SubagentRow = Awaited<ReturnType<typeof subagentDefinitionRepository.update>>;

/** One audit row for a change to a subagent: ids and field names, never a text. */
async function audit(req: Request, row: Pick<SubagentRow, "id" | "orgId">, kind: "create" | "clone" | "update" | "disable" | "enable" | "share" | "unshare", detail: { templateId?: string; changed?: string[]; userId?: string; role?: string } = {}): Promise<void> {
  const actorUserId = getRequesterId(req);
  await writeAuditLog({
    orgId: row.orgId,
    ...(actorUserId ? { actorUserId } : {}),
    eventType: kind === "create" || kind === "clone" ? "SUBAGENT_CREATED" : "SUBAGENT_UPDATED",
    targetId: row.id,
    description: `Subagent ${row.id}: ${[kind, detail.changed?.join(", ") ?? detail.userId].filter(Boolean).join(" ")}`,
    metadata: { kind, ...detail },
  });
}

const AUDITED_FIELDS = ["description", "progressLabels", "systemPrompt", "paramName", "paramDescription", "tools", "mcpInstanceMap", "fast", "checks", "samples", "model", "budget"] as const;

/** The names of the fields an update changed. A text keeps its marker when it changes, so those are named in `texts`. */
function changedFields(before: SubagentRow, after: SubagentRow, texts: string[]): string[] {
  return AUDITED_FIELDS.filter((f) => texts.includes(f) || JSON.stringify(before[f]) !== JSON.stringify(after[f]));
}

// ── Response shapes ──────────────────────────────────────────────────────

function builtinAsListItem(d: typeof SUBAGENT_DEFINITIONS[number]) {
  return {
    source: "builtin" as const,
    name: d.name,
    description: d.description,
    progressLabels: d.progressLabels,
    systemPrompt: d.systemPrompt,
    paramName: d.paramName,
    paramDescription: d.paramDescription,
    serverType: d.serverType,
    enabled: true,
    skills: [] as Array<{ id: string; slug: string; name: string }>,
    createdByUserId: null as string | null,
    createdByName: null as string | null,
    createdByEmail: null as string | null,
    shares: [] as Array<{ userId: string; role: string; name: string; email: string }>,
  };
}

type DbRow = Awaited<ReturnType<typeof subagentDefinitionRepository.findByName>>;

function dbRowAsListItem(
  row: NonNullable<DbRow>,
  shares: Awaited<ReturnType<typeof subagentShareRepository.listBySubagent>> = [],
  creator: { name: string | null; email: string | null } | null = null,
) {
  return {
    source: "custom" as const,
    id: row.id,
    name: row.name,
    description: row.description,
    progressLabels: row.progressLabels,
    systemPrompt: row.systemPrompt,
    paramName: row.paramName,
    paramDescription: row.paramDescription,
    tools: row.tools,
    /** `{ serverType: instanceSlug }` map. `{}` or null = inherit all
     *  agent-pinned instances. Editor UI reads this to render per-server
     *  instance dropdowns. */
    mcpInstanceMap: row.mcpInstanceMap ?? {},
    fast: row.fast,
    checks: row.checks ?? [],
    checksVersion: row.checksVersion,
    samples: row.samples ?? [],
    model: row.model,
    budget: row.budget ?? {},
    evalReport: row.evalReport ?? null,
    enabled: row.enabled,
    createdByUserId: row.createdByUserId,
    // Resolved display name/email of the creator (createdByUserId is a bare
    // column with no User relation, so callers batch-resolve and pass it in).
    createdByName: creator?.name ?? null,
    createdByEmail: creator?.email ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    skills: row.skills.map((s) => ({
      id: s.skill.id,
      slug: s.skill.slug,
      name: s.skill.name,
    })),
    shares: shares.map((s) => ({
      userId: s.userId,
      role: s.role,
      name: s.user.name ?? "",
      email: s.user.email ?? "",
    })),
  };
}



// ── GET / — list all (builtins + customs) ────────────────────────────────
router.get("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  // Custom subagents of the person's org (built-ins are platform-wide below).
  const p = principalOf(req);
  if (!isPersonInOrg(p)) throw badRequest("orgId is required");
  const customs = await subagentDefinitionRepository.listAll(p.orgId);
  // Batch-load shares for every custom in one query so the list view can
  // show share badges without N round-trips.
  const sharesByDef = new Map<string, Awaited<ReturnType<typeof subagentShareRepository.listBySubagent>>>();
  for (const c of customs) {
    const rows = await subagentShareRepository.listBySubagent(c.id);
    sharesByDef.set(c.id, rows);
  }
  // Batch-resolve creator names (createdByUserId has no User relation).
  const creatorIds = [...new Set(customs.map((c) => c.createdByUserId).filter((x): x is string => !!x))];
  const creators = creatorIds.length
    ? await prisma.user.findMany({ where: { id: { in: creatorIds } }, select: { id: true, name: true, email: true } })
    : [];
  const creatorById = new Map(creators.map((u) => [u.id, u]));
  const items = [
    ...SUBAGENT_DEFINITIONS.map(builtinAsListItem),
    ...customs.map((c) => {
      const item = dbRowAsListItem(c, sharesByDef.get(c.id) ?? [], c.createdByUserId ? creatorById.get(c.createdByUserId) ?? null : null);
      // A stored text's count isn't claw-auth's to know.
      return { ...item, samples: [], sampleCount: Array.isArray(c.samples) ? c.samples.length : isTextMarker(c.samples) ? null : 0, evalReport: null };
    }),
  ];
  ok(res, items);
}));

// ── GET /fast/stats — fast subagent dashboard ─────────────────────────────
router.get("/fast/stats", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  if (!getRequesterId(req)) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const days = Math.min(30, Math.max(1, Number(req.query["days"]) || 7));
  const now = Date.now();
  const rows = await prisma.fastSubagentCall.findMany({
    where: { orgId, completedAt: { gte: new Date(now - days * 86_400_000) } },
    select: { subagentName: true, completedAt: true, durationMs: true, isError: true, fast: true, model: true, parentModel: true, tokensIn: true, tokensOut: true, tokensCacheRead: true, tokensCacheWrite: true, fallbacks: true, xorCalls: true, xorItems: true, xorAnswers: true, xorUnsure: true, xorUnavailable: true, xorCached: true, quotaBlocked: true },
    orderBy: { completedAt: "desc" },
    take: 50_000,
  });
  const stats = aggregateCalls(rows, days, now);
  const defs = await prisma.subagentDefinition.findMany({
    where: { orgId, enabled: true, fast: true },
    select: { name: true, budget: true, evalReport: true, checksVersion: true },
  });
  const known = [...new Set(["ui-tester", ...defs.map((d) => d.name), ...stats.map((x) => x.subagentName)])];
  const reviews = await prisma.xorReviewSample.groupBy({ by: ["subagentName", "verdict"], where: { orgId, subagentName: { in: known } }, _count: { _all: true } });
  const alerts = await prisma.fastSubagentAlert.findMany({ where: { orgId }, orderBy: [{ acknowledgedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }], take: 30 });
  const subagents = known.map((name) => {
    const s = stats.find((x) => x.subagentName === name);
    const def = defs.find((d) => d.name === name);
    const r = (v: string | null) => reviews.find((x) => x.subagentName === name && x.verdict === v)?._count._all ?? 0;
    const evalRep = def?.evalReport as { report?: { models?: Array<{ overall?: { accuracy?: number; confidentWrong?: number } }>; ranAt?: string }; checksVersion?: number } | null | undefined;
    const reviewed = r("correct") + r("wrong");
    return {
      subagentName: name,
      builtin: name === "ui-tester" && !def,
      calls: s?.calls ?? 0,
      stats: s ?? null,
      budget: def?.budget ?? null,
      eval: evalRep?.report?.models?.[0]?.overall ? { accuracy: evalRep.report.models[0].overall.accuracy ?? null, confidentWrong: evalRep.report.models[0].overall.confidentWrong ?? null, ranAt: evalRep.report.ranAt ?? null, stale: evalRep.checksVersion !== def?.checksVersion } : null,
      reviews: { pending: r(null), correct: r("correct"), wrong: r("wrong"), wrongRate: reviewed > 0 ? Math.round((r("wrong") / reviewed) * 1000) / 10 : null },
    };
  });
  ok(res, { days, subagents, alerts });
}));

// ── POST /fast/drift/check — run the drift check now (admin) ─────────────
router.post("/fast/drift/check", guard({ who: ["user"], check: org.agentAdmin }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  ok(res, { created: await runDriftCheck(orgId) });
}));

// ── POST /fast/alerts/:id/ack ─────────────────────────────────────────────
router.post("/fast/alerts/:id/ack", guard({ who: ["user"], params: { id: subagent.alert } }), asyncHandler(async (req: Request, res: Response) => {
  if (!getRequesterId(req)) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw notFound("alert not found");
  const { count } = await prisma.fastSubagentAlert.updateMany({ where: { id: String(req.params.id), orgId }, data: { acknowledgedAt: new Date() } });
  if (count === 0) throw notFound("alert not found");
  ok(res);
}));

// ── GET /fast/reviews — confident xor answers waiting for a human verdict ─
// Review samples hold items from people's runs: a subagent's editors (or an agent admin) only.
router.get("/fast/reviews", guard({
  who: ["user"],
  query: { subagent: subagent.reviewSubagent },
  check: (p, req) => typeof req.query["subagent"] === "string" && req.query["subagent"] !== "" ? true : subagent.reviewAll(p),
}), asyncHandler(async (req: Request, res: Response) => {
  if (!getRequesterId(req)) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const subagent = typeof req.query["subagent"] === "string" ? req.query["subagent"] : undefined;
  const items = await prisma.xorReviewSample.findMany({
    where: { orgId, verdict: null, ...(subagent ? { subagentName: subagent } : {}) },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, subagentName: true, item: true, questionId: true, question: true, value: true, confidence: true, createdAt: true },
  });
  ok(res, items);
}));

// ── POST /fast/reviews/:id — mark a confident answer right or wrong ──────
router.post("/fast/reviews/:id", guard({ who: ["user"], params: { id: subagent.review } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  const verdict = (req.body as Record<string, unknown>)?.["verdict"];
  if (verdict !== "correct" && verdict !== "wrong") throw badRequest('verdict must be "correct" or "wrong"');
  if (!orgId) throw notFound("review sample not found");
  const { count } = await prisma.xorReviewSample.updateMany({
    where: { id: String(req.params.id), orgId },
    data: { verdict, reviewedBy: requesterId, reviewedAt: new Date() },
  });
  if (count === 0) throw notFound("review sample not found");
  ok(res);
}));

// ── GET /templates — cloneable fast subagent templates ───────────────────
router.get("/templates", guard({ who: ["user"], check: org.member }), asyncHandler(async (_req: Request, res: Response) => {
  const items = await Promise.all(
    SUBAGENT_TEMPLATES.map(async (t) => ({
      id: t.id,
      title: t.title,
      summary: t.summary,
      requires: t.requires,
      defaultName: t.defaults.name,
      fast: t.defaults.fast,
      tools: t.defaults.tools.custom,
      checks: t.defaults.checks.length,
      samples: (await loadTemplateSamples(t)).length,
      screenshotSamples: Boolean(t.imageSamples),
    })),
  );
  ok(res, items);
}));

// ── POST /templates/:id/clone — create a subagent from a template ────────
router.post("/templates/:id/clone", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const template = getSubagentTemplate(typeof req.params.id === "string" ? req.params.id : "");
  if (!template) throw notFound("template not found");
  const requested = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim() : null;
  const name = requested ?? (await freeName(template.defaults.name, orgId));
  const samples = await loadTemplateSamples(template);
  const validated = await validateSubagentInput(
    prisma,
    { ...template.defaults, name, samples, tools: template.defaults.tools },
    { isCreate: true, orgId },
  ).catch((err) => {
    if (err instanceof ValidationError) throw new HttpError(400, err.message, undefined, { field: err.field });
    throw err;
  });
  const created = await createWithTexts(req, validated, {
    name: validated.name,
    description: validated.description,
    progressLabels: validated.progressLabels,
    systemPrompt: "",
    paramName: validated.paramName,
    paramDescription: validated.paramDescription,
    tools: validated.tools as object,
    ...fastColumns(validated, null),
    createdByUserId: requesterId,
    org: { connect: { id: orgId } },
  }, "clone");
  await audit(req, created, "clone", { templateId: template.id });
  log.info(`[subagents/clone] template=${template.id} name=${created.name} samples=${samples.length} userId=${requesterId}`);
  res.status(201).json({ success: true, data: dbRowAsListItem(created, []) });
}));

async function freeName(base: string, orgId: string): Promise<string> {
  for (let i = 1; i <= 20; i++) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    const taken = await prisma.subagentDefinition.findUnique({ where: { orgId_name: { orgId, name: candidate } }, select: { id: true } });
    if (!taken) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

// ── GET /:name — single subagent ─────────────────────────────────────────
router.get("/:name", guard({ who: ["user"], params: { name: subagent.see } }), asyncHandler(async (req: Request, res: Response) => {
  const name = typeof req.params.name === "string" ? req.params.name : "";
  if (!name) throw badRequest("name is required");

  const builtin = SUBAGENT_DEFINITIONS.find((d) => d.name === name);
  if (builtin) return ok(res, builtinAsListItem(builtin));

  const row = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!row) {
    log.warn(`[subagents/get] subagent org-scoped miss name=${name} orgId=${getOrgId(req) ?? "none"} userId=${getRequesterId(req) ?? "none"}`);
    throw notFound("subagent not found");
  }
  const shares = await subagentShareRepository.listBySubagent(row.id);
  const creator = row.createdByUserId
    ? await prisma.user.findUnique({
      where: { id: row.createdByUserId },
      select: { name: true, email: true },
    })
    : null;

  ok(res, dbRowAsListItem(row, shares, creator));
}));

// ── POST / — create (any authenticated user) ─────────────────────────────
router.post("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized("x-user-id header is required");
  }
  const orgId = getOrgId(req);
  if (!orgId) {
    log.warn(`[subagents/create] orgId is required requesterId=${requesterId} name=${typeof req.body?.name === "string" ? req.body.name : "none"}`);
    throw badRequest("orgId is required");
  }
  const validated = await validateSubagentInput(prisma, req.body, { isCreate: true, orgId }).catch((err) => {
    if (err instanceof ValidationError) throw new HttpError(400, err.message, undefined, { field: err.field });
    throw err;
  });

  const created = await createWithTexts(req, validated, {
    name: validated.name,
    description: validated.description,
    progressLabels: validated.progressLabels,
    systemPrompt: "",
    paramName: validated.paramName,
    paramDescription: validated.paramDescription,
    tools: validated.tools as object,
    // Persist only when non-empty. Storing {} would be indistinguishable
    // from "no map set" downstream — null is the canonical empty.
    ...(Object.keys(validated.mcpInstanceMap).length > 0
      ? { mcpInstanceMap: validated.mcpInstanceMap as object }
      : {}),
    ...fastColumns(validated, null),
    createdByUserId: requesterId,
    // Phase-2: stamp the creating org so no null-org subagent is minted (which
    // would block the future NOT-NULL flip).
    org: { connect: { id: orgId } },
    ...(validated.skillIds.length > 0
      ? {
          skills: {
            create: validated.skillIds.map((skillId) => ({ skillId })),
          },
        }
      : {}),
  });
  await audit(req, created, "create");

  res.status(201).json({ success: true, data: dbRowAsListItem(created, []) });
}));

const storedChecks = (v: unknown): DecideQuestion[] | null => (Array.isArray(v) && v.length > 0 ? (v as DecideQuestion[]) : null);
const storedSamples = (v: unknown): SubagentSample[] => (Array.isArray(v) ? (v as SubagentSample[]) : []);
const MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,100}$/;

function parseModels(raw: unknown, min: number): string[] | undefined {
  if (raw === undefined || raw === null) {
    if (min > 0) throw badRequest(`compare must list at least ${min} model id`);
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length < min || raw.length > 3 || !raw.every((m) => typeof m === "string" && MODEL_ID_RE.test(m))) {
    throw badRequest(`compare must be ${Math.max(min, 1)}–3 model ids`);
  }
  return raw as string[];
}

function parseVariants(raw: unknown): Record<string, string[]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .filter(([, v]) => Array.isArray(v))
      .map(([k, v]) => [k, (v as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 4)]),
  );
}

// ── POST /checks/eval-all — score every subagent's checks on new models (admin) ─
router.post("/checks/eval-all", guard({ who: ["user"], check: org.agentAdmin }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("x-user-id header is required");
  if (G4_PAUSED) throw new HttpError(409, "eval-paused");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const compare = parseModels((req.body as Record<string, unknown>)?.["compare"], 1)!;
  const rows = await prisma.subagentDefinition.findMany({
    where: { orgId, enabled: true, NOT: [{ checks: { equals: Prisma.DbNull } }, { samples: { equals: Prisma.DbNull } }] },
    select: { id: true, name: true, checks: true, samples: true, checksVersion: true },
    take: 50,
  });
  const results = [];
  for (const row of rows) {
    const checks = storedChecks(row.checks);
    const samples = storedSamples(row.samples);
    if (!checks || samples.length === 0) continue;
    const r = await evalChecksViaClaw({ checks, samples, compare });
    if (!r.ok) {
      results.push({ name: row.name, error: r.error });
      continue;
    }
    await prisma.subagentDefinition.update({
      where: { id: row.id },
      data: { evalReport: { ...r, checksVersion: row.checksVersion, ranBy: requesterId } as unknown as Prisma.InputJsonValue },
    });
    results.push({
      name: row.name,
      overall: r.report.models.map((m) => ({ model: m.model, accuracy: m.overall.accuracy, unsureRate: m.overall.unsureRate, confidentWrong: m.overall.confidentWrong })),
      regressions: r.regressions.flatMap((x) => x.regressions.map((g) => ({ model: x.model, ...g }))),
    });
  }
  ok(res, { compare, subagents: results });
}));

// ── POST /:name/checks/eval — score this subagent's checks on its samples ───
router.post("/:name/checks/eval", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("x-user-id header is required");
  const name = typeof req.params.name === "string" ? req.params.name : "";
  const existing = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!existing) throw notFound("subagent not found");
  if (G4_PAUSED) throw new HttpError(409, "eval-paused");
  const body = (req.body ?? {}) as Record<string, unknown>;
  const checks = storedChecks(existing.checks);
  const samples = storedSamples(existing.samples);
  if (!checks) throw badRequest("this subagent has no checks yet");
  if (samples.length === 0) throw badRequest("save at least one sample from Try it before running evals");
  const compare = parseModels(body["compare"], 0);
  const variants = parseVariants(body["variants"]);
  const r = await evalChecksViaClaw({ checks, samples, ...(compare ? { compare } : {}), ...(variants ? { variants } : {}) });
  if (!r.ok) throw new HttpError(r.status, r.error);
  const evalReport = { ...r, checksVersion: existing.checksVersion, ranBy: requesterId };
  await prisma.subagentDefinition.update({ where: { id: existing.id }, data: { evalReport: evalReport as unknown as Prisma.InputJsonValue } });
  ok(res, evalReport);
}));

// ── POST /checks/try — run one xor decision on a pasted sample ──────────
router.post("/checks/try", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  if (!getRequesterId(req)) throw unauthorized("x-user-id header is required");
  const body = (req.body ?? {}) as { checks?: unknown; text?: unknown; image?: unknown; context?: unknown };
  const v = validateDecideQuestions(body.checks);
  if ("error" in v) throw new HttpError(400, `checks: ${v.error}`, undefined, { field: "checks" });
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const image = typeof body.image === "string" ? body.image : "";
  if (!text && !image) throw badRequest("paste some text or add a screenshot to try");
  const result = await tryChecksViaClaw({
    questions: v.questions,
    item: { ...(text ? { text } : {}), ...(image ? { image } : {}) },
    ...(typeof body.context === "string" && body.context.trim() ? { context: body.context } : {}),
  });
  if (!result.ok) throw new HttpError(result.status, result.error);
  ok(res, { answers: result.answers, unavailable: result.unavailable, ms: result.ms });
}));

// ── PUT /:name — update (owner OR admin OR EDITOR share) ─────────────────
router.put("/:name", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized("x-user-id header is required");
  }
  const name = typeof req.params.name === "string" ? req.params.name : "";
  if (!name) throw badRequest("name is required");

  if (SUBAGENT_DEFINITIONS.some((d) => d.name === name)) {
    throw badRequest(`"${name}" is a built-in subagent and cannot be modified`);
  }
  const existing = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!existing) {
    log.warn(`[subagents/update] subagent org-scoped miss name=${name} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("subagent not found");
  }


  const incomingName = (req.body as Record<string, unknown>)?.["name"];
  if (typeof incomingName === "string" && incomingName !== name) {
    throw badRequest("name is immutable");
  }

  const validated = await validateSubagentInput(
    prisma,
    { ...(req.body as Record<string, unknown>), name } as Parameters<typeof validateSubagentInput>[1],
    { isCreate: false, orgId: existing.orgId, linkedSkillIds: existing.skills.map((s) => s.skillId) },
  ).catch((err) => {
    if (err instanceof ValidationError) throw new HttpError(400, err.message, undefined, { field: err.field });
    throw err;
  });

  if ((req.body as Record<string, unknown>)?.["force"] !== true) {
    const gate = await runRegressionGate({
      oldChecks: storedChecks(existing.checks),
      newChecks: validated.checks,
      samples: Array.isArray(validated.samples) ? validated.samples : validated.samples === null ? [] : storedSamples(existing.samples),
      evaluate: G4_PAUSED ? async () => ({ ok: false, status: 409, error: "eval-paused" }) : (r) => evalChecksViaClaw(r),
    });
    if (gate.blocked) {
      log.info(`[subagents/update] eval gate blocked name=${name} ${gate.from}% → ${gate.to}%`);
      throw new HttpError(
        409,
        `The new checks score worse on this subagent's samples (${gate.from}% → ${gate.to}% confident and right). Rephrase them, or save anyway.`,
        "EVAL_REGRESSION",
        { regression: gate },
      );
    }
  }

  const changed: string[] = [];
  try {
    const texts = await storeSubagentTexts(req, { orgId: existing.orgId!, subagentId: existing.id }, validated, existing, undefined, changed);
    const updated = await subagentDefinitionRepository.update(name, existing.orgId, {
      ...texts,
      description: validated.description,
      progressLabels: validated.progressLabels,
      paramName: validated.paramName,
      paramDescription: validated.paramDescription,
      tools: validated.tools as object,
      // Prisma's nullable-JSON-column convention: use `Prisma.JsonNull` to
      // clear back to inherit-all; non-empty replaces it.
      mcpInstanceMap: Object.keys(validated.mcpInstanceMap).length > 0
        ? (validated.mcpInstanceMap as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      ...fastColumns(validated, existing),
    });
    changed.splice(0, changed.length, ...changedFields(existing, updated, changed));
    await subagentDefinitionRepository.replaceSkills(updated.id, validated.skillIds);
    const had = existing.skills.map((s) => s.skillId).sort().join();
    if (had !== [...new Set(validated.skillIds)].sort().join()) changed.push("skills");
  } finally {
    if (changed.length > 0) await audit(req, existing, "update", { changed });
  }
  const refreshed = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  const shares = refreshed ? await subagentShareRepository.listBySubagent(refreshed.id) : [];
  ok(res, dbRowAsListItem(refreshed!, shares));
}));

// ── DELETE /:name — soft-delete (owner OR admin OR EDITOR share) ─────────
router.delete("/:name", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized("x-user-id header is required");
  }
  const name = typeof req.params.name === "string" ? req.params.name : "";
  if (!name) throw badRequest("name is required");
  if (SUBAGENT_DEFINITIONS.some((d) => d.name === name)) {
    throw badRequest(`"${name}" is a built-in subagent and cannot be deleted`);
  }
  const existing = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!existing) {
    log.warn(`[subagents/delete] subagent org-scoped miss name=${name} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("subagent not found");
  }
  // An agent admin's change to another person's subagent, also when it is shared with them. Its
  // creator and other editors aren't asked.
  if (!isSelf(principalOf(req), existing.createdByUserId) && (await isAgentAdmin(requesterId, existing.orgId))) await requireAdminPasskey(req, "subagent-delete", handleTarget({ id: existing.id, slug: name }), "agent-admin");
  await subagentDefinitionRepository.disable(name, existing.orgId);
  if (existing.enabled) await audit(req, existing, "disable");
  ok(res);
}));

// ── POST /:name/enable — undo soft-delete (owner OR admin OR EDITOR share) ──
router.post("/:name/enable", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized("x-user-id header is required");
  }
  const name = typeof req.params.name === "string" ? req.params.name : "";
  if (!name) throw badRequest("name is required");
  if (SUBAGENT_DEFINITIONS.some((d) => d.name === name)) {
    throw badRequest("built-ins are always enabled");
  }
  const existing = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!existing) {
    log.warn(`[subagents/restore] subagent org-scoped miss name=${name} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("subagent not found");
  }
  const updated = await subagentDefinitionRepository.enable(name, existing.orgId);
  if (!existing.enabled) await audit(req, existing, "enable");
  const shares = await subagentShareRepository.listBySubagent(updated.id);
  ok(res, dbRowAsListItem(updated, shares));
}));

// ── Shares ───────────────────────────────────────────────────────────────

router.get("/:name/shares", guard({ who: ["user"], params: { name: subagent.see } }), asyncHandler(async (req: Request, res: Response) => {
  const name = typeof req.params.name === "string" ? req.params.name : "";
  if (!name) throw badRequest("name is required");
  if (SUBAGENT_DEFINITIONS.some((d) => d.name === name)) {
    return ok(res, []);
  }
  const row = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!row) {
    log.warn(`[subagents/shares] subagent org-scoped miss name=${name} orgId=${getOrgId(req) ?? "none"} userId=${getRequesterId(req) ?? "none"}`);
    throw notFound("subagent not found");
  }
  const shares = await subagentShareRepository.listBySubagent(row.id);
  ok(res, shares.map((s) => ({
    userId: s.userId,
    role: s.role,
    name: s.user.name ?? "",
    email: s.user.email ?? "",
    sharedBy: s.sharedBy ?? null,
    createdAt: s.createdAt,
  })));
}));

router.post("/:name/shares", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized("x-user-id header is required");
  }
  const name = typeof req.params.name === "string" ? req.params.name : "";
  if (!name) throw badRequest("name is required");
  if (SUBAGENT_DEFINITIONS.some((d) => d.name === name)) {
    throw badRequest("built-in subagents cannot be shared");
  }
  const row = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!row) {
    log.warn(`[subagents/share] subagent org-scoped miss name=${name} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("subagent not found");
  }

  const body = req.body as { userIdOrEmail?: string; role?: string };
  const userIdOrEmail = (body.userIdOrEmail ?? "").trim();
  const role = (body.role ?? "EDITOR").toUpperCase();
  if (!userIdOrEmail) {
    throw badRequest("userIdOrEmail is required");
  }
  if (role !== "EDITOR") {
    throw badRequest('role must be "EDITOR"');
  }

  // Resolve userIdOrEmail to a real userId. Accept either form so the
  // frontend can let users type an email without an extra lookup hop.
  let target = await userRepository.findById(userIdOrEmail);
  const requesterOrgId = getOrgId(req);
  if (!target && requesterOrgId) {
    target = await prisma.user.findFirst({ where: { email: userIdOrEmail, orgId: requesterOrgId } });
  }
  if (!target || target.orgId !== row.orgId) {
    throw notFound(`No user matches "${userIdOrEmail}"`);
  }
  if (target.id === row.createdByUserId) {
    throw badRequest("owner is already the creator — no share needed");
  }

  // As for an agent: only an agent admin's change to another person's.
  if (!isSelf(principalOf(req), row.createdByUserId) && (await isAgentAdmin(requesterId, row.orgId))) await requireAdminPasskey(req, "subagent-share", `${handleTarget({ id: row.id, slug: name })} ${userIdOrEmail} ${role}`, "agent-admin");
  const shared = (await subagentShareRepository.listBySubagent(row.id)).some((s) => s.userId === target.id && s.role === role);
  const share = await subagentShareRepository.upsert(row.id, target.id, role, requesterId);
  if (!shared) await audit(req, row, "share", { userId: target.id, role });
  res.status(201).json({
    success: true,
    data: {
      userId: share.userId,
      role: share.role,
      name: share.user.name ?? "",
      email: share.user.email ?? "",
      sharedBy: share.sharedBy ?? null,
      createdAt: share.createdAt,
    },
  });
}));

router.delete("/:name/shares/:userId", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req);
  if (!requesterId) {
    throw unauthorized("x-user-id header is required");
  }
  const name = typeof req.params.name === "string" ? req.params.name : "";
  const rawUserId = typeof req.params.userId === "string" ? req.params.userId : "";
  if (!name || !rawUserId) {
    throw badRequest("name and userId are required");
  }
  // Shares are stored under the canonical Claw id (POST resolves via findById);
  // the URL param may be a raw Spaces alias, so canonicalize before deleting.
  const userId = await resolveCanonicalUserIdOrSelf(rawUserId);
  const row = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!row) {
    log.warn(`[subagents/unshare] subagent org-scoped miss name=${name} orgId=${getOrgId(req) ?? "none"} userId=${requesterId} targetUserId=${userId}`);
    throw notFound("subagent not found");
  }
  const removed = await subagentShareRepository.delete(row.id, userId).then(() => true, () => false);
  if (removed) await audit(req, row, "unshare", { userId });
  ok(res);
}));

// ── Per-subagent MCP credentials ─────────────────────────────────────────
// Companion to the agent-level routes in agents.ts. A subagent can pin its own
// MCP credential per (server type, instance slug); when `nonOverridable` is set
// (default) the credentials-loader forces that identity above the
// agent/user/global cascade. Built-in subagents (code-defined, no DB row)
// cannot hold pinned creds. All three routes require edit rights on the
// subagent because credential configuration is sensitive.

async function resolveEditableSubagent(req: Request): Promise<NonNullable<DbRow>> {
  const name = typeof req.params.name === "string" ? req.params.name : "";
  if (!name) throw badRequest("name is required");
  if (SUBAGENT_DEFINITIONS.some((d) => d.name === name)) {
    throw badRequest("Built-in subagents cannot hold pinned MCP credentials");
  }
  const requesterId = getRequesterId(req);
  if (!requesterId) throw unauthorized("authentication required");
  const row = await subagentDefinitionRepository.findByName(name, getOrgId(req));
  if (!row) throw notFound("subagent not found");
  return row;
}

// GET /:name/mcp/connections — list pinned instances (metadata only, no secrets).
router.get("/:name/mcp/connections", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const subagent = await resolveEditableSubagent(req);
  const connections = await prisma.subagentMcpConnection.findMany({
    where: { subagentDefinitionId: subagent.id, mcpServer: { type: { notIn: [...SPACES_SERVERS] } } },
    include: { mcpServer: { select: { id: true, type: true, name: true } } },
    orderBy: [{ mcpServerId: "asc" }, { createdAt: "asc" }],
  });
  ok(res, connections.map((c) => ({
    id: c.id,
    mcpServerId: c.mcpServerId,
    mcpServerType: c.mcpServer.type,
    mcpServerName: c.mcpServer.name,
    slug: c.slug,
    displayName: c.displayName ?? c.mcpServer.name,
    nonOverridable: c.nonOverridable,
    createdByUserId: c.createdByUserId,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  })));
}));

// What the browser encrypts a pinned instance's credentials to (?mcpServerType=&slug=).
router.get("/:name/mcp/connections/intake", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const definition = await resolveEditableSubagent(req);
  const { mcpServerType, slug = "default" } = req.query;
  if (typeof mcpServerType !== "string" || typeof slug !== "string" || !isValidInstanceSlug(slug)) throw badRequest("mcpServerType and a valid slug are required");
  const server = await prisma.mcpServer.findUnique({ where: { type: mcpServerType } });
  if (!server) throw notFound(`Unknown mcpServerType: ${mcpServerType}`);
  ok(res, await connectorIntake({ kind: "subagent", subagentDefinitionId: definition.id, mcpServerId: server.id, slug }, server.type));
}));

// POST /:name/mcp/connections — create or update a pinned instance in place.
// Identified by (subagent, serverType, slug). slug defaults to 'default'.
router.post("/:name/mcp/connections", guard({ who: ["user"], params: { name: subagent.edit } }), asyncHandler(async (req: Request, res: Response) => {
  const subagent = await resolveEditableSubagent(req);
  const requesterId = getRequesterId(req)!;
  const { mcpServerType, slug: rawSlug, displayName, nonOverridable } = req.body as {
    mcpServerType?: string;
    slug?: string;
    displayName?: string;
    nonOverridable?: boolean;
  };
  if (!mcpServerType || typeof mcpServerType !== "string") {
    throw badRequest("mcpServerType is required");
  }
  const box = connectorBox(req.body);
  const instanceSlug = rawSlug ?? "default";
  if (!isValidInstanceSlug(instanceSlug)) {
    throw badRequest("slug must be lowercase alphanumeric + hyphen, 1-32 chars");
  }
  if (nonOverridable !== undefined && typeof nonOverridable !== "boolean") {
    throw badRequest("nonOverridable must be a boolean");
  }
  const server = await prisma.mcpServer.findUnique({ where: { type: mcpServerType } });
  if (!server) throw notFound(`Unknown mcpServerType: ${mcpServerType}`);

  const sealed = await sealTypedConnector({
    actorUserId: requesterId,
    ref: { kind: "subagent", subagentDefinitionId: subagent.id, mcpServerId: server.id, slug: instanceSlug },
    server,
    box,
  });
  const cleanDisplayName = typeof displayName === "string" && displayName.trim().length > 0
    ? displayName.trim()
    : null;

  const row = await prisma.subagentMcpConnection.upsert({
    where: {
      subagentDefinitionId_mcpServerId_slug: {
        subagentDefinitionId: subagent.id,
        mcpServerId: server.id,
        slug: instanceSlug,
      },
    },
    create: {
      subagentDefinitionId: subagent.id,
      mcpServerId: server.id,
      slug: instanceSlug,
      displayName: cleanDisplayName,
      nonOverridable: nonOverridable ?? true,
      ...sealed,
      createdByUserId: requesterId,
    },
    update: {
      ...sealed,
      // Only overwrite optional fields when the caller explicitly sent them,
      // so a creds-only update doesn't clobber a previously-set label/flag.
      ...(cleanDisplayName !== null ? { displayName: cleanDisplayName } : {}),
      ...(nonOverridable !== undefined ? { nonOverridable } : {}),
    },
  });

  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "SUBAGENT_MCP_UPDATED",
    targetId: subagent.id,
    description: `Set MCP "${mcpServerType}" / instance "${instanceSlug}" (nonOverridable=${row.nonOverridable}) on subagent "${subagent.name}"`,
  });

  res.status(201).json({
    success: true,
    data: {
      id: row.id,
      mcpServerId: row.mcpServerId,
      mcpServerType: server.type,
      mcpServerName: server.name,
      slug: row.slug,
      displayName: row.displayName ?? server.name,
      nonOverridable: row.nonOverridable,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
  });
}));

// DELETE /:name/mcp/connections/:mcpServerType/:instanceSlug
router.delete(
  "/:name/mcp/connections/:mcpServerType/:instanceSlug",
  guard({ who: ["user"], params: { name: subagent.edit } }),
  asyncHandler(async (req: Request, res: Response) => {
    const subagent = await resolveEditableSubagent(req);
    const requesterId = getRequesterId(req)!;
    const { mcpServerType, instanceSlug } = req.params as { mcpServerType: string; instanceSlug: string };
    if (!isValidInstanceSlug(instanceSlug)) throw badRequest("Invalid instance slug");
    const server = await prisma.mcpServer.findUnique({ where: { type: mcpServerType } });
    if (!server) throw notFound(`Unknown mcpServerType: ${mcpServerType}`);

    // deleteMany is idempotent: it removes the row if present and reports the
    // count, without throwing when the pin does not exist. This avoids the old
    // `.catch(() => undefined)` which swallowed EVERY error (e.g. a DB outage)
    // and then emitted a "deleted" audit log that never happened.
    const { count } = await prisma.subagentMcpConnection.deleteMany({
      where: {
        subagentDefinitionId: subagent.id,
        mcpServerId: server.id,
        slug: instanceSlug,
      },
    });

    // Only record the audit event when a row was actually removed, so the
    // audit trail cannot claim a deletion that did not occur.
    if (count > 0) {
      await writeAuditLog({
        actorUserId: requesterId,
        eventType: "SUBAGENT_MCP_DELETED",
        targetId: subagent.id,
        description: `Removed MCP "${mcpServerType}" / instance "${instanceSlug}" from subagent "${subagent.name}"`,
      });
    }

    ok(res, { deleted: count > 0 });
  }),
);

export default router;
