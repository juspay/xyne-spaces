import { test, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const T = (n: number) => `t_${String(n).padStart(24, "0")}`;
// The data plane's /v1/texts/blob: the run may open T(1) (a script) and T(2) (a PDF stored as base64), not T(3).
const blobs = new Map([[T(1), "echo hi\n"], [T(2), Buffer.from("%PDF-1.4 bytes").toString("base64")]]);
vi.mock("../src/data-plane.js", () => ({
  currentDataPlaneRun: () => ({ runId: "run_1" }),
  skillFileBytes: async (_run: unknown, id: string) => {
    const text = blobs.get(id);
    if (text === undefined) throw new Error("data plane /v1/texts/blob: 403 text-not-allowed");
    return Buffer.from(text, "utf8");
  },
}));

let dataDir: string;
beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "skills-"));
  process.env["XYNE_CLAW_DATA_DIR"] = dataDir; // config reads this at module load
});
afterAll(async () => { await rm(dataDir, { recursive: true, force: true }); });

test("writeSessionSkills materializes a scope dir; deleteSessionSkills removes it", async () => {
  const { writeSessionSkills, deleteSessionSkills } = await import("../src/session-skills.js");
  const dir = await writeSessionSkills("scope-1", [{ name: "Foo", content: "do foo" }]);
  expect(dir).toBeTruthy();
  expect(existsSync(dir!)).toBe(true);

  await deleteSessionSkills("scope-1");
  expect(existsSync(dir!)).toBe(false);
});

test("deleteSessionSkills on a missing/empty scope is a safe no-op", async () => {
  const { deleteSessionSkills } = await import("../src/session-skills.js");
  await expect(deleteSessionSkills("does-not-exist")).resolves.toBeUndefined();
  await expect(deleteSessionSkills("")).resolves.toBeUndefined();
});

test("writeSessionSkills refuses a scope that would leave session-skills/", async () => {
  const { writeSessionSkills } = await import("../src/session-skills.js");
  for (const scope of ["../escape", "a/b", "..", "/abs"]) {
    expect(await writeSessionSkills(scope, [{ name: "Foo", content: "do foo" }])).toBeNull();
  }
  expect(existsSync(join(dataDir, "escape"))).toBe(false);
});

test("a skills scope is one directory under session-skills, for deleting too", async () => {
  const { sessionSkillsDir, writeSessionSkills, deleteSessionSkills } = await import("../src/session-skills.js");
  const session = join(dataDir, "sessions", "a");
  await mkdir(session, { recursive: true });
  const other = await writeSessionSkills("other", [{ name: "Foo", content: "do foo" }]);
  for (const scope of ["", ".", "..", "s-x-/..", "s-x-/../..", "a/b", "a/../other"]) {
    expect(sessionSkillsDir(scope)).toBeNull();
    await deleteSessionSkills(scope);
  }
  expect([existsSync(other!), existsSync(session)]).toEqual([true, true]);
});

test("a called agent's id is a short folder name of its own", async () => {
  const { distinctRunToken } = await import("../src/debug/index.js");
  expect(distinctRunToken("toolu_01Ab-c")).toBe("toolu_01Ab-c");
  const ids = ["call:a", "call-a", "call.a", `call|${"x".repeat(450)}`, `call|${"x".repeat(451)}`].map(distinctRunToken);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
});

test("a file without a usable path is skipped and the files after it are still written", async () => {
  const { writeSessionSkills } = await import("../src/session-skills.js");
  const { logger } = await import("xyne-claw-shared");
  const write = vi.spyOn(logger, "write").mockReturnValue(true);
  const dir = await writeSessionSkills("scope-bad-path", [{
    name: "Foo", content: "do foo",
    files: [
      { relativePath: undefined as unknown as string, content: "a", contentType: "text/plain" },
      { relativePath: "../zebra.txt", content: "b", contentType: "text/plain" },
      { relativePath: "good.txt", content: "c", contentType: "text/plain" },
    ],
  }]);
  expect(await readFile(join(dir!, "foo", "good.txt"), "utf8")).toBe("c");
  expect(write).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(write.mock.calls)).not.toContain("zebra");
  write.mockRestore();
});

test("a stored skill: SKILL.md takes its frontmatter from the row and keeps the body's marker; its files come from the data plane", async () => {
  const { writeSessionSkills } = await import("../src/session-skills.js");
  const body = `⟦text:${T(9)}⟧`;
  const dir = await writeSessionSkills("scope-sealed", [{
    slug: "deploy", name: "Deploy", description: "Ships: carefully", content: body,
    files: [
      { relativePath: "run.sh", content: `⟦text:${T(1)}⟧`, contentType: "text/x-sh" },
      { relativePath: "form.pdf", content: `⟦text:${T(2)}⟧`, contentType: "application/pdf" },
      { relativePath: "secret.md", content: `⟦text:${T(3)}⟧`, contentType: "text/markdown" },
      { relativePath: "legacy.txt", content: "plain as before", contentType: "text/plain" },
    ],
  }]);
  expect(await readFile(join(dir!, "deploy", "SKILL.md"), "utf8")).toBe(`---\nname: deploy\ndescription: "Ships: carefully"\n---\n\n${body}`);
  expect(await readFile(join(dir!, "deploy", "run.sh"), "utf8")).toBe("echo hi\n");
  expect((await readFile(join(dir!, "deploy", "form.pdf"))).toString()).toBe("%PDF-1.4 bytes");
  // A file the run may not open is left out; the skill still loads.
  expect(existsSync(join(dir!, "deploy", "secret.md"))).toBe(false);
  expect(await readFile(join(dir!, "deploy", "legacy.txt"), "utf8")).toBe("plain as before");
});

