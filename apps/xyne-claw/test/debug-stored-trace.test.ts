/** What a run's stored trace holds: its ids, counts and error classes, on disk and in the bucket. */
import { mkdtempSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ uploads: [] as Array<{ name: string; data: Buffer }>, authStorage: vi.fn() }));
vi.hoisted(() => {
  process.env["XYNE_CLAW_DATA_DIR"] = `${process.env["TMPDIR"] ?? "/tmp"}/claw-trace-${process.pid}`;
});
vi.mock("../src/storage.js", async (original) => ({
  ...(await original<typeof import("../src/storage.js")>()),
  gcsUploadDebugRunWithRetries: async (key: string, name: string, data: Buffer) => m.uploads.push({ name: `${key}/${name}`, data }) > 0,
  gcsUploadDebugObject: async (name: string, data: Buffer) => m.uploads.push({ name, data }) > 0,
  gcsPutDebugIndex: async () => true,
}));
vi.mock("@earendil-works/pi-coding-agent", async (original) => ({
  ...(await original<typeof import("@earendil-works/pi-coding-agent")>()),
  AuthStorage: { create: m.authStorage },
}));

import { BlobIndex, RunStore, packRun, readRun, toV1Snapshot, unpackRun, type RunHeader } from "../src/debug/index.js";
import { storedEvent } from "../src/debug/stored.js";
import { subagentFromChildRun } from "../src/routes/debug.js";
import { salvageDebugRuns } from "../src/session-store.js";
import { buildSubagentTools } from "../src/subagent-tools.js";

const PRIVATE = ["pay Asha 4200", "earlier chat", "Asha Rao", "asha@example.com"];
const REASON = `429 rate limit for "${PRIVATE[0]}"`;
const IDS = { runId: "1700000000000-r1", storeKey: "conv1_ask-ai", conversationId: "conv1_ask-ai", sessionId: "s1", agentSlug: "ask-ai", userId: "u1" };
/** A header as an earlier version wrote it. */
const oldHeader = {
  schemaVersion: 2,
  ...IDS,
  userName: PRIVATE[2],
  userEmail: PRIVATE[3],
  captureLevel: "off",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  status: "completed",
  task: PRIVATE[0],
  question: PRIVATE[0],
  context: PRIVATE[1],
  counts: { events: 1, blobs: 0, messages: 0, toolCalls: 0 },
  tokenUsage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  latency: { totalMs: 9, llmDecodeMs: 0, llmWaitMs: 0, llmTotalMs: 0, llmTurns: 1, llmRetries: 1, toolMs: 0, lastRetryReason: REASON },
} as RunHeader;
const oldEvent = { seq: 1, at: "2026-01-01T00:00:01.000Z", kind: "session_end", data: { latency: { totalMs: 9, lastRetryReason: REASON } } };

const root = mkdtempSync(path.join(tmpdir(), "trace-"));
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(process.env["XYNE_CLAW_DATA_DIR"]!, { recursive: true, force: true });
});
beforeEach(() => {
  m.uploads.length = 0;
  m.authStorage.mockReset();
});

function expectNoTexts(text: string): void {
  for (const t of PRIVATE) expect(text).not.toContain(t);
}

