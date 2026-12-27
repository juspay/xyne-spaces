import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";

const root = mkdtempSync(path.join(tmpdir(), "claw-run-folders-"));
process.env["XYNE_CLAW_DATA_DIR"] = root;
const m = vi.hoisted(() => ({ marker: vi.fn() }));
vi.mock("../src/storage.js", async (original) => ({ ...(await original<object>()), gcsDownloadResultMarker: m.marker }));

const { createWorkspace, releaseWorkspace, sweepWorkspaces, workspacePath } = await import("../src/workspace.js");
const { sessionSkillsDir, writeSessionSkills, deleteSessionSkills, sweepSessionSkills } = await import("../src/session-skills.js");
const { sessionDir } = await import("../src/session-store.js");
const { isSafeDerivedId, isSafeObjectKey } = await import("../src/safe-id.js");
const { distinctRunToken } = await import("../src/debug/index.js");
const { finishedResult, markerRun } = await import("../src/result-marker.js");
const { readinessReply } = await import("../src/readiness.js");
const { internalRunPayloadSchema } = await import("../src/routes/schema/run.js");

beforeEach(() => m.marker.mockReset());
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("a one-off run's workspace goes with the last run that holds it; a conversation's stays", async () => {
  const dir = await createWorkspace("run-1");
  await createWorkspace("run-1");
  writeFileSync(path.join(dir, "file.txt"), "x");
  await releaseWorkspace("run-1", { oneOff: true });
  expect(existsSync(path.join(dir, "file.txt"))).toBe(true);
  await releaseWorkspace("run-1", { oneOff: true });
  expect(existsSync(dir)).toBe(false);

  const kept = await createWorkspace("conv_agent");
  writeFileSync(path.join(kept, "file.txt"), "x");
  await releaseWorkspace("conv_agent", { oneOff: false });
  expect(existsSync(path.join(kept, "file.txt"))).toBe(true);

  writeFileSync(path.join(root, "x"), "outside");
  await expect(releaseWorkspace("../x", { oneOff: true })).resolves.toBeUndefined();
  expect(existsSync(path.join(root, "x"))).toBe(true);
});

it("a run that starts while the last one's workspace is being deleted has its own", async () => {
  await createWorkspace("run-2");
  writeFileSync(path.join(workspacePath("run-2"), "old.txt"), "x");
  const deleting = releaseWorkspace("run-2", { oneOff: true });
  const dir = await createWorkspace("run-2");
  expect(existsSync(path.join(dir, "old.txt"))).toBe(false);
  writeFileSync(path.join(dir, "file.txt"), "x");
  await deleting;
  expect(existsSync(path.join(dir, "file.txt"))).toBe(true);
  await releaseWorkspace("run-2", { oneOff: true });
});

it("the sweep deletes workspaces no run holds or has used for a while", async () => {
  const ago = (dir: string, hours: number) => {
    const at = new Date(Date.now() - hours * 3_600_000);
    utimesSync(dir, at, at);
  };
  const held = await createWorkspace("held");
  const [left, recent, reused] = ["left", "recent", "reused"].map(workspacePath) as [string, string, string];
  for (const dir of [left, recent, reused]) mkdirSync(dir, { recursive: true });
  for (const dir of [held, left, reused]) ago(dir, 7);
  await createWorkspace("reused");
  await releaseWorkspace("reused", { oneOff: false });
  await sweepWorkspaces(6 * 3_600_000);
  expect([held, left, recent, reused].map((dir) => existsSync(dir))).toEqual([true, false, true, true]);
  await releaseWorkspace("held", { oneOff: true });
});

it("the sweep deletes skills dirs older than a day, by when a run last wrote them", async () => {
  const [old, recent] = [await writeSessionSkills("old", [{ name: "Foo", content: "x" }]), await writeSessionSkills("recent", [{ name: "Foo", content: "x" }])];
  const at = new Date(Date.now() - 25 * 3_600_000);
  for (const dir of [old!, recent!]) utimesSync(dir, at, at);
  await writeSessionSkills("recent", [{ name: "Foo", content: "x" }]);
  await sweepSessionSkills();
  expect([existsSync(old!), existsSync(recent!)]).toEqual([false, true]);
  expect(readdirSync(path.dirname(old!)).filter((name) => name.startsWith("old"))).toEqual([]);
});

it("a called agent's id is a short folder name of its own", () => {
  expect(distinctRunToken("toolu_01Ab-c")).toBe("toolu_01Ab-c");
  const ids = ["call:a", "call-a", "call.a", `call|${"x".repeat(450)}`, `call|${"x".repeat(451)}`].map(distinctRunToken);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
});

