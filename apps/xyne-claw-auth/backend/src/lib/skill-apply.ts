import { Prisma } from "@prisma/client";
import { hasAnyMarker } from "xyne-claw-shared/text-refs";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";

const log = createLogger("skill-apply");

/** "agent-tools" is current; "skill" is kept so cards signed before the tool
 *  moved groups still apply. */
export function isCreateSkillAction(serverType: string, tool: string): boolean {
  return serverType === "skill" || (serverType === "agent-tools" && tool === "create-skill");
}

/** `invalid` leaves the card in place — malformed params, so no approval of
 *  them can succeed. `duplicate` is terminal. */
export type SkillApplyOutcome =
  | { status: "created"; id: string; name: string; slug: string; message: string }
  | { status: "invalid"; error: string }
  | { status: "duplicate"; error: string };

/** `userId` is the approver; the caller has already verified it signed the
 *  action, so params are trusted here. */
/**
 * Character scan rather than /[^a-z0-9]+/ + /^-+|-+$/. The name is
 * agent-supplied and that trim backtracks on a long run of separators; this is
 * linear in the input and produces the same slug.
 */
function slugifyName(name: string): string {
  const parts: string[] = [];
  let word = "";
  for (const ch of name.toLowerCase()) {
    if ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")) word += ch;
    else if (word) {
      parts.push(word);
      word = "";
    }
  }
  if (word) parts.push(word);
  return parts.join("-").slice(0, 80);
}

export async function applyCreateSkill(
  params: Record<string, unknown>,
  userId: string,
): Promise<SkillApplyOutcome> {
  const { skillRepository } = await import("../repositories/index.js");
  const name = String(params["name"] ?? "").trim();
  const description = String(params["description"] ?? "").trim();
  const content = String(params["content"] ?? "");
  let slug = String(params["slug"] ?? "").trim().toLowerCase();
  if (!slug) slug = slugifyName(name);

  if (!name || !content.trim() || !slug) {
    return { status: "invalid", error: "Skill name, slug and content are required." };
  }
  if (hasAnyMarker([name, description])) {
    return { status: "invalid", error: "The skill's name and description must be plain text." };
  }
  if (!/^[a-z0-9-]+$/.test(slug) || slug.startsWith("-") || slug.endsWith("-") || slug.includes("--")) {
    return {
      status: "invalid",
      error: "Invalid skill slug (use lowercase letters, digits and single hyphens).",
    };
  }

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  const skillOrgId = user?.orgId;
  if (!skillOrgId) {
    return { status: "invalid", error: "Could not resolve your organization to create the skill." };
  }

  const existing = await skillRepository.findBySlug(slug, skillOrgId);
  if (existing) {
    return { status: "duplicate", error: `A skill with slug "${slug}" already exists.` };
  }

  let created;
  try {
    created = await skillRepository.create({
      slug,
      name,
      description,
      // The approved body is put at the data plane below; the column holds its marker.
      content: "",
      source: "agent-authored",
      scope: "personal",
      owner: { connect: { id: userId } },
      org: { connect: { id: skillOrgId } },
    });
  } catch (err) {
    // Two approvals at once both pass the lookup above; the unique slug stops the second.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { status: "duplicate", error: `A skill with slug "${slug}" already exists.` };
    }
    throw err;
  }
  try {
    await skillRepository.putBody({ orgId: skillOrgId, userId }, created, { plain: content.trim(), reason: "skill-create-approved" });
  } catch (err) {
    await skillRepository.delete(slug, skillOrgId).catch(() => {});
    throw err;
  }
  log.info(`[skill-apply] create-skill approved slug=${slug} owner=${userId} org=${skillOrgId}`);
  return { status: "created", id: created.id, name, slug, message: `Skill "${name}" created.` };
}
