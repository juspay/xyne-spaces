import { Router, type Request, type Response } from "express";
import { errMsg } from "../lib/errors.js";
import { Prisma } from "@prisma/client";
import { skillRepository, agentRequestRepository, userRepository } from "../repositories/index.js";
import { getRequesterId, getOrgId, isAgentAdmin, isRequestAgentAdmin, getAgentEditAccess, requireRequester } from "../middleware/agent-acl.js";
import { guard } from "../acl/guard.js";
import { isPersonInOrg, isSelf, principalOf } from "../acl/principal.js";
import * as org from "../acl/policies/org.js";
import * as skillAcl from "../acl/policies/skill.js";
import { requireAgentRun } from "../middleware/require-auth.js";
import { personLimiter } from "../middleware/rate-limiters.js";
import { writeAuditLog } from "../lib/audit.js";
import { getWorkspaceIdForUser } from "../lib/spaces-db.js";
import { findUserByAnyId, spacesUserIdForClawUser } from "../lib/users-jit.js";
import { CONFIG } from "../config.js";
import { spacesAppFetch, spacesBot } from "../surfaces/spaces/client.js";
import {
  type SkillDiff,
  buildSkillUpdateApprovalFlow,
} from "xyne-claw-shared";
import {
  parseSkillSourceUrl,
  resolveSkillSource,
  listRepoTree,
  skillFileStats,
  discoverSkills,
  readSkill,
  readSkillFiles,
  isValidSkillSlug,
  skillSourceKey,
  renameSkillContent,
  searchSkillsSh,
  topSkillsSh,
} from "../lib/skill-import.js";
import { asyncHandler, ok, badRequest, notFound, conflict, HttpError, publicError } from "../lib/http.js";
import { TEXT_AGENT, activateText, ensureText, rejectText } from "../lib/data-plane.js";
import { DeviceSignature } from "../lib/transit.js";
import { TextInput, textSource } from "./texts.js";
import type { SkillFileInput } from "../repositories/skillRepository.js";
import { isTextMarker, parseTextMarker, textMarker } from "xyne-claw-shared/text-refs";

import { contentTarget, handleTarget, requireAdminPasskey } from "../lib/admin-passkey.js";
import { createLogger } from "../logger.js";
import { getAgentBotAuth, type BotRef } from "../lib/spaces-bot.js";
const log = createLogger("skills");

const router = Router();
/** Routes a running agent calls for its user; mounted under /internal/skills. */
const internalRouter = Router();

/**
 * A skill slug is caller-supplied, so org scope is tenant isolation, not authorization: a same-org
 * user must not read another user's PRIVATE (non-global) skill's content or files by guessing its
 * slug. Every route that names a skill checks acl/policies/skill.ts in its guard; a skill the
 * caller may not read answers 404, never 403, so the slug is not confirmed to someone probing.
 */

/**
 * R1: may the proposer's chosen agent post the approval DM under that agent's
 * Spaces bot identity? Allowed only when the requester is genuinely entitled to
 * act as it — its owner or a contributor (EDITOR/CONTRIBUTOR share) — or when it
 * is a shared global agent any org member may use. `access` is the ORG-SCOPED
 * result of getAgentEditAccess (null ⇒ cross-org, another user's private agent,
 * or unknown slug ⇒ never allowed). Type guard so the caller narrows to non-null.
 */
export function canProposerPostAsAgent<T extends { canEdit: boolean; agent: { scope: string } }>(
  access: T | null | undefined,
): access is T {
  return !!access && (access.canEdit || access.agent.scope === "global");
}

// List skills: global + user's own personal skills (admins see ALL)
// The ?userId scope names the requester themself: another person's private skills aren't anyone
// else's to list. The raw Spaces id or a workspace alias is one of the person's ids.
router.get("/", guard({ who: ["user"], query: { userId: (p, id) => isSelf(p, id) }, check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const p = principalOf(req);
  if (!isPersonInOrg(p)) throw notFound("Not found");
  const scopeUserId = (req.query["userId"] as string | undefined) ?? undefined;
  const admin = await isRequestAgentAdmin(req);
  // Gate the admin "see ALL (incl. others' private)" bypass behind ?scope=all,
  // mirroring GET /agents. Without this an admin's normal skill list leaks
  // every user's private skills (the same regression agents.ts already fixed).
  const wantAllSkills = req.query["scope"] === "all";
  // Skill.ownerUserId holds the canonical Claw id; the scope may be any of the person's ids.
  const skills = await skillRepository.listVisible({
    ...(scopeUserId ? { userId: [...p.ids] } : {}),
    orgId: p.orgId,
    isAdmin: admin && wantAllSkills,
  });
  ok(res, skills);
}));

// ── Import from public GitHub (skills.sh / `npx skills` layout) ───────────
// Registered before `/:slug` so `import` is never read as a slug.

router.get("/import/search", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const q = String(req.query["q"] ?? "").trim();
  ok(res, q.length < 2 ? [] : await searchSkillsSh(q));
}));

router.get("/import/top", guard({ who: ["user"], check: org.member }), asyncHandler(async (_req: Request, res: Response) => {
  ok(res, await topSkillsSh());
}));

