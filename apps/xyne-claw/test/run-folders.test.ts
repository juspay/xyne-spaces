import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "claw-run-folders-"));
process.env["XYNE_CLAW_DATA_DIR"] = root;
const { createWorkspace, deleteIdleWorkspace, releaseWorkspace, sweepRunFolders, workspacePath } = await import("../src/workspace.js");
const { sessionSkillsDir, writeSessionSkills } = await import("../src/session-skills.js");
afterAll(() => rmSync(root, { recursive: true, force: true }));

const file = (dir: string) => path.join(dir, "file.txt");
const age = (dir: string, hours: number) => {
  const at = new Date(Date.now() - hours * 3_600_000);
  utimesSync(dir, at, at);
};

it("a run without a conversation takes its workspace along, once no run holds it", async () => {
  const dir = await createWorkspace("run-1");
  await createWorkspace("run-1");
  writeFileSync(file(dir), "x");
  await releaseWorkspace("run-1", { oneOff: true });
  expect(existsSync(file(dir))).toBe(true);
  await releaseWorkspace("run-1", { oneOff: true });
  expect(existsSync(dir)).toBe(false);
});

it("a run that starts while the last one's workspace is being deleted has its own", async () => {
  writeFileSync(file(await createWorkspace("run-2")), "old");
  const deleting = releaseWorkspace("run-2", { oneOff: true });
  const dir = await createWorkspace("run-2");
  expect(existsSync(file(dir))).toBe(false);
  writeFileSync(file(dir), "new");
  await deleting;
  expect(existsSync(file(dir))).toBe(true);
  await releaseWorkspace("run-2", { oneOff: true });
});

it("a run keeps its workspace however long it takes, also when another turn of the chat ends meanwhile", async () => {
  const dir = await createWorkspace("long_agent");
  writeFileSync(file(dir), "x");
  await createWorkspace("long_agent");
  await releaseWorkspace("long_agent", { oneOff: false });
  age(dir, 500);
  await sweepRunFolders();
  await deleteIdleWorkspace("long_agent");
  expect(existsSync(file(dir))).toBe(true);
  // Its age counts from the run's end.
  await releaseWorkspace("long_agent", { oneOff: false });
  await sweepRunFolders();
  expect(existsSync(file(dir))).toBe(true);
});

it("a conversation's workspace outlasts a day's wait for an approval, and its next turn finds its files", async () => {
  const dir = await createWorkspace("waiting_agent");
  writeFileSync(file(dir), "x");
  await releaseWorkspace("waiting_agent", { oneOff: false });
  age(dir, 25);
  await sweepRunFolders();
  expect(existsSync(file(await createWorkspace("waiting_agent")))).toBe(true);
  await releaseWorkspace("waiting_agent", { oneOff: false });
  age(dir, 30); // idle anew since that turn
  await sweepRunFolders();
  expect(existsSync(file(dir))).toBe(true);
});

it("a workspace's age counts from its last run's start when that run never released it", async () => {
  const dir = await createWorkspace("crashed_agent");
  await releaseWorkspace("crashed_agent", { oneOff: false });
  age(dir, 47);
  await createWorkspace("crashed_agent");
  expect(Date.now() - statSync(dir).mtimeMs).toBeLessThan(60_000);
  await releaseWorkspace("crashed_agent", { oneOff: false });
});

it("an idle workspace goes: after two days, or when its conversation is cleared", async () => {
  const [old, cleared] = [await createWorkspace("old_agent"), await createWorkspace("cleared_agent")];
  for (const key of ["old_agent", "cleared_agent"]) await releaseWorkspace(key, { oneOff: false });
  age(old, 49);
  mkdirSync(path.join(root, "workspaces", ".gone-1"));
  await sweepRunFolders();
  await deleteIdleWorkspace("cleared_agent");
  await deleteIdleWorkspace("never-made");
  expect([existsSync(old), existsSync(cleared)]).toEqual([false, false]);
  expect(readdirSync(path.join(root, "workspaces")).filter((n) => n.startsWith(".gone-"))).toEqual([]);
});

it("skills a stopped run left go after two days, by when a run last wrote them", async () => {
  const skills = [{ name: "Foo", content: "x" }];
  for (const scope of ["left", "again"]) age((await writeSessionSkills(scope, skills))!, 49);
  await writeSessionSkills("again", skills);
  await sweepRunFolders();
  expect(["left", "again"].map((scope) => existsSync(sessionSkillsDir(scope)!))).toEqual([false, true]);
});

it("a workspace is one folder right under its root", async () => {
  for (const key of ["", ".", "..", "../x", "a/b", "a\\b", "a\0b"]) expect(() => workspacePath(key), key).toThrow("not a workspace's name");
  writeFileSync(path.join(root, "x"), "outside");
  await releaseWorkspace("../x", { oneOff: true });
  expect(existsSync(path.join(root, "x"))).toBe(true);
});
