import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ marker: vi.fn() }));
vi.mock("../src/storage.js", () => ({ gcsDownloadResultMarker: m.marker }));

const { finishedResult, markerRun } = await import("../src/result-marker.js");
const { isSafeObjectKey } = await import("../src/safe-id.js");
const { readinessReply } = await import("../src/readiness.js");

beforeEach(() => m.marker.mockReset());

it("a result marker is read by its own run only", async () => {
  const run = { userId: "u1", conversationId: "c1", agentSlug: "a1" };
  const stored = (marker: object) => m.marker.mockResolvedValue(Buffer.from(JSON.stringify({ status: "completed", ...marker })));
  stored(markerRun(run));
  expect(await finishedResult("k", run)).toMatchObject({ status: "completed" });
  for (const field of ["userId", "conversationId", "agentSlug"]) expect(await finishedResult("k", { ...run, [field]: "other" })).toBeNull();
  stored({ ...run, agentSlug: null });
  expect(await finishedResult("k", run)).toBeNull();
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

it("a marker's key keeps the forms claw-auth sends and stays one object's name", async () => {
  for (const key of ["slash:T1:C1:1.2", "whatsapp:acc:wamid.a/b+c==", "whatsapp:acc:a//b/", "u0-goal", crypto.randomUUID()]) expect(isSafeObjectKey(key)).toBe(true);
  for (const key of ["../x", "a/../b", "/a", "a\\b", "a\nb", "", "x".repeat(513)]) {
    expect(isSafeObjectKey(key)).toBe(false);
    expect(await finishedResult(key, { userId: "u1" })).toBeNull();
  }
  expect(m.marker).not.toHaveBeenCalled();
});

it("readiness says only whether the pod takes runs and how many it has", () => {
  expect(readinessReply(false, 2)).toEqual({ status: 200, body: { status: "ready", service: "xyne-claw", activeRuns: 2 } });
  expect(readinessReply(true, 1)).toEqual({ status: 503, body: { status: "draining", service: "xyne-claw", activeRuns: 1 } });
});
