/**
 * Stored texts for browsers (lib/data-plane.ts, texts; the data plane's plane/texts.rs). claw-auth
 * never opens a text: it names the slot a browser seals a text to (intake) after its own route
 * check, and relays opens and version lists with the person's device signature, unread. Writes
 * go through each entity's own route, whose text field is a TextInput.
 */

import { Router, type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db.js";
import { asyncHandler, badRequest, forbidden, HttpError, notFound, unauthorized } from "../lib/http.js";
import { callerService } from "../lib/service-assertion.js";
import { DeviceSignature, TransitKey } from "../lib/transit.js";
import {
  DataPlaneError,
  TEXT_KINDS,
  TextBox,
  credentialIntakeKey,
  openTextsForBrowser,
  textTarget,
  textVersions,
  type TextActor,
  type TextKind,
  type TextSource,
  type TextTarget,
} from "../lib/data-plane.js";
import { getAgentEditAccess, getOrgId, getRequesterId, isAgentAdmin, isOrgAdmin } from "../middleware/agent-acl.js";
import { getRequesterAliases } from "../middleware/pin-user-id-param.js";
import { agentRepository, agentRequestRepository, skillRepository, subagentDefinitionRepository } from "../repositories/index.js";
import { normalizeSkillRelativePath } from "../repositories/skillRepository.js";
import { MEMORY_FILE_NAME_RE } from "../services/agentMemoryFiles.js";
import { guard } from "../acl/guard.js";
import { principalOf, type Principal } from "../acl/principal.js";
import { configTexts, isConfigTextKey } from "xyne-claw-shared/agent-config-texts";
import { isTextId, isTextKey, parseTextMarker } from "xyne-claw-shared/text-refs";
import { errMsg } from "../lib/errors.js";
import { createLogger } from "../logger.js";

const log = createLogger("texts");
const router = Router();

/** A browser's text: the box it sealed to the intake key, its device signature, and the version it edited. */
export const SealedTextInput = z.object({ box: TextBox, deviceSignature: DeviceSignature, base: z.number().int().min(1).optional() }).strict();
/** A route's text field: a browser's sealed box, or a string (see textSource). */
export const TextInput = z.union([z.string(), SealedTextInput]);
export type TextInput = z.infer<typeof TextInput>;

/**
 * What texts/put gets for a route's TextInput. A box goes as it came. A string is plaintext
 * claw-auth holds: from a service (S2S create), or from the mobile app (no device keys yet) for
 * the one text it edits (`mobile`: a person's own instructions; the data plane takes that reason
 * for no other kind). A browser seals its own (400 seal-in-browser).
 */
export function textSource(req: Request, input: TextInput, mobile = false): { source: TextSource; base?: number } {
  if (typeof input !== "string") return { source: { box: input.box, deviceSignature: input.deviceSignature }, ...(input.base ? { base: input.base } : {}) };
  if (callerService(req)) return { source: { plain: input, reason: "agent-create-api" } };
  if (!getRequesterId(req)) throw unauthorized();
  // The mobile app's word (Spaces relays its x-platform): it has no device keys to seal with.
  if (mobile && req.headers["x-platform"] === "mobile") return { source: { plain: input, reason: "mobile" } };
  throw new HttpError(400, "Seal this text in the browser", "seal-in-browser");
}

const Id = z.string().min(1).max(128);
const IntakeBody = z
  .object({
    kind: z.enum(TEXT_KINDS).exclude(["draft", "rating-comment"]),
    for: z
      .object({
        agentSlug: Id.optional(),
        /** prompt-note: the prompt version the note is for. */
        version: z.number().int().min(1).optional(),
        subagentName: Id.optional(),
        skillSlug: Id.optional(),
        skillFile: z.object({ skillSlug: Id, relativePath: z.string().min(1).max(1024) }).strict().optional(),
        agentSlugForInstructions: Id.optional(),
        projectId: Id.optional(),
        memoryFile: z.object({ agentSlug: Id, name: z.string().regex(MEMORY_FILE_NAME_RE), shared: z.boolean() }).strict().optional(),
        loopCommandId: Id.optional(),
        /** request-note: the pending request the note decides. */
        requestId: Id.optional(),
        /** schedule-*: the job (with `create`, the row id its first text was given: all three texts of a new job share it). */
        scheduledJobId: Id.optional(),
        /** agent-setting: the text's key in the config of `agentSlug`. */
        settingKey: z.string().refine(isConfigTextKey).optional(),
        designSystemId: Id.optional(),
        /** connector-note: the custom connector under review. */
        connectorId: Id.optional(),
        /** delegation-reason: the agent `agentSlug` asks to call. */
        calleeSlug: Id.optional(),
      })
      .strict()
      .default({}),
    create: z.literal(true).optional(),
  })
  .strict();
type IntakeBody = z.infer<typeof IntakeBody>;

/** An id for a row a create call makes (Prisma's cuid shape is not required: any unique string). */
export const newRowId = () => `c${randomBytes(12).toString("hex")}`;
export const ROW_ID = /^c[0-9a-f]{24}$/;

type Resolved = { target: TextTarget; current?: unknown; rowId?: string };

function need<T>(v: T | undefined, field: string, kind: TextKind): T {
  if (v === undefined) throw badRequest(`for.${field} is required for ${kind}`);
  return v;
}

/** The target `body` names, after claw-auth's own check that the requester may write it, and the column's current value. */
async function resolveIntake(body: IntakeBody, orgId: string, userId: string, aliases: string[], principal: Principal | undefined): Promise<Resolved> {
  const { kind, for: f, create } = body;
  const fresh = (build: (rowId: string) => TextTarget): Resolved => {
    const rowId = newRowId();
    return { target: build(rowId), rowId };
  };
  switch (kind) {
    case "agent-prompt":
    case "agent-setting":
    case "prompt-note": {
      if (create && kind === "agent-prompt") return fresh((agentId) => textTarget(kind, { orgId, agentId }));
      const access = await getAgentEditAccess(userId, need(f.agentSlug, "agentSlug", kind), orgId);
      if (!access) throw notFound("Agent not found");
      if (!access.canEdit && !(await isAgentAdmin(userId, orgId))) throw forbidden("Only the agent's owner, its editors or an agent admin can edit it");
      const agentId = access.agent.id;
      if (kind === "agent-prompt") return { target: textTarget(kind, { orgId, agentId }), current: access.agent.systemPrompt };
      if (kind === "agent-setting") {
        const key = need(f.settingKey, "settingKey", kind);
        const text = configTexts(access.agent.config).find((t) => t.key === key);
        return { target: textTarget(kind, { orgId, agentId, key }), current: text?.holder[text.field] };
      }
      return { target: textTarget(kind, { orgId, agentId, version: need(f.version, "version", kind) }) };
    }
    case "subagent-prompt":
    case "subagent-samples":
    case "subagent-eval": {
      if (create) return fresh((subagentId) => textTarget(kind, { orgId, subagentId }));
      const row = await subagentDefinitionRepository.findByName(need(f.subagentName, "subagentName", kind), orgId);
      if (!row) throw notFound("Subagent not found");
      // Imported here: routes that take a TextInput load this module, and the policy loads the runtime's catalog.
      const { edit } = await import("../acl/policies/subagent.js");
      if (!principal || !(await edit(principal, row.name))) throw forbidden("Only the subagent's creator, its editors or an agent admin can edit it");
      const current = kind === "subagent-prompt" ? row.systemPrompt : kind === "subagent-samples" ? row.samples : row.evalReport;
      return { target: textTarget(kind, { orgId, subagentId: row.id }), current };
    }
    case "skill-body":
    case "skill-file": {
      if (create && kind === "skill-body") return fresh((skillId) => textTarget(kind, { orgId, skillId }));
      const slug = kind === "skill-body" ? need(f.skillSlug, "skillSlug", kind) : need(f.skillFile, "skillFile", kind).skillSlug;
      const skill = await skillRepository.findBySlug(slug, orgId);
      if (!skill) throw notFound("Skill not found");
      if (!aliases.includes(skill.ownerUserId ?? "") && !(await isAgentAdmin(userId, orgId))) throw forbidden("Only the owner or admins can edit this skill");
      if (kind === "skill-body") return { target: textTarget(kind, { orgId, skillId: skill.id }), current: skill.content };
      let relativePath: string;
      try {
        relativePath = normalizeSkillRelativePath(need(f.skillFile, "skillFile", kind).relativePath);
      } catch (err) {
        throw badRequest(errMsg(err));
      }
      const file = await prisma.skillFile.findUnique({ where: { skillId_relativePath: { skillId: skill.id, relativePath } }, select: { content: true } });
      return { target: textTarget(kind, { orgId, skillId: skill.id, relativePath }), current: file?.content };
    }
    case "user-instructions": {
      const agentSlug = need(f.agentSlugForInstructions, "agentSlugForInstructions", kind);
      const [agent, row] = await Promise.all([
        prisma.agent.findUnique({ where: { orgId_slug: { orgId, slug: agentSlug } }, select: { id: true } }),
        prisma.userAgentInstruction.findUnique({ where: { userId_orgId_agentSlug: { userId, orgId, agentSlug } }, select: { instructions: true } }),
      ]);
      return { target: textTarget(kind, { orgId, userId, agentSlug, agentId: agent?.id ?? null }), current: row?.instructions };
    }
    case "project-instructions": {
      if (create) return fresh((projectId) => textTarget(kind, { orgId, projectId, ownerUserId: userId }));
      const project = await prisma.chatProject.findFirst({ where: { id: need(f.projectId, "projectId", kind), orgId }, select: { id: true, ownerUserId: true, instructions: true } });
      if (!project || !aliases.includes(project.ownerUserId)) throw notFound("Project not found");
      return { target: textTarget(kind, { orgId, projectId: project.id, ownerUserId: userId }), current: project.instructions };
    }
    case "memory-file": {
      const { agentSlug, name, shared } = need(f.memoryFile, "memoryFile", kind);
      if (!shared) {
        const row = await prisma.agentMemoryFile.findFirst({ where: { orgId, agentSlug, userId, name }, select: { content: true } });
        return { target: textTarget(kind, { orgId, agentSlug, userId, name }), current: row?.content };
      }
      const access = await getAgentEditAccess(userId, agentSlug, orgId);
      if (!access) throw notFound("Agent not found");
      if (!access.canEdit && !(await isAgentAdmin(userId, orgId))) throw forbidden("Only the agent's owner, its editors or an agent admin can edit its shared files");
      const row = await prisma.agentMemoryFile.findFirst({ where: { orgId, agentSlug, userId: null, name }, select: { content: true } });
      return { target: textTarget(kind, { orgId, agentSlug, userId: null, name, agentId: access.agent.id }), current: row?.content };
    }
    case "request-note": {
      const request = await agentRequestRepository.findById(need(f.requestId, "requestId", kind));
      if (!request || request.orgId !== orgId || request.status !== "pending") throw notFound("Request not found");
      // An admin decides any request; a clone request's source agent's owner decides that one.
      const source = request.requestType === "clone" && request.agentId ? await agentRepository.findById(request.agentId) : null;
      if (!aliases.includes(source?.ownerUserId ?? "") && !(await isAgentAdmin(userId, orgId))) throw forbidden("Only an agent admin, or the owner of a clone request's source agent, can decide it");
      return { target: textTarget(kind, { orgId, requestId: request.id }), current: request.reviewNote };
    }
    case "design-system":
    case "design-tokens": {
      if (create) return fresh((designSystemId) => textTarget(kind, { orgId, designSystemId }));
      const row = await prisma.designSystem.findFirst({ where: { id: need(f.designSystemId, "designSystemId", kind), orgId }, select: { id: true, createdBy: true, designMd: true, tokensCss: true } });
      if (!row) throw notFound("Design system not found");
      if (!aliases.includes(row.createdBy) && !(await isAgentAdmin(userId, orgId))) throw forbidden("Only the creator or an agent admin can edit this design system");
      return { target: textTarget(kind, { orgId, designSystemId: row.id }), current: kind === "design-system" ? row.designMd : row.tokensCss };
    }
    case "connector-note": {
      if (!(await isOrgAdmin(userId, orgId))) throw forbidden("Organization admin required");
      const row = await prisma.customConnector.findFirst({ where: { mcpServerId: need(f.connectorId, "connectorId", kind), orgId }, select: { mcpServerId: true, reviewNote: true } });
      if (!row) throw notFound("Server not found");
      return { target: textTarget(kind, { orgId, serverId: row.mcpServerId }), current: row.reviewNote };
    }
    case "delegation-reason": {
      const access = await getAgentEditAccess(userId, need(f.agentSlug, "agentSlug", kind), orgId);
      const callee = access && await agentRepository.findBySlug(need(f.calleeSlug, "calleeSlug", kind), orgId);
      if (!callee) throw notFound("Agent not found");
      if (!access.canEdit && !(await isAgentAdmin(userId, orgId))) throw forbidden("Only the agent's owner, its editors or an agent admin can ask for it");
      // No `current`: an editor may write a new reason without reading the one in use.
      return { target: textTarget(kind, { orgId, callerAgentId: access.agent.id, calleeAgentId: callee.id }) };
    }
    case "schedule-task":
    case "schedule-context":
    case "schedule-label": {
      const given = f.scheduledJobId;
      if (create) return given && ROW_ID.test(given) ? { target: textTarget(kind, { orgId, jobId: given, userId }), rowId: given } : fresh((jobId) => textTarget(kind, { orgId, jobId, userId }));
      const row = await prisma.scheduledJob.findFirst({ where: { id: need(given, "scheduledJobId", kind), orgId }, select: { id: true, userId: true, task: true, context: true, label: true } });
      if (!row || !aliases.includes(row.userId)) throw notFound("Scheduled job not found");
      return { target: textTarget(kind, { orgId, jobId: row.id, userId: row.userId }), current: row[kind.slice("schedule-".length) as "task" | "context" | "label"] };
    }
    case "loop-instruction":
    case "loop-judge": {
      if (create) return fresh((commandId) => textTarget(kind, { orgId, commandId }));
      const row = await prisma.loopCommandDefinition.findFirst({ where: { id: need(f.loopCommandId, "loopCommandId", kind), orgId }, select: { id: true, createdByUserId: true, instruction: true, judgeQuestion: true } });
      if (!row) throw notFound("loop command not found");
      if (!aliases.includes(row.createdByUserId) && !(await isAgentAdmin(userId, orgId))) throw forbidden("Only the creator or an agent admin can change this loop command");
      return { target: textTarget(kind, { orgId, commandId: row.id }), current: kind === "loop-instruction" ? row.instruction : row.judgeQuestion };
    }
  }
}

const INTAKE_KEY_TTL_MS = 10 * 60_000;
let intakeKey: { at: number; key: Promise<{ keyId: string; publicKey: string }> } | undefined;

/** Ask for the intake key again next time: the data plane said it changed. */
export function forgetIntakeKey(): void {
  intakeKey = undefined;
}

/** The data plane's intake key, kept a few minutes. */
export function cachedIntakeKey(): Promise<{ keyId: string; publicKey: string }> {
  if (!intakeKey || Date.now() - intakeKey.at > INTAKE_KEY_TTL_MS) {
    const key = credentialIntakeKey();
    key.catch(() => (intakeKey = undefined));
    intakeKey = { at: Date.now(), key };
  }
  return intakeKey.key;
}

/** The person acting: the verified cookie user (canonical claw id) in their org. A service with no user gets none. */
export function textActor(req: Request): TextActor {
  const userId = getRequesterId(req);
  const orgId = getOrgId(req);
  if (!userId || !orgId) throw unauthorized();
  return { orgId, userId };
}

/** A data plane refusal keeps its status and reason; anything else is a 502. */
function relayError(op: string, err: unknown): never {
  if (err instanceof HttpError) throw err;
  log.warn(`[texts/${op}] ${errMsg(err)}`);
  if (err instanceof DataPlaneError && err.status < 500) throw new HttpError(err.status, err.reason ?? "refused", err.reason);
  throw new HttpError(502, "The data plane did not answer", "data-plane");
}

// POST /texts/intake { kind, for, create? } — where a browser seals a text to: the intake key, the
// target (its AAD) and the active version it edits; for a new row, the id its create call must use.
router.post("/intake", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  const actor = textActor(req);
  const body = IntakeBody.safeParse(req.body ?? {});
  if (!body.success) throw badRequest("kind and for are required (one text kind and the row it fills)");
  const { target, current, rowId } = await resolveIntake(body.data, actor.orgId, actor.userId, getRequesterAliases(req), principalOf(req));
  try {
    const ref = parseTextMarker(current);
    const [key, versions] = await Promise.all([cachedIntakeKey(), ref ? textVersions(actor, ref.id) : Promise.resolve([])]);
    const base = versions.find((v) => v.active)?.version;
    const { org, ...owner } = target.owner;
    res.json({ success: true, data: { ...key, org, owner, kind: target.kind, slot: target.slot, ...(base ? { base } : {}), ...(rowId ? { rowId } : {}) } });
  } catch (err) {
    relayError("intake", err);
  }
}));

const TextKey = z.string().refine(isTextKey);
const OpenBody = z.object({ texts: z.array(TextKey).min(1).max(500), key: TransitKey, deviceSignature: DeviceSignature }).strict();

// POST /texts/open { texts, key, deviceSignature } — texts sealed to the browser's key, each one
// the person may read (the data plane decides; refused ids are listed).
router.post("/open", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  const actor = textActor(req);
  const body = OpenBody.safeParse(req.body ?? {});
  if (!body.success) throw badRequest("texts (1 to 500 text ids), key ({ id, publicKey }) and deviceSignature are required");
  try {
    res.json({ success: true, data: await openTextsForBrowser(actor, body.data.texts, body.data.key, body.data.deviceSignature) });
  } catch (err) {
    relayError("open", err);
  }
}));

// POST /texts/versions { id } — a text's versions, metadata only.
router.post("/versions", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  const actor = textActor(req);
  const body = z.object({ id: z.string().refine(isTextId) }).strict().safeParse(req.body ?? {});
  if (!body.success) throw badRequest("id (a text id) is required");
  try {
    res.json({ success: true, data: { versions: await textVersions(actor, body.data.id) } });
  } catch (err) {
    relayError("versions", err);
  }
}));

export const textsRouter = router;