async function importContext(req: Request) {
  const requesterId = requireRequester(req, "x-user-id header is required");
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("orgId is required");
  const user = await findUserByAnyId(requesterId);
  // "Already imported" only counts skills the caller can see: their own and global.
  const visible = await skillRepository.listVisible({ userId: user ? [requesterId, user.id] : requesterId, orgId });
  const importedKeys = visible.map((s) => s.source);
  return {
    requesterId,
    orgId,
    isImported: (key: string) => importedKeys.some((source) => source.startsWith(key)),
  };
}

// Both read GitHub, whose limit for this server is per address. A one-click import previews
// first, and the add-skill box previews a link again at each pause in typing.
const previewLimiter = personLimiter(30);
const importLimiter = personLimiter(10);

router.post("/import/preview", previewLimiter, guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const { url } = req.body as { url?: string };
  if (!url) throw badRequest("url is required");
  const ctx = await importContext(req);
  const ref = parseSkillSourceUrl(url);
  const { sha, subpath } = await resolveSkillSource(ref);
  const tree = await listRepoTree(ref.owner, ref.repo, sha);
  const found = await discoverSkills(tree, subpath);
  const taken = await skillRepository.findTakenSlugs(ctx.orgId, found.map((s) => s.name));
  // Sizes come from the tree: the preview fetches no sibling files.
  const skills = found.map((s) => {
    const { fileCount, sizeBytes, error } = skillFileStats(tree, s.path);
    return {
      path: s.path,
      name: s.name,
      description: s.description,
      fileCount,
      sizeBytes,
      ...(error ? { error } : {}),
      slugTaken: taken.has(s.name),
      slugValid: isValidSkillSlug(s.name),
      alreadyImported: ctx.isImported(skillSourceKey(ref.owner, ref.repo, s.path)),
    };
  });
  ok(res, { owner: ref.owner, repo: ref.repo, sha, skills, ...(ref.skill ? { skill: ref.skill } : {}) });
}));

router.post("/import", importLimiter, guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const { url, sha, skills: picks } = req.body as {
    url?: string;
    sha?: string;
    skills?: Array<{ path?: string; slug?: string }>;
  };
  if (!url || !sha || !/^[0-9a-f]{40}$/.test(sha)) throw badRequest("url and a 40-character sha are required");
  if (!Array.isArray(picks) || picks.length === 0 || picks.length > 100) {
    throw badRequest("skills must list 1 to 100 entries");
  }
  const ctx = await importContext(req);
  const ref = parseSkillSourceUrl(url);
  // Re-read from GitHub at the previewed commit; the client never sends skill content.
  const tree = await listRepoTree(ref.owner, ref.repo, sha);

  const imported: unknown[] = [];
  const failed: Array<{ path: string; error: string }> = [];
  for (const pick of picks) {
    const path = String(pick.path ?? "");
    const fail = (error: string) => failed.push({ path, error });
    if (path.split("/").includes("..")) { fail("Invalid path"); continue; }
    const skill = await readSkill(tree, path);
    if (!skill) { fail("No valid SKILL.md in this folder"); continue; }
    const slug = (pick.slug ?? skill.name).trim();
    if (!isValidSkillSlug(slug)) { fail(`"${slug}" is not a valid slug`); continue; }
    if (ctx.isImported(skillSourceKey(ref.owner, ref.repo, path))) { fail("Already imported"); continue; }
    const { files, error } = await readSkillFiles(tree, path);
    if (error) { fail(error); continue; }

    let created;
    try {
      created = await skillRepository.create({
        slug,
        name: slug.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" "),
        description: skill.description,
        // The body is put at the data plane below (reason skill-import).
        content: "",
        source: skillSourceKey(ref.owner, ref.repo, path, sha),
        scope: "personal",
        owner: { connect: { id: ctx.requesterId } },
        org: { connect: { id: ctx.orgId } },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        fail(`A skill with slug "${slug}" already exists`);
        continue;
      }
      throw err;
    }
    try {
      const actor = { orgId: ctx.orgId, userId: ctx.requesterId };
      const body = slug === skill.name ? skill.content : renameSkillContent(skill.content, slug);
      created = await skillRepository.putBody(actor, created, { plain: body, reason: "skill-import" });
      await skillRepository.replaceFiles(actor, created, files.map((f) => ({ ...f, content: { plain: f.content, reason: "skill-import" as const } })));
    } catch (err) {
      await skillRepository.delete(slug, ctx.orgId);
      log.error(`[skills] import of ${created.id} failed: ${errMsg(err)}`);
      fail(publicError(err, "Could not import this skill"));
      continue;
    }
    imported.push(created);
  }
  log.info(`[skills/import] ${ref.owner}/${ref.repo}@${sha} imported=${imported.length} failed=${failed.length} userId=${ctx.requesterId}`);
  ok(res, { imported, failed });
}));

// Get a single skill by slug
router.get("/:slug", guard({ who: ["user"], params: { slug: skillAcl.read } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  // Phase-2: org-scope this read (global fallback while slug is globally unique).
  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) {
    log.warn(`[skills/get] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${getRequesterId(req) ?? "none"}`);
    throw notFound("Skill not found");
  }
  ok(res, skill);
}));

