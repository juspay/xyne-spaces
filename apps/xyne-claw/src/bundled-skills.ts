import { resolve, sep } from "node:path";

// Every agent is given the skills bundled with xyne-claw (apps/xyne-claw/skills,
// found through the agent dir). Some of them are about Xyne's own repos and
// infrastructure, so a client stack lists the ones it keeps:
// CLAW_BUNDLED_SKILLS=charts,spaces-citations,… Unset keeps every bundled skill.
// Skills attached to an agent (session skills) are never filtered.

/** The allow-list, or null when every bundled skill is kept. */
export function parseBundledSkillAllowList(
  raw: string | undefined,
): ReadonlySet<string> | null {
  if (raw === undefined || raw.trim() === "") return null;
  return new Set(
    raw
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
}

interface LoadedSkill {
  name: string;
  filePath?: string;
}

function isUnder(path: string, root: string): boolean {
  const base = resolve(root);
  const target = resolve(path);
  return target === base || target.startsWith(base + sep);
}

/** Keeps every skill under `attachedRoots`, and only allow-listed ones elsewhere. */
export function filterBundledSkills<T extends LoadedSkill>(
  skills: readonly T[],
  allowList: ReadonlySet<string> | null,
  attachedRoots: readonly string[],
): T[] {
  if (!allowList) return [...skills];
  return skills.filter(
    (skill) =>
      (typeof skill.filePath === "string" &&
        attachedRoots.some((root) => isUnder(skill.filePath!, root))) ||
      allowList.has(skill.name),
  );
}
