import { Router, type Request, type Response } from "express";
import { Prisma, type LoopCommandDefinition } from "@prisma/client";
import { LOOP_COMMANDS, LOOP_SKILL_BUNDLES, LOOP_TEMPLATES } from "xyne-claw-shared";
import { asyncHandler, badRequest, HttpError, notFound, ok, refusalStatus, unauthorized } from "../lib/http.js";
import { prisma } from "../db.js";
import { getOrgId, getRequesterId } from "../middleware/agent-acl.js";
import { createLogger } from "../logger.js";
import { LoopCommandValidationError, checkSequenceSteps, validateLoopCommand, type LoopText, type ValidatedLoopCommand } from "../lib/loop-command-defs.js";
import { activateText, ensureText, storeText, TEXT_AGENT } from "../lib/data-plane.js";
import { hasAnyMarker, parseTextMarker, textMarker } from "xyne-claw-shared/text-refs";
import { TextInput, textSource } from "./texts.js";
import { EXPERIMENT_PROVIDERS } from "../lib/experiment.js";
import { loadLoopCommandStats } from "../lib/loop-command-stats.js";
import { guard } from "../acl/guard.js";
import { isSelf, principalOf } from "../acl/principal.js";
import { handleTarget, requireAdminPasskey } from "../lib/admin-passkey.js";
import { member } from "../acl/policies/org.js";
import { edit, read } from "../acl/policies/loop-command.js";

const log = createLogger("loop-commands");
const router = Router();

function view(row: LoopCommandDefinition, userId: string) {
  return { ...row, command: `/${row.name}`, mine: row.createdByUserId === userId };
}

async function validated(body: unknown, requireName: boolean, orgId: string): Promise<ValidatedLoopCommand> {
  try {
    const v = validateLoopCommand((body ?? {}) as Record<string, unknown>, { requireName });
    if (v.steps) await checkSequenceSteps(orgId, v.steps);
    return v;
  } catch (err) {
    if (err instanceof LoopCommandValidationError) throw new HttpError(400, err.message, undefined, { field: err.field });
    throw err;
  }
}

/** The instruction and judge question as a row holds them (markers) and as its snapshot does (pinned version markers). */
type LoopTexts = { instruction: string; judgeQuestion: string | null };
type StoredTexts = { columns: LoopTexts; pinned: LoopTexts };
const TEXT_FIELDS = [["loop-instruction", "instruction"], ["loop-judge", "judgeQuestion"]] as const;
const snapshotOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function columns(v: ValidatedLoopCommand, texts: LoopTexts) {
  const { name: _name, steps, ...rest } = v;
  return { ...rest, ...texts, steps: steps ? (steps as unknown as Prisma.InputJsonValue) : Prisma.JsonNull };
}

function snapshot(v: ValidatedLoopCommand, texts: LoopTexts): Prisma.InputJsonValue {
  const { name: _name, ...rest } = v;
  return { ...rest, ...texts } as unknown as Prisma.InputJsonValue;
}

/**
 * The texts put at the data plane. A field the row already holds (its marker) is not put again;
 * its pin is the current snapshot's. A sealed field was validated in the browser.
 */
async function storeLoopTexts(req: Request, orgId: string, commandId: string, v: ValidatedLoopCommand, row: LoopCommandDefinition | null): Promise<StoredTexts> {
  const current = row ? snapshotOf((await prisma.loopCommandVersion.findUnique({ where: { commandId_version: { commandId, version: row.version } } }))?.snapshot) : {};
  const actor = { orgId, userId: getRequesterId(req) ?? TEXT_AGENT };
  const out: StoredTexts = { columns: { instruction: "", judgeQuestion: null }, pinned: { instruction: "", judgeQuestion: null } };
  for (const [kind, key] of TEXT_FIELDS) {
    const value: LoopText | null = v[key];
    if (value === null || value === "") continue;
    if (row && value === row[key]) {
      out.columns[key] = value;
      out.pinned[key] = typeof current[key] === "string" ? (current[key] as string) : value;
      continue;
    }
    const input = TextInput.safeParse(value);
    if (!input.success || (typeof input.data === "string" && hasAnyMarker(input.data))) throw badRequest(`${key}: send the text, a sealed text or the marker the row holds`);
    const { source, base } = textSource(req, input.data);
    const stored = await storeText(actor, kind, { orgId, commandId }, source, { base });
    out.columns[key] = stored.marker;
    out.pinned[key] = stored.versionMarker;
  }
  return out;
}

/** The command the guard let the caller edit (acl/policies/loop-command.ts). */
async function editable(req: Request): Promise<{ row: LoopCommandDefinition; userId: string }> {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!userId || !orgId) throw unauthorized("x-user-id header is required");
  const row = await prisma.loopCommandDefinition.findFirst({ where: { id: String(req.params.id), orgId } });
  if (!row) throw notFound("loop command not found");
  return { row, userId };
}

