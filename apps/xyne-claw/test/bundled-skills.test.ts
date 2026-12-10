import { describe, expect, it } from "vitest";
import {
  filterBundledSkills,
  parseBundledSkillAllowList,
} from "../src/bundled-skills.js";

const skills = [
  { name: "charts", filePath: "/repo/apps/xyne-claw/skills/charts.md" },
  {
    name: "jenkins-investigation",
    filePath: "/repo/apps/xyne-claw/skills/jenkins-investigation.md",
  },
  {
    name: "jenkins-investigation",
    filePath: "/data/session-skills/s1/jenkins-investigation/SKILL.md",
  },
  {
    name: "design",
    filePath: "/repo/apps/xyne-claw/design-skills/design/SKILL.md",
  },
];

describe("parseBundledSkillAllowList", () => {
  it("keeps every skill when unset or empty", () => {
    expect(parseBundledSkillAllowList(undefined)).toBeNull();
    expect(parseBundledSkillAllowList("  ")).toBeNull();
  });

  it("reads a comma list, trimming blanks", () => {
    expect([
      ...parseBundledSkillAllowList(" charts, ,spaces-citations ")!,
    ]).toEqual(["charts", "spaces-citations"]);
  });
});

describe("filterBundledSkills", () => {
  it("changes nothing without an allow-list", () => {
    expect(filterBundledSkills(skills, null, [])).toEqual(skills);
  });

  it("drops bundled skills off the list but keeps attached ones of any name", () => {
    const kept = filterBundledSkills(skills, new Set(["charts"]), [
      "/data/session-skills",
      "/repo/apps/xyne-claw/design-skills",
    ]);
    expect(kept.map((s) => s.filePath)).toEqual([
      "/repo/apps/xyne-claw/skills/charts.md",
      "/data/session-skills/s1/jenkins-investigation/SKILL.md",
      "/repo/apps/xyne-claw/design-skills/design/SKILL.md",
    ]);
  });

  it("does not treat a sibling folder that shares a prefix as attached", () => {
    const kept = filterBundledSkills(
      [{ name: "x", filePath: "/data/session-skills-evil/x/SKILL.md" }],
      new Set<string>(),
      ["/data/session-skills"],
    );
    expect(kept).toEqual([]);
  });
});
