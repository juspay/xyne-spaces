import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Skill } from "@earendil-works/pi-coding-agent";
import { createReadSkillTool } from "../src/read-skill-tool.js";

let base = "";
let skill: Skill;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "skills-"));
  const dir = join(base, "deploy-helper");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "# Deploy helper\nRun scripts/run.py");
  writeFileSync(join(dir, "scripts", "run.py"), "print('hi')");
  writeFileSync(join(dir, "form.pdf"), Buffer.from([0x25, 0x50, 0x00, 0x01]));
  writeFileSync(join(base, "secret.txt"), "outside");
  symlinkSync(join(base, "secret.txt"), join(dir, "link.txt"));
  skill = { name: "deploy-helper", description: "Deploys things", filePath: join(dir, "SKILL.md"), baseDir: dir, sourceInfo: {} as never, disableModelInvocation: false };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const run = async (params: { name: string; file?: string }) => {
  const out = await (await createReadSkillTool([skill], [base])).execute("t", params as never, undefined, undefined, undefined as never);
  return (out.content[0] as { text: string }).text;
};

describe("read_skill", () => {
  it("lists the skills in its description and reads SKILL.md by name, with the skill's files", async () => {
    expect((await createReadSkillTool([skill], [base])).description).toContain("- deploy-helper: Deploys things");
    const text = await run({ name: "deploy-helper" });
    expect(text).toContain("# Deploy helper");
    expect(text).toContain("scripts/run.py");
  });

  it("reads a file inside the skill, and nothing outside it", async () => {
    expect(await run({ name: "deploy-helper", file: "scripts/run.py" })).toBe("print('hi')");
    expect(await run({ name: "deploy-helper", file: "../secret.txt" })).toContain('No file "../secret.txt"');
    expect(await run({ name: "deploy-helper", file: "link.txt" })).toContain('No file "link.txt"');
    expect(await run({ name: "deploy-helper", file: "/etc/passwd" })).toContain("No file");
    expect(await run({ name: "deploy-helper", file: "form.pdf" })).toContain("binary file");
  });

  it("ignores a skill whose directory isn't under claw's skill roots", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "elsewhere-"));
    try {
      const tool = await createReadSkillTool([skill], [elsewhere]);
      expect(tool.description).toContain("No skills are available.");
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("knows only the skills it was given", async () => {
    expect(await run({ name: "other" })).toContain('No skill named "other"');
    skill.disableModelInvocation = true;
    expect(await run({ name: "deploy-helper" })).toContain("No skill named");
  });
});