router.get("/templates", guard({ who: ["user"], check: member }), asyncHandler(async (_req: Request, res: Response) => {
  ok(res, {
    templates: LOOP_TEMPLATES,
    skillBundles: LOOP_SKILL_BUNDLES,
    providers: [...EXPERIMENT_PROVIDERS],
    builtinLoops: LOOP_COMMANDS.map((d) => ({ command: d.command, summary: d.start.mode.replace(/^Mode:\s*/, ""), positional: d.positional ?? null })),
  });
}));

router.get("/", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  if (!userId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const rows = await prisma.loopCommandDefinition.findMany({
    where: { orgId, OR: [{ published: true }, { createdByUserId: userId }] },
    orderBy: [{ published: "desc" }, { name: "asc" }],
    take: 200,
  });
  ok(res, rows.map((r) => view(r, userId)));
}));

router.get("/stats", guard({ who: ["user"], query: { commandId: read } }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  if (!userId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const p = principalOf(req)!;
  const ids = p.kind === "user" ? p.ids : [userId];
  const days = Math.min(90, Math.max(1, Number(req.query["days"]) || 30));
  const commandId = typeof req.query["commandId"] === "string" ? req.query["commandId"] : undefined;
  ok(res, { days, commands: await loadLoopCommandStats(orgId, ids, { days, ...(commandId ? { commandId } : {}) }) });
}));

router.get("/:id", guard({ who: ["user"], params: { id: read } }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  if (!userId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  const row = orgId ? await prisma.loopCommandDefinition.findFirst({ where: { id: String(req.params.id), orgId } }) : null;
  if (!row) throw notFound("loop command not found");
  ok(res, view(row, userId));
}));

router.post("/", guard({ who: ["user"], check: member }), asyncHandler(async (req: Request, res: Response) => {
  const userId = getRequesterId(req);
  if (!userId) throw unauthorized("x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const v = await validated(req.body, true, orgId);
  const taken = await prisma.loopCommandDefinition.findUnique({ where: { orgId_name: { orgId, name: v.name } }, select: { id: true } });
  if (taken) throw new HttpError(409, `/${v.name} already exists in this org`, undefined, { field: "name" });
  // A sealed create names its row (texts/intake with create): the command is made with that id.
  const rowId = (req.body as { id?: unknown } | undefined)?.id;
  const sealed = [v.instruction, v.judgeQuestion].some((f) => !!f && typeof f === "object");
  if (sealed && (typeof rowId !== "string" || !/^c[0-9a-f]{24}$/.test(rowId))) throw badRequest("id (the intake's rowId) is required with a sealed text");
  const blank = { instruction: "", judgeQuestion: null };
  const created = await prisma.loopCommandDefinition.create({
    data: { ...(sealed ? { id: rowId as string } : {}), ...columns(v, blank), name: v.name, orgId, createdByUserId: userId, published: false, version: 1 },
  });
  let row: LoopCommandDefinition;
  try {
    const texts = await storeLoopTexts(req, orgId, created.id, v, null);
    row = await prisma.$transaction(async (tx) => {
      await tx.loopCommandVersion.create({ data: { orgId, commandId: created.id, version: 1, snapshot: snapshot(v, texts.pinned), createdByUserId: userId } });
      return tx.loopCommandDefinition.update({ where: { id: created.id }, data: texts.columns });
    });
  } catch (err) {
    await prisma.loopCommandDefinition.delete({ where: { id: created.id } }).catch(() => {});
    throw err;
  }
  log.info(`[loop-commands] created /${row.name} template=${row.template} by=${userId}`);
  res.status(201).json({ success: true, data: view(row, userId) });
}));

async function saveVersion(row: LoopCommandDefinition, v: ValidatedLoopCommand, userId: string, texts: StoredTexts) {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.loopCommandDefinition.update({ where: { id: row.id }, data: { ...columns(v, texts.columns), version: { increment: 1 } } });
    await tx.loopCommandVersion.create({ data: { orgId: row.orgId, commandId: row.id, version: updated.version, snapshot: snapshot(v, texts.pinned), createdByUserId: userId } });
    return updated;
  });
}

/** The row once a legacy command's texts (and its snapshots') are at the data plane. */
async function imported(row: LoopCommandDefinition): Promise<LoopCommandDefinition> {
  await ensureText("loop-instruction", { orgId: row.orgId, commandId: row.id });
  return prisma.loopCommandDefinition.findUniqueOrThrow({ where: { id: row.id } });
}

router.put("/:id", guard({ who: ["user"], params: { id: edit } }), asyncHandler(async (req: Request, res: Response) => {
  const { row: found, userId } = await editable(req);
  const row = await imported(found);
  const v = await validated({ ...(req.body as Record<string, unknown>), name: row.name }, false, row.orgId);
  const texts = await storeLoopTexts(req, row.orgId, row.id, v, row);
  ok(res, view(await saveVersion(row, v, userId, texts), userId));
}));

