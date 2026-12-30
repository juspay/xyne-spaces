import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { parseTextMarker } from "xyne-claw-shared/text-refs";
import { DataPlaneError, deleteTexts, storeText, type TextActor, type TextSource } from "../lib/data-plane.js";

const log = createLogger("skill-repository");

/**
 * Normalize and validate a path destined for `SkillFile.relativePath`.
 * Throws on absolute paths, `..` traversal, or empty input. Returns a
 * normalized POSIX path (forward slashes, no leading/trailing slash, no
 * `.` segments).
 */
export function normalizeSkillRelativePath(input: string): string {
  if (typeof input !== "string") throw new Error("relativePath must be a string");
  const trimmed = input.trim();
  if (!trimmed) throw new Error("relativePath cannot be empty");
  // Reject Windows-style drive letters as well as POSIX absolute paths.
  if (/^([a-zA-Z]:[\\/])|^[\\/]/.test(trimmed)) {
    throw new Error("relativePath must not be absolute");
  }
  const segs = trimmed.replace(/\\/g, "/").split("/").filter((s) => s.length > 0 && s !== ".");
  if (segs.some((s) => s === "..")) throw new Error("relativePath must not contain '..'");
  if (segs.length === 0) throw new Error("relativePath cannot be empty after normalization");
  if (segs.some((s) => s.length > 255)) throw new Error("relativePath segment too long");
  return segs.join("/");
}

/** A file to store: its text (a browser's box, or plain with its reason), or the marker it already holds (kept). */
export interface SkillFileInput {
  relativePath: string;
  content: TextSource | { marker: string };
  /** The version a browser's box was made on. */
  base?: number | undefined;
  contentType?: string | undefined;
}

/**
 * Field-scoped owner projection. We deliberately select ONLY identity
 * fields (id/name/email) rather than `include: { owner: true }`: the User
 * row carries private Digital-Twin columns and routes/skills.ts forwards
 * rows to clients without a sanitizer, so a broad include would leak them.
 */
const OWNER_SELECT = { select: { id: true, name: true, email: true } } as const;

/** Runs `save`, which puts texts that are in use at once: the skill's `updatedAt` changes before and after it, also when it fails (lib/skill-review.ts). */
async function savingTexts<T>(skillId: string, save: () => Promise<T>): Promise<T> {
  const touch = () => prisma.skill.update({ where: { id: skillId }, data: { updatedAt: new Date() } });
  await touch();
  try {
    return await save();
  } finally {
    await touch();
  }
}