// Create a new skill (personal by default, admins can create global)
router.post("/", guard({ who: ["user"], check: org.member }), asyncHandler(async (req: Request, res: Response) => {
  const { id: sealedRowId, slug, name, description, content, source } = req.body as {
    /** A sealed body's row id (texts/intake with create): the skill is made with it. */
    id?: unknown;
    slug?: string;
    name?: string;
    description?: string;
    content?: unknown; // TextInput
    source?: string;
  };

  const contentInput = TextInput.safeParse(typeof content === "string" ? content.trim() : content);
  if (!slug || !contentInput.success || contentInput.data === "") {
    throw badRequest("slug and content are required");
  }
  if (typeof contentInput.data !== "string" && (typeof sealedRowId !== "string" || !/^c[0-9a-f]{24}$/.test(sealedRowId))) {
    throw badRequest("id (the intake's rowId) is required with a sealed content");
  }
  const contentSource = textSource(req, contentInput.data);
  const cleanSlug = slug.trim();
  if (!/^[a-z0-9-]+$/.test(cleanSlug) || cleanSlug.startsWith("-") || cleanSlug.endsWith("-") || cleanSlug.includes("--")) {
    throw badRequest("slug must match ^[a-z0-9-]+$ (no leading/trailing/consecutive hyphens)");
  }

  const orgId = getOrgId(req);
  if (!orgId) {
    log.warn(`[skills/create] orgId is required requesterId=${getRequesterId(req) ?? "none"} slug=${cleanSlug} source=${source ?? "none"}`);
    throw badRequest("orgId is required");
  }

  const existing = await skillRepository.findBySlug(cleanSlug, orgId);
  if (existing) {
    throw conflict("A skill with this slug already exists");
  }

  const requesterId = getRequesterId(req);
  // Note: no admin lookup here. It was only used to
  // decide create-time scope ("admin → global, everyone else →
  // personal"). Now everyone gets `personal` at create; admins who
  // want global can call POST /skills/:slug/promote separately. Saves
  // one DB query per skill create.

  // Derive `name` from slug if not provided (UI no longer asks for it; the
  // worker reads pi-format frontmatter from `content` if present).
  const resolvedName = name?.trim()
    || cleanSlug.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(" ");

  const created = await skillRepository.create({
    ...(typeof contentInput.data !== "string" ? { id: sealedRowId as string } : {}),
    slug: cleanSlug,
    name: resolvedName,
    description: description?.trim() ?? "",
    // The body is put at the data plane below; the column holds its marker.
    content: "",
    source: source?.trim() ?? "user-created",
    // Always create at personal scope. Previously admins got a silent
    // auto-promotion to "global" on create — that bypassed the
    // publish-review flow entirely, so the Publish button in the UI
    // never appeared for their own skills (it correctly hides for
    // already-global skills). Admins who want to skip review can
    // still use POST /skills/:slug/promote after create — one click,
    // explicit intent, and the UI now matches what non-admins see.
    scope: "personal",
    ...(requesterId ? { owner: { connect: { id: requesterId } } } : {}),
    // Phase-2: stamp the creating org.
    org: { connect: { id: orgId } },
  });
  let skill;
  try {
    skill = await skillRepository.putBody({ orgId, userId: requesterId ?? TEXT_AGENT }, created, contentSource.source);
  } catch (err) {
    await skillRepository.delete(cleanSlug, orgId).catch(() => {});
    throw err;
  }

  ok(res, skill);
}));

/** An agent admin changing another person's skill that everyone uses: their passkey for exactly this `content`. */
async function requireOthersGlobal(req: Request, skill: { id: string; slug: string; scope: string; ownerUserId: string | null }, action: string, content: unknown): Promise<void> {
  if (skill.scope !== "global" || isSelf(principalOf(req), skill.ownerUserId)) return;
  await requireAdminPasskey(req, action, `${handleTarget(skill)} ${contentTarget(content)}`, "agent-admin");
}

// Update a skill (owner or admin)
router.put("/:slug", guard({ who: ["user"], params: { slug: skillAcl.edit } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const existing = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!existing) {
    log.warn(`[skills/update] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${getRequesterId(req) ?? "none"}`);
    throw notFound("Skill not found");
  }

  const { name, description, content, enabled } = req.body as {
    name?: string;
    description?: string;
    content?: unknown; // TextInput
    enabled?: boolean;
  };

  const data: Record<string, unknown> = {};
  if (name !== undefined) data.name = name.trim();
  if (description !== undefined) data.description = description.trim();
  if (enabled !== undefined) data.enabled = enabled;
  // A legacy client resends an unchanged legacy body with every save: no new version for it.
  const contentInput = content === undefined ? undefined : TextInput.safeParse(typeof content === "string" ? content.trim() : content);
  if (contentInput && !contentInput.success) throw badRequest("content must be text or a sealed text");
  await requireOthersGlobal(req, existing, "skill-edit", { name, description, content, enabled });
  if (contentInput?.success && contentInput.data !== existing.content) {
    const { source, base } = textSource(req, contentInput.data);
    await skillRepository.putBody({ orgId: existing.orgId, userId: getRequesterId(req) ?? TEXT_AGENT }, existing, source, base);
  }

  const skill = await skillRepository.update(req.params.slug, existing.orgId, data);
  ok(res, skill);
}));