it("a skills scope is one directory under session-skills, for deleting too", async () => {
  mkdirSync(path.join(root, "sessions", "a"), { recursive: true });
  const other = await writeSessionSkills("other", [{ name: "Foo", content: "do foo" }]);
  for (const scope of ["", ".", "..", "s-x-/..", "s-x-/../..", "a/b", "a/../other"]) {
    expect(sessionSkillsDir(scope)).toBeNull();
    await deleteSessionSkills(scope);
  }
  expect([existsSync(other!), existsSync(path.join(root, "sessions", "a"))]).toEqual([true, true]);
});

it("session and workspace names are one directory", () => {
  for (const name of ["../x", "a/b", "..", ".", "", "a/../b", "/a", "a\\b", "a b", "a\n", "a\0", "é"]) {
    expect(() => sessionDir(name)).toThrow();
    expect(() => workspacePath(name)).toThrow();
  }
  for (const name of ["chat-1_agent", "chat-1__branch__m-2_agent", "chat-1.stale-17", "a..b"]) {
    expect(path.relative(path.join(root, "sessions"), sessionDir(name))).toBe(name);
  }
});

it("derived ids and idempotency keys keep the forms claw-auth sends", () => {
  const conversation = `chat-${crypto.randomUUID()}`;
  for (const id of [`${conversation}__branch__${crypto.randomUUID()}`, `${conversation}__build__${crypto.randomUUID()}`, `${conversation}-eval-t.1`, `${conversation}-eval-${"a".repeat(150)}`]) {
    expect(isSafeDerivedId(id)).toBe(true);
  }
  for (const id of ["../../x", "a/b", "..", "", "a".repeat(256)]) expect(isSafeDerivedId(id)).toBe(false);
  // Names of the copies the session store puts aside.
  for (const aside of ["stale", "restore", "pvc", "resealing", "tmp"]) expect(isSafeDerivedId(`c.${aside}-1`)).toBe(false);
  for (const key of ["slash:T1:C1:1.2", "whatsapp:acc:wamid.a/b+c==", "whatsapp:acc:a//b/", "u0-goal", crypto.randomUUID()]) expect(isSafeObjectKey(key)).toBe(true);
  for (const key of ["../x", "a/../b", "/a", "a\\b", "a\nb", "", "x".repeat(513)]) expect(isSafeObjectKey(key)).toBe(false);
  const body = { userId: "u1", task: "x", sessionId: "s1", sessionToken: "t" };
  expect(internalRunPayloadSchema.safeParse({ ...body, piSessionConversationId: `${conversation}__branch__m1` }).success).toBe(true);
  expect(internalRunPayloadSchema.safeParse({ ...body, piSessionConversationId: "../../x" }).success).toBe(false);
});

it("a result marker is read by its own run only", async () => {
  const run = { userId: "u1", conversationId: "c1", agentSlug: "a1" };
  const stored = (marker: object) => m.marker.mockResolvedValue(Buffer.from(JSON.stringify({ status: "completed", ...marker })));
  stored(markerRun(run));
  expect(await finishedResult("k", run)).toMatchObject({ status: "completed" });
  for (const field of ["userId", "conversationId", "agentSlug"]) expect(await finishedResult("k", { ...run, [field]: "other" })).toBeNull();
  stored({ ...run, agentSlug: null });
  expect(await finishedResult("k", run)).toBeNull();
  expect(await finishedResult("k", { userId: " u1 ", conversationId: "c1" })).not.toBeNull();
  // A run without a conversation or agent says so, and no other run takes its marker.
  expect(markerRun({ userId: "u1" })).toEqual({ userId: "u1", conversationId: null, agentSlug: null });
  stored(markerRun({ userId: "u1" }));
  expect(await finishedResult("k", { userId: "u1" })).not.toBeNull();
  expect(await finishedResult("k", run)).toBeNull();
  // One written before the marker named its run.
  stored({});
  expect(await finishedResult("k", run)).not.toBeNull();
  m.marker.mockResolvedValue(null);
  expect(await finishedResult("k", run)).toBeNull();
});

it("readiness says only whether the pod takes runs and how many it has", () => {
  expect(readinessReply(false, 2)).toEqual({ status: 200, body: { status: "ready", service: "xyne-claw", activeRuns: 2 } });
  expect(readinessReply(true, 1)).toEqual({ status: 503, body: { status: "draining", service: "xyne-claw", activeRuns: 1 } });
});