router.get("/:id/versions", guard({ who: ["user"], params: { id: edit } }), asyncHandler(async (req: Request, res: Response) => {
  const { row } = await editable(req);
  const versions = await prisma.loopCommandVersion.findMany({ where: { commandId: row.id }, orderBy: { version: "desc" }, take: 50 });
  ok(res, versions.map((x) => ({ version: x.version, createdAt: x.createdAt, createdByUserId: x.createdByUserId, snapshot: x.snapshot, current: x.version === row.version })));
}));

// POST /:id/rollback { version, deviceSignatures: { "t_…@n": signature } } — each text's pinned
// version in that snapshot becomes its active one, on the person's device signature
// (text-activate); a 409 lists the versions to sign.
router.post("/:id/rollback", guard({ who: ["user"], params: { id: edit } }), asyncHandler(async (req: Request, res: Response) => {
  const { row: found, userId } = await editable(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const version = Number(body["version"]);
  if (!Number.isInteger(version) || version < 1) throw badRequest("version must be a positive integer");
  if (version === found.version) throw badRequest(`version ${version} is already current`);
  const row = await imported(found);
  const target = await prisma.loopCommandVersion.findUnique({ where: { commandId_version: { commandId: row.id, version } } });
  if (!target) throw notFound(`version ${version} not found`);
  const snap = snapshotOf(target.snapshot);
  const pins = TEXT_FIELDS.flatMap(([, key]) => {
    const value = snap[key];
    if (value === undefined || value === null || value === "") return [];
    const ref = parseTextMarker(value);
    if (!ref || ref.version === undefined) throw new HttpError(409, `version ${version} holds no stored ${key}; save it again instead`, "not-a-stored-text");
    return [{ key, id: ref.id, version: ref.version, sig: `${ref.id}@${ref.version}` }];
  });
  const signatures = (body["deviceSignatures"] ?? {}) as Record<string, unknown>;
  const unsigned = pins.filter((p) => typeof signatures[p.sig] !== "string");
  if (unsigned.length) throw new HttpError(409, "Sign each text's version to roll back to", "device-signature-required", { texts: unsigned.map((p) => p.sig) });
  const actor = { orgId: row.orgId, userId };
  const texts: StoredTexts = { columns: { instruction: "", judgeQuestion: null }, pinned: { instruction: "", judgeQuestion: null } };
  for (const p of pins) {
    texts.columns[p.key] = textMarker(p.id);
    texts.pinned[p.key] = textMarker(p.id, p.version);
  }
  const v = await validated({ ...snap, ...texts.columns, name: row.name }, false, row.orgId);
  // The plane has no batch activate: a failure after some activations is a partial rollback that a
  // retry with fresh signatures (each is single-use) finishes, as activating the active version again is a no-op.
  const activated: string[] = [];
  let updated: LoopCommandDefinition;
  try {
    for (const p of pins) {
      await activateText(actor, { id: p.id, version: p.version, deviceSignature: signatures[p.sig] as string });
      activated.push(p.sig);
    }
    updated = await saveVersion(row, v, userId, texts);
  } catch (err) {
    if (!activated.length) throw err;
    log.warn(`[loop-commands] /${row.name} rollback to v${version} stopped after activating ${activated.join(", ")}: ${err instanceof Error ? err.message : String(err)}`);
    throw new HttpError(refusalStatus(err) ?? 503, `Rollback is partly applied (${activated.join(", ")} active); sign again and retry to finish`, "rollback-partial", { activated, retryable: true });
  }
  log.info(`[loop-commands] /${row.name} rolled back to v${version} as v${updated.version} by=${userId}`);
  ok(res, view(updated, userId));
}));

router.post("/:id/publish", guard({ who: ["user"], params: { id: edit } }), asyncHandler(async (req: Request, res: Response) => {
  const { row, userId } = await editable(req);
  const published = (req.body as Record<string, unknown>)?.["published"] !== false;
  if (!isSelf(principalOf(req), row.createdByUserId)) await requireAdminPasskey(req, published ? "loop-command-publish" : "loop-command-unpublish", handleTarget({ id: row.id, slug: row.name }), "agent-admin");
  const updated = await prisma.loopCommandDefinition.update({ where: { id: row.id }, data: { published } });
  log.info(`[loop-commands] /${row.name} published=${published} by=${userId}`);
  ok(res, view(updated, userId));
}));

router.delete("/:id", guard({ who: ["user"], params: { id: edit } }), asyncHandler(async (req: Request, res: Response) => {
  const { row } = await editable(req);
  if (!isSelf(principalOf(req), row.createdByUserId)) await requireAdminPasskey(req, "loop-command-delete", handleTarget({ id: row.id, slug: row.name }), "agent-admin");
  await prisma.loopCommandDefinition.delete({ where: { id: row.id } });
  ok(res);
}));

export default router;
