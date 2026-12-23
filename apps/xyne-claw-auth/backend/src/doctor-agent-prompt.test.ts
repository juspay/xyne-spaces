import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// The doctor agent's prompt as seeded, and its copy beside it
const seeded = readFileSync(resolve(here, "../prisma/seed.ts"), "utf8");
const copy = readFileSync(resolve(here, "../doctor-agent-prompt.md"), "utf8");

describe("the doctor agent's prompt", () => {
  it.each([
    ["seed.ts", seeded],
    ["doctor-agent-prompt.md", copy],
  ])("%s names its branch claw/<short-name>, with no tag", (_file, text) => {
    expect(text).toContain("Branch: claw/<short-name>");
    expect(text).not.toContain("claw/<tag>");
    expect(text).not.toContain("claw/<branch-name>");
  });

  it.each([
    ["seed.ts", seeded],
    ["doctor-agent-prompt.md", copy],
  ])("%s: a branch the user names is only the base, the fix goes on claw/<short-name>", (_file, text) => {
    expect(text).toContain("only as the base of your fix");
    expect(text).toContain("git checkout -B claw/<short-name> FETCH_HEAD");
    expect(text).not.toContain("Do NOT create a new branch");
    expect(text).not.toContain("git checkout <branch>`");
    expect(text).toContain("HEAD is your claw/<short-name> branch");
  });

  it.each([
    ["seed.ts", seeded],
    ["doctor-agent-prompt.md", copy],
  ])("%s: on a built-in profile (fetch only) it shows the diff, pushes nothing and opens no PR", (_file, text) => {
    expect(text).toContain("**Built-in sandbox profile (fetch only):**");
    expect(text).toContain("do NOT push and skip STEP 9: show the user the diff");
    expect(text).toContain("open no PR");
    expect(text).toContain("Only when the push in STEP 8 went through.");
  });
});