describe("a stored trace", () => {
  it("keeps ids and an error's class, on disk, packed and as a snapshot", async () => {
    const store = await RunStore.open({ storeKey: IDS.storeKey, runId: IDS.runId, captureLevel: "off", dataDir: root });
    store.writeHeader(oldHeader);
    store.appendEvent(oldEvent);
    await store.flush();
    const packed = gunzipSync((await packRun(store.runDir))!).toString();
    const snapshot = toV1Snapshot((await readRun(store.runDir))!);
    for (const text of [await readFile(path.join(store.runDir, "session.json"), "utf8"), await readFile(path.join(store.runDir, "events.jsonl"), "utf8"), packed, JSON.stringify(snapshot)]) {
      expectNoTexts(text);
      expect(text).toContain('"lastRetryReason":"rate-limit"');
    }
    expect(snapshot).toMatchObject({ conversationId: IDS.conversationId, sessionId: "s1", agentSlug: "ask-ai", userId: "u1" });
  });

  it("keeps the class of the error that made a subagent switch models, and another event's own reason", () => {
    const event = (kind: string, reason: string) => storedEvent({ seq: 1, at: "", kind, data: { from: "a", to: "b", reason } });
    expect(event("model_fallback", REASON).data).toEqual({ from: "a", to: "b", reason: "rate-limit" });
    expect(event("mode_switch", "plan_approved").data["reason"]).toBe("plan_approved");
  });

  it("starts with an object that holds no texts", () => {
    const { latency: _latency, ...header } = oldHeader;
    const start = toV1Snapshot({ header: header as RunHeader, events: [], blobs: BlobIndex.empty(), warnings: [] });
    expectNoTexts(JSON.stringify(start));
    expect(start.sessionId).toBe("s1");
  });

  it("is uploaded without texts when a run on disk is an older one", async () => {
    const runDir = path.join(root, "old", "debug", "runs", IDS.runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(runDir, "session.json"), JSON.stringify(oldHeader));
    await writeFile(path.join(runDir, "events.jsonl"), `${JSON.stringify(oldEvent)}\n`);
    expect(await salvageDebugRuns(path.join(root, "old"))).toBe(1);
    expect(m.uploads).toHaveLength(2);
    for (const { name, data } of m.uploads) {
      const text = data[0] === 0x1f ? gunzipSync(data).toString() : data.toString();
      expectNoTexts(text);
      expect(text).toContain('"sessionId":"s1"');
      expect(name).toContain(IDS.storeKey);
    }
  });

  it("holds no question or error text for a subagent", async () => {
    m.authStorage.mockImplementation(() => {
      throw new Error(REASON);
    });
    const lookup = { name: "Xyne_Spaces__spaces-search", description: "", parameters: { type: "object", properties: {} }, execute: vi.fn() } as never;
    const { subagentTools } = buildSubagentTools(
      [{ serverType: "xyne-spaces", serverName: "Xyne_Spaces", tools: [lookup], writeTools: [] }], undefined, undefined, undefined, undefined,
      { parentSessionId: "s1", parentMeta: { userId: "u1", conversationId: "conv1", agentSlug: "ask-ai" } },
      undefined,
      [{ name: "payer", description: "pays", progressLabels: [], systemPrompt: "Pay.", paramName: "question", paramDescription: "What", tools: { direct: ["spaces-search"] }, skills: [] }],
    );
    const payer = subagentTools.find((t) => t.name === "payer")!;
    const result = await payer.execute("call1", { question: PRIVATE[0] }, undefined, undefined, undefined as never);
    expect(JSON.stringify(result)).toContain("429"); // the agent still reads why
    const dir = path.join(process.env["XYNE_CLAW_DATA_DIR"]!, "sessions", "s1", "debug");
    const file = (await readdir(dir)).find((f) => f.startsWith("subagents-"))!;
    const [run] = await readdir(path.join(dir, "runs"));
    const snapshot = await readFile(path.join(dir, file), "utf8");
    expectNoTexts(snapshot);
    expectNoTexts(await readFile(path.join(dir, "runs", run!, "session.json"), "utf8"));
    expect(JSON.parse(snapshot)).toMatchObject({ parentSessionId: "s1", parentToolCallId: "call1", subagentName: "payer", userId: "u1", status: "error", error: "rate-limit" });
  });

  it("is still read when an older object holds the texts", () => {
    const run = unpackRun(gzipSync([{ t: "h", v: { ...oldHeader, parentToolCallId: "call1", subagentName: "payer" } }, { t: "e", v: oldEvent }].map((l) => JSON.stringify(l)).join("\n")))!;
    expect(toV1Snapshot(run)).toMatchObject({ sessionId: "s1", events: [{ kind: "session_end" }] });
    expect(subagentFromChildRun(run.header, {})?.data).toMatchObject({ parentSessionId: "s1", subagentName: "payer" });
  });
});