// Delete a skill (owner or admin)
router.delete("/:slug", guard({ who: ["user"], params: { slug: skillAcl.edit } }), async (req: Request<{ slug: string }>, res: Response) => {
  try {
    const existing = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
    if (!existing) {
      log.warn(`[skills/delete] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${getRequesterId(req) ?? "none"}`);
      res.status(404).json({ success: false, error: "Skill not found" });
      return;
    }

    const requesterId = getRequesterId(req);
    // An agent admin deleting another person's skill.
    if (!isSelf(principalOf(req), existing.ownerUserId)) await requireAdminPasskey(req, "skill-delete", handleTarget(existing), "agent-admin");

    // Rows keep no FK to the skill, so close its share request or it lingers in the admin queue.
    const closed = await agentRequestRepository.closePendingSkill(existing.id, "Skill deleted");
    await skillRepository.delete(req.params.slug, existing.orgId);
    if (closed.count > 0) {
      await writeAuditLog({
        actorUserId: requesterId ?? existing.ownerUserId ?? "system",
        eventType: "REQUEST_REJECTED",
        targetId: existing.id,
        description: `Closed pending share request for deleted skill "${existing.name}"`,
      });
    }
    res.json({ success: true });
  } catch (err: unknown) {
    if (err instanceof HttpError) {
      res.status(err.status).json({ success: false, error: err.message, ...err.extra });
      return;
    }
    if (err instanceof Error && "code" in err && (err as { code: string }).code === "P2025") {
      res.status(404).json({ success: false, error: "Skill not found" });
      return;
    }
    log.error("[skills] delete error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

// Promote skill to global (admin only)
router.post("/:slug/promote", guard({ who: ["user"], params: { slug: skillAcl.administer } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) {
    log.warn(`[skills/promote] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("Skill not found");
  }
  if (skill.scope === "global") throw badRequest("Skill is already global");

  await requireAdminPasskey(req, "skill-promote", handleTarget(skill), "agent-admin");
  const updated = await skillRepository.update(req.params.slug, skill.orgId, { scope: "global", promotedBy: requesterId, promotedAt: new Date() });

  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "AGENT_PROMOTED",
    targetId: skill.id,
    description: `Skill "${skill.name}" (${skill.slug}) promoted to global`,
  });

  ok(res, updated);
}));

// Demote skill to personal (admin only)
router.post("/:slug/demote", guard({ who: ["user"], params: { slug: skillAcl.administer } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) {
    log.warn(`[skills/demote] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("Skill not found");
  }
  if (skill.scope !== "global") throw badRequest("Skill is not global");

  await requireAdminPasskey(req, "skill-demote", handleTarget(skill), "agent-admin");
  const updated = await skillRepository.update(req.params.slug, skill.orgId, { scope: "personal", promotedBy: null, promotedAt: null });

  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "AGENT_DEMOTED",
    targetId: skill.id,
    description: `Skill "${skill.name}" (${skill.slug}) demoted to personal`,
  });

  ok(res, updated);
}));

// Latest share request for a skill (owner only); null when none
router.get("/:slug/request", guard({ who: ["user"], params: { slug: skillAcl.own } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const requesterId = requireRequester(req, "x-user-id required");

  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) throw notFound("Skill not found");

  const latest = await agentRequestRepository.findLatestSkill(skill.id);
  ok(res, latest && { status: latest.status, note: latest.reviewNote, createdAt: latest.createdAt });
}));

// Request to push skill to global (owner only)
router.post("/:slug/request", guard({ who: ["user"], params: { slug: skillAcl.own } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const requesterId = requireRequester(req, "x-user-id required");

  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) {
    log.warn(`[skills/request] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("Skill not found");
  }
  if (skill.scope === "global") throw badRequest("Skill is already global");

  // Check for existing pending request
  const existing = await agentRequestRepository.findPendingSkill(skill.id);
  if (existing) throw conflict("A pending request already exists");

  const request = await agentRequestRepository.create({
    targetType: "skill",
    skillId: skill.id,
    skillSlug: skill.slug,
    requestType: "push_to_global",
    requesterId,
    orgId: skill.orgId,
  });

  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "REQUEST_CREATED",
    targetId: skill.id,
    description: `push_to_global request for skill "${skill.name}"`,
  });

  ok(res, request);
}));

// ── Skill files (directory uploads) ──────────────────────────────────
//
// Each Skill row's `content` field is the canonical SKILL.md body. Sibling
// files (scripts, examples, assets) live in the SkillFile table and are
// materialized into the session workspace at run start alongside SKILL.md.
//
// Upload model:
//   POST /skills/:slug/files
//   Body: { files: [{ relativePath, content, contentType? }] }
//   Semantics: REPLACES the entire SkillFile set for this skill atomically.
//   "SKILL.md" is rejected — that file is owned by Skill.content.
//
// Per-file size cap = 1 MB; total bundle cap = 5 MB. Content is treated as
// UTF-8 text (the existing `Skill.content` field is text); for binaries
// upstream should base64-encode and set contentType.

const MAX_FILE_BYTES = 1_000_000;       // 1 MB per file
const MAX_BUNDLE_BYTES = 5_000_000;     // 5 MB total per skill

router.get("/:slug/files", guard({ who: ["user"], params: { slug: skillAcl.read } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) {
    log.warn(`[skills/files] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${getRequesterId(req) ?? "none"}`);
    throw notFound("Skill not found");
  }
  const files = await skillRepository.listFiles(skill.id);
  ok(res, files.map((f) => ({
    id: f.id,
    relativePath: f.relativePath,
    contentType: f.contentType,
    sizeBytes: f.sizeBytes,
    createdAt: f.createdAt,
    // What the browser signs when an upload removes the file (deleteSignature).
    textId: parseTextMarker(f.content)?.id,
  })));
}));

router.get("/:slug/files/:fileId", guard({ who: ["user"], params: { slug: skillAcl.read } }), asyncHandler(async (req: Request<{ slug: string; fileId: string }>, res: Response) => {
  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) {
    log.warn(`[skills/file] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} fileId=${req.params.fileId} userId=${getRequesterId(req) ?? "none"}`);
    throw notFound("Skill not found");
  }
  const files = await skillRepository.listFiles(skill.id);
  const file = files.find((f) => f.id === req.params.fileId);
  if (!file) throw notFound("File not found");
  ok(res, {
    id: file.id,
    relativePath: file.relativePath,
    content: file.content,
    contentType: file.contentType,
    sizeBytes: file.sizeBytes,
  });
}));

router.put("/:slug/files", guard({ who: ["user"], params: { slug: skillAcl.edit } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const requesterId = requireRequester(req, "x-user-id header is required");
  const skill = await skillRepository.findBySlug(req.params.slug, getOrgId(req));
  if (!skill) {
    log.warn(`[skills/upsert-files] skill org-scoped miss slug=${req.params.slug} orgId=${getOrgId(req) ?? "none"} userId=${requesterId}`);
    throw notFound("Skill not found");
  }
  // ACL: the skill's own owner (personal OR global), OR an agent admin of the skill's org (the guard).

  const body = req.body as { files?: Array<{ relativePath?: string; content?: unknown; contentType?: string }>; deleteSignature?: unknown };
  // The browser's signature over the texts of the files this upload removes.
  const deleteSignature = DeviceSignature.optional().safeParse(body.deleteSignature);
  if (!deleteSignature.success) throw badRequest("deleteSignature must be a device signature");
  const rawFiles = Array.isArray(body.files) ? body.files : [];

  // Validate before touching the DB so a bad payload doesn't half-replace. Each file's content is
  // a TextInput, or the marker it already holds (kept as it is).
  let totalBytes = 0;
  const sanitized: SkillFileInput[] = [];
  for (const f of rawFiles) {
    const input = isTextMarker(f?.content) ? undefined : TextInput.safeParse(f?.content);
    if (input && !input.success) throw badRequest("each file's `content` must be text, a sealed text or the marker it holds");
    const bytes = typeof f.content === "string" ? Buffer.byteLength(f.content, "utf8") : input?.success && typeof input.data !== "string" ? input.data.box.sealed.length * 0.75 : 0;
    if (bytes > MAX_FILE_BYTES) {
      throw new HttpError(413, `${f.relativePath ?? "(file)"} exceeds the ${MAX_FILE_BYTES}-byte per-file limit`);
    }
    totalBytes += bytes;
    const text = input?.success ? textSource(req, input.data) : undefined;
    sanitized.push({
      relativePath: String(f.relativePath ?? ""),
      content: text?.source ?? { marker: f.content as string },
      ...(text?.base ? { base: text.base } : {}),
      ...(f.contentType ? { contentType: String(f.contentType) } : {}),
    });
  }
  if (totalBytes > MAX_BUNDLE_BYTES) {
    throw new HttpError(413, `total bundle exceeds the ${MAX_BUNDLE_BYTES}-byte limit`);
  }

  await requireOthersGlobal(req, skill, "skill-files", rawFiles);
  await skillRepository.replaceFiles({ orgId: skill.orgId, userId: requesterId }, skill, sanitized, deleteSignature.data);

  const files = await skillRepository.listFiles(skill.id);
  ok(res, files.map((f) => ({
    id: f.id,
    relativePath: f.relativePath,
    contentType: f.contentType,
    sizeBytes: f.sizeBytes,
  })));
}));


// ── Skill-update proposal + admin approval ───────────────────────────────────
// The `update-skill` tool cannot self-apply: anyone who can read a skill (its
// owner too) may propose a change, and only an agent admin approves it, in
// Claw's Requests tab. The skill keeps its current version until then. A
// request row + a DM card carry only the requestId; the proposal is a stored
// text version.

/**
 * Tell the skill's owner (or promoter) about a proposal, with ONLY its diff counts.
 * Best-effort; posted with the PROPOSER's agent Spaces credentials (agentSlug),
 * like the clone notifier.
 */
async function notifyOwnerOfSkillUpdateInSpaces(args: {
  ownerUserId: string;
  requestId: string;
  skillSlug: string;
  skillName: string;
  proposerName: string;
  diff: SkillDiff;
  // R1: a pre-validated agent object resolved from TRUSTED context by the
  // caller (org-scoped + authorization-checked). Never re-looked-up from a
  // body-supplied slug in here — mirrors notifyOwnerOfCloneRequestInSpaces,
  // which is handed the resource agent resolved from the trusted URL param.
  agent: {
    id: string;
    slug: string;
    spacesAppId: string | null;
  };
}): Promise<void> {
  try {
    const { agent } = args;
    const workspaceId = (await getWorkspaceIdForUser(args.ownerUserId, "skill-update-owner-dm")) ?? "";
    if (!workspaceId) {
      log.warn(`[skills/propose-update] owner DM skipped for ${args.skillSlug}: no workspaceId for owner ${args.ownerUserId}`);
      return;
    }
    const bot: BotRef = { clawAgentId: agent.id, workspaceId };
    const botAuth = await getAgentBotAuth(agent.id, workspaceId);
    if (!botAuth) {
      log.info(`[skills/propose-update] owner DM skipped for ${args.skillSlug}: agent ${agent.slug} not added to workspace ${workspaceId}`);
      return;
    }
    // openDm is keyed by Spaces' workspace-scoped user id; ownerUserId is
    // the canonical Claw id — translate or the DM silently never opens.
    const spacesOwnerUserId = await spacesUserIdForClawUser(args.ownerUserId, workspaceId).catch(() => args.ownerUserId);
    const dm = (await spacesAppFetch("/channel/openDm", {
      targetUserId: spacesOwnerUserId,
      workspaceId,
    }, bot)) as { channelId: string };

    const flow = buildSkillUpdateApprovalFlow({
      requestId: args.requestId,
      approverUserId: args.ownerUserId, // the card field an older card's buttons were checked against
      skillSlug: args.skillSlug,
      skillName: args.skillName,
      proposerName: args.proposerName,
      diff: args.diff,
      agentSlug: agent.slug,
      spacesAppId: agent.spacesAppId ?? "",
      spacesBaseUrl: CONFIG.spacesAppUrl,
    });

    await spacesBot("chat/postMessage", { body: {
      channelId: dm.channelId,
      flow,
      userId: botAuth.botUserId,
    } }, bot);
    log.info(`[skills/propose-update] sent skill-update DM to owner ${args.ownerUserId} for ${args.skillSlug}`);
  } catch (err) {
    log.warn(`[skills/propose-update] owner DM failed for ${args.skillSlug}:`, errMsg(err));
  }
}

type SkillProposal = { proposedContent: string; baseContentHash: string; proposedContentHash: string | null; diff: SkillDiff };

/**
 * A proposal the data plane made (texts/propose) as a version of the skill's stored text: its
 * marker, the version it was made on and line counts. claw-auth never sees its text.
 */
function sealedSkillProposal(current: string, body: { proposal?: unknown; base?: unknown; diff?: unknown }): SkillProposal {
  const head = parseTextMarker(current);
  if (!head || head.version !== undefined) throw conflict("This skill is not a stored text yet — propose again.");
  const made = parseTextMarker(body.proposal);
  if (!made?.version || made.id !== head.id) throw badRequest("proposal must be a version of this skill's stored text");
  const base = body.base;
  if (typeof base !== "number" || !Number.isInteger(base) || base < 1 || base >= made.version) throw badRequest("base must be the version the proposal was made on");
  const { added, removed } = (body.diff ?? {}) as { added?: unknown; removed?: unknown };
  const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;
  if (!count(added) || !count(removed)) throw badRequest("diff must give the added and removed line counts");
  // The plane's base check on activate replaces the content hashes.
  return { proposedContent: textMarker(made.id, made.version), baseContentHash: `v:${base}`, proposedContentHash: null, diff: { unified: "", hunks: [], added, removed, hasChanges: true } };
}

// POST /internal/skills/:slug/propose-update — the update-skill tool proposes a full
// replacement for the run's user. Validates requester + org, computes the diff,
// records a skill_update AgentRequest for an admin to approve, and tells the owner. Never applies here.
// The run's person must be able to read the skill, or it is not found: a proposal's errors
// (oldText not found, shrink guard, identical content) would otherwise tell them about its content.
internalRouter.post("/:slug/propose-update", requireAgentRun, guard({ who: ["run"], params: { slug: skillAcl.read } }), asyncHandler(async (req: Request<{ slug: string }>, res: Response) => {
  const run = principalOf(req);
  if (!isPersonInOrg(run)) throw notFound("Skill not found");
  const requesterId = run.userId;
  const orgId = run.orgId;

  const { agentSlug, prepare, proposal } = req.body as {
    agentSlug?: string;
    prepare?: unknown;
    proposal?: unknown;
  };

  const skill = await skillRepository.findBySlug(req.params.slug, orgId);
  if (!skill) throw notFound("Skill not found");

  // The runtime's first call for a stored skill text: the text to propose against (a legacy body is imported first).
  if (prepare === true) {
    const text = await ensureText("skill-body", { orgId, skillId: skill.id });
    ok(res, { text: text?.id ?? null });
    return;
  }
  // A proposal is always the data plane's (texts/propose): the runtime prepares a legacy body first.
  if (proposal === undefined) throw badRequest("proposal (the data plane's version marker) is required: prepare first");
  const { proposedContent, baseContentHash, proposedContentHash, diff } = sealedSkillProposal(skill.content, req.body as { proposal?: unknown; base?: unknown; diff?: unknown });

  // One pending proposal per (skill, proposer) — enforced by the partial
  // unique index `agent_requests_pending_skill_update_uniq`. A re-propose
  // SUPERSEDES the proposer's stale pending row instead of 409ing: the
  // proposer has no way to withdraw a queued proposal, so a plain 409
  // deadlocked the slot until the owner declined the old card by hand
  // (2026-07-16, xyne-spaces-review-guidelines). The stale card resolves to
  // "already handled" via the pending-only claim.
  let request: Awaited<ReturnType<typeof agentRequestRepository.supersedeAndCreateSkillUpdate>>["request"];
  let supersededCount = 0;
  try {
    const outcome = await agentRequestRepository.supersedeAndCreateSkillUpdate({
      skillId: skill.id,
      skillSlug: skill.slug,
      requesterId,
      orgId,
      proposedContent,
      baseContentHash,
      proposedContentHash,
      // The model's summary is run text: not stored (the screen shows the diff counts).
      requestNote: null,
    });
    request = outcome.request;
    supersededCount = outcome.supersededCount;
    if (supersededCount > 0) {
      log.info(`[skills/propose-update] superseded ${supersededCount} stale pending proposal(s) for ${skill.slug} by ${requesterId}`);
    }
  } catch (err) {
    // Two concurrent proposals from the same proposer: both supersede zero
    // rows, one create loses on the unique index. The winner's proposal is
    // live, so this is a duplicate submission, not a deadlock.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw conflict("A proposal you just submitted for this skill is already pending — this looks like a duplicate. Propose again if this version was different.");
    }
    throw err;
  }

  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "REQUEST_CREATED",
    targetId: skill.id,
    description: `skill_update request for "${skill.name}" (${skill.slug})`,
  });

  // R1: resolve + AUTHORIZE the posting agent from trusted context before
  // using its Spaces bot identity to DM the owner. The DM is sent AS this
  // agent, so the requester must actually be entitled to act as it: its
  // owner, a contributor (EDITOR/CONTRIBUTOR share), or — for a shared global
  // agent — any member of the same org. getAgentEditAccess org-scopes the
  // lookup (cross-org ⇒ null), so a body-supplied slug can never borrow an
  // agent from another org or another user's private agent. An unauthorized
  // or unknown slug simply skips the best-effort DM (the request row + inbox
  // stay authoritative) — it NEVER decrypts or posts with that identity.
  const requester = await userRepository.findById(requesterId);
  const proposerName = requester?.name ?? requester?.email ?? "A user";
  // An admin approves; the owner (or promoter) is told unless the proposal is their own.
  const notifyUserId = skill.ownerUserId ?? skill.promotedBy ?? null;
  if (!notifyUserId || notifyUserId === requesterId) {
    log.info(`[skills/propose-update] owner DM skipped for ${skill.slug}: no owner other than the proposer`);
  } else if (agentSlug) {
    const access = await getAgentEditAccess(requesterId, agentSlug, orgId);
    if (canProposerPostAsAgent(access)) {
      void notifyOwnerOfSkillUpdateInSpaces({
        ownerUserId: notifyUserId,
        requestId: request.id,
        skillSlug: skill.slug,
        skillName: skill.name,
        proposerName,
        diff,
        agent: access.agent,
      });
    } else {
      log.warn(
        `[skills/propose-update] owner DM skipped for ${skill.slug}: requester ${requesterId} not authorized to post as agent ${agentSlug}`,
      );
    }
  } else {
    log.info(`[skills/propose-update] owner DM skipped for ${skill.slug}: no agentSlug on proposal`);
  }

  ok(res, {
    requestId: request.id,
    status: "pending_approval",
    requiresAdmin: true,
    // Lets the agent tell the user their earlier stale proposal was replaced.
    ...(supersededCount > 0 ? { supersededPreviousProposal: true } : {}),
  });
}));

/**
 * Apply-or-reject a skill_update request: an agent admin of the skill's own org only
 * (its owner proposes, and the skill keeps its current version until an admin approves).
 * The data plane refuses a proposal made on a version that is no longer active.
 */
export async function resolveSkillUpdateRequest(
  requestId: string,
  callerUserId: string,
  decision: "approve" | "reject",
  /** The approver's device signature (op text-activate / text-reject): the data plane decides the version on it. */
  deviceSignature: string | undefined,
  /** Throws unless the admin's passkey approved `target`, the proposed version: asked for a skill everyone uses. */
  requirePasskey: (target: string) => Promise<void>,
): Promise<
  | { ok: true; status: "approved" | "rejected"; alreadyResolved?: boolean }
  | { ok: false; code: 400 | 403 | 404 | 409; error: string }
> {
  const request = await agentRequestRepository.findById(requestId);
  if (!request || request.requestType !== "skill_update" || !request.skillId) {
    return { ok: false, code: 404, error: "Skill update request not found" };
  }
  const skill = await skillRepository.findById(request.skillId);
  if (!skill) return { ok: false, code: 404, error: "Skill not found" };

  if (!(await isAgentAdmin(callerUserId, skill.orgId))) {
    return { ok: false, code: 403, error: "Only an admin can approve or decline a skill update." };
  }

  // Idempotency fast-path (also enforced atomically by the claim below).
  if (request.status !== "pending") {
    return { ok: true, status: request.status === "approved" ? "approved" : "rejected", alreadyResolved: true };
  }

  // The proposal is a version of the skill's stored text; only the approver's device decides it.
  const proposal = parseTextMarker(request.proposedContent);
  if (!proposal?.version) return { ok: false, code: 409, error: "This proposal is not a stored text version: propose the update again." };
  if (!deviceSignature) return { ok: false, code: 409, error: "Approve or decline this skill update in Claw on the web." };
  const actor = { orgId: skill.orgId, userId: callerUserId };

  const alreadyResolved = async () => {
    const fresh = await agentRequestRepository.findById(request.id);
    return { ok: true as const, status: (fresh?.status === "approved" ? "approved" : "rejected") as "approved" | "rejected", alreadyResolved: true };
  };

  if (decision === "reject") {
    const claim = await agentRequestRepository.claimPendingSkillUpdate(request.id, "rejected", callerUserId);
    if (claim.count === 0) return alreadyResolved();
    try {
      await rejectText(actor, { id: proposal.id, version: proposal.version, deviceSignature });
    } catch (err) {
      await agentRequestRepository.revertSkillUpdateToPending(request.id).catch(() => {});
      throw err;
    }
    await writeAuditLog({ actorUserId: callerUserId, eventType: "REQUEST_REJECTED", targetId: skill.id, description: `Rejected skill update of "${skill.name}"` });
    return { ok: true, status: "rejected" };
  }

  if (skill.scope === "global") await requirePasskey(`${handleTarget(skill)} ${proposal.id}@${proposal.version}`);

  // approve → claim first so two concurrent approvals can't double-apply.
  const claim = await agentRequestRepository.claimPendingSkillUpdate(request.id, "approved", callerUserId);
  if (claim.count === 0) return alreadyResolved();

  try {
    // The plane refuses a proposal made on a version that is no longer active (drift).
    const base = Number(/^v:(\d+)$/.exec(request.baseContentHash ?? "")?.[1]) || undefined;
    await activateText(actor, { id: proposal.id, version: proposal.version, base, deviceSignature });
    // The column keeps the unpinned marker: the activated version is what every run reads.
    await skillRepository.update(skill.slug, skill.orgId, { content: textMarker(proposal.id) });
  } catch (err) {
    await agentRequestRepository.revertSkillUpdateToPending(request.id).catch(() => {});
    throw err;
  }

  await writeAuditLog({ actorUserId: callerUserId, eventType: "REQUEST_APPROVED", targetId: skill.id, description: `Approved skill update of "${skill.name}" proposed by ${request.requesterId}` });
  return { ok: true, status: "approved" };
}

const deviceSignatureIn = (req: Request): string | undefined => {
  const sig = (req.body as { deviceSignature?: unknown } | undefined)?.deviceSignature;
  return typeof sig === "string" && sig ? sig : undefined;
};

// REST parity endpoints (used by tests / non-card callers). The card path in
// flow-action.ts calls resolveSkillUpdateRequest directly.
router.post("/skill-update-requests/:requestId/approve", guard({ who: ["user"], params: { requestId: skillAcl.updateRequest } }), asyncHandler(async (req: Request<{ requestId: string }>, res: Response) => {
  const callerUserId = requireRequester(req, "x-user-id required");
  const result = await resolveSkillUpdateRequest(req.params.requestId, callerUserId, "approve", deviceSignatureIn(req), (target) =>
    requireAdminPasskey(req, "skill-update-approve", target, "agent-admin"));
  if (!result.ok) throw new HttpError(result.code, result.error);
  ok(res, { alreadyResolved: result.alreadyResolved ?? false });
}));

router.post("/skill-update-requests/:requestId/reject", guard({ who: ["user"], params: { requestId: skillAcl.updateRequest } }), asyncHandler(async (req: Request<{ requestId: string }>, res: Response) => {
  const callerUserId = requireRequester(req, "x-user-id required");
  const result = await resolveSkillUpdateRequest(req.params.requestId, callerUserId, "reject", deviceSignatureIn(req), () => Promise.resolve());
  if (!result.ok) throw new HttpError(result.code, result.error);
  ok(res, { alreadyResolved: result.alreadyResolved ?? false });
}));

export { router as skillsRouter, internalRouter as skillsInternalRouter };
