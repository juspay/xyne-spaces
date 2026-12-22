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
});