export const skillRepository = {
  /**
   * Same admin-bypass rule as agentRepository.listVisible. Admins see ALL
   * skills, including private ones owned by other users — necessary for
   * operators auditing skill libraries workspace-wide.
   */
  listVisible: (opts: { userId?: string | string[]; isAdmin?: boolean; orgId: string }) => {
    const base: Prisma.SkillWhereInput = opts.isAdmin
      ? {}
      : opts.userId
        ? { OR: [{ scope: "global" }, { ownerUserId: { in: [opts.userId].flat() } }] }
        : { scope: "global" };
    // Always within the caller's org; a caller with no org lists nothing.
    const where: Prisma.SkillWhereInput = { AND: [{ orgId: opts.orgId }, base] };
    return prisma.skill.findMany({
      where,
      orderBy: { name: "asc" },
      include: { owner: OWNER_SELECT },
    });
  },

  findAll: (source?: string) =>
    prisma.skill.findMany({
      ...(source ? { where: { source } } : {}),
      orderBy: { name: "asc" },
    }),

  findBySlug: (slug: string, orgId?: string | null) => {
    if (!orgId) {
      log.error("[skillRepository.findBySlug] missing orgId; refusing global slug lookup", { slug });
      return Promise.resolve(null);
    }
    return prisma.skill.findUnique({
      where: { orgId_slug: { orgId, slug } },
      include: { owner: OWNER_SELECT },
    });
  },

  /** Which of `slugs` are already taken in the org, visible to the caller or not. */
  findTakenSlugs: async (orgId: string, slugs: string[]): Promise<Set<string>> => {
    if (slugs.length === 0) return new Set();
    const rows = await prisma.skill.findMany({ where: { orgId, slug: { in: slugs } }, select: { slug: true } });
    return new Set(rows.map((r) => r.slug));
  },

  findById: (id: string) =>
    prisma.skill.findUnique({ where: { id } }),

  findByIds: (ids: string[]) =>
    ids.length === 0 ? Promise.resolve([]) : prisma.skill.findMany({ where: { id: { in: ids } } }),

  create: (data: Prisma.SkillCreateInput) =>
    prisma.skill.create({ data }),

  update: (slug: string, orgId: string, data: Prisma.SkillUpdateInput) =>
    prisma.skill.update({ where: { orgId_slug: { orgId, slug } }, data }),

  delete: (slug: string, orgId: string) =>
    prisma.skill.delete({ where: { orgId_slug: { orgId, slug } } }),

  upsertBySlug: (slug: string, orgId: string, create: Prisma.SkillCreateInput, update: Prisma.SkillUpdateInput) =>
    prisma.skill.upsert({ where: { orgId_slug: { orgId, slug } }, create, update }),

  // ── File-bundle helpers (SkillFile rows) ────────────────────────────

  listFiles: (skillId: string) =>
    prisma.skillFile.findMany({
      where: { skillId },
      orderBy: { relativePath: "asc" },
    }),

  savingTexts,

  /** Put the skill's body at the data plane (a legacy body is imported first); the column holds the marker. */
  putBody: async (actor: TextActor, skill: { id: string; orgId: string }, source: TextSource, base?: number) => {
    const put = await savingTexts(skill.id, () => storeText(actor, "skill-body", { orgId: skill.orgId, skillId: skill.id }, source, { base }));
    return prisma.skill.update({ where: { id: skill.id }, data: { content: put.marker } });
  },

  /**
   * Replace the entire file set for a skill. Each new or changed file is put at the data
   * plane (a file that sends back the marker it holds is kept as it is), then the rows are
   * swapped atomically and the removed files' texts deleted. A put whose rows were never
   * written is continued by the next upload (the data plane keeps one text per slot).
   * `deleteSignature` is the browser's over the removed files' texts; without it those a person
   * signed stay at the data plane. The
   * SKILL.md in Skill.content is unaffected.
   */
  replaceFiles: async (actor: TextActor, skill: { id: string; orgId: string }, files: SkillFileInput[], deleteSignature?: string): Promise<void> => {
    const existing = new Map((await prisma.skillFile.findMany({ where: { skillId: skill.id } })).map((f) => [f.relativePath, f]));
    // Every path and kept marker is checked before the first text is put.
    const checked = files.map((f) => {
      const relativePath = normalizeSkillRelativePath(f.relativePath);
      // Forbid clashing with the auto-materialized SKILL.md — that comes
      // from Skill.content and writing a separate row for it would create
      // two writers for the same path.
      if (relativePath === "SKILL.md") {
        throw new Error('relativePath "SKILL.md" is reserved (use Skill.content)');
      }
      const old = existing.get(relativePath);
      if ("marker" in f.content) {
        if (!old || old.content !== f.content.marker) throw new Error(`${relativePath}: a kept file must send the marker it holds`);
        return { kept: { skillId: skill.id, relativePath, content: old.content, contentType: f.contentType ?? old.contentType, sizeBytes: old.sizeBytes } };
      }
      return { relativePath, content: f.content, base: f.base, contentType: f.contentType ?? null };
    });

    const rows: Prisma.SkillFileCreateManyInput[] = [];
    await savingTexts(skill.id, async () => {
      for (const f of checked) {
        if (f.kept) {
          rows.push(f.kept);
          continue;
        }
        const { relativePath, content, base, contentType } = f;
        const put = await storeText(actor, "skill-file", { orgId: skill.orgId, skillId: skill.id, relativePath }, content, { base });
        const sizeBytes = "plain" in content ? Buffer.byteLength(content.plain, "utf8") : put.facts.chars;
        rows.push({ skillId: skill.id, relativePath, content: put.marker, contentType, sizeBytes });
      }
    });
    const kept = new Set(rows.map((r) => r.relativePath));
    const removed = [...existing.values()].filter((f) => !kept.has(f.relativePath)).flatMap((f) => parseTextMarker(f.content)?.id ?? []);

    await prisma.$transaction([
      prisma.skillFile.deleteMany({ where: { skillId: skill.id } }),
      ...(rows.length > 0
        ? [prisma.skillFile.createMany({ data: rows, skipDuplicates: false })]
        : []),
    ]);
    // The files are saved either way: a refused text stays, and a file put back continues it.
    await deleteTexts({ orgId: skill.orgId, userId: actor.userId }, removed, deleteSignature).catch((err: unknown) => {
      if (!(err instanceof DataPlaneError && err.status === 403)) throw err;
      log.warn(`[skills] ${skill.id}: removed files' texts stay: ${removed.join(", ")} (${err.reason ?? "refused"})`);
    });
  },
};
