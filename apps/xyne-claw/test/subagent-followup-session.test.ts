/** Where a subagent's follow-up session is kept, and when a follow-up is a resumed one. */
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
const root = mkdtempSync(path.join(tmpdir(), "claw-followup-"));
process.env["XYNE_CLAW_DATA_DIR"] = root;
process.env["GCS_BUCKET_NAME"] = "";
const opened = vi.hoisted(() => [] as Array<{ dir: string; resume: boolean }>);
vi.mock("../src/sealed-session.js", async (original) => {
  const real = await original<typeof import("../src/sealed-session.js")>();
  return {
    ...real,
    openSealedSession: async (_cwd: string, dir: string, resume: boolean) => {
      opened.push({ dir, resume });
      throw new Error("stop here"); // before any model call
    },
  };
});
const run = { runId: "r", sessionId: "s", handle: "h", baseUrl: "http://127.0.0.1:1", platformCredentialRef: "ref", facts: new Map() };
vi.mock("../src/data-plane.js", async (original) => ({ ...(await original<object>()), requireRun: () => run }));
const { buildSubagentTools } = await import("../src/subagent-tools.js");
const { newTranscriptPath, writeSealedLines } = await import("../src/sealed-session.js");
const { sessionDir } = await import("../src/session-store.js");

beforeEach(() => {
  opened.length = 0;
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("no network"))));
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => rmSync(root, { recursive: true, force: true }));

const search = { name: "Xyne_Spaces__spaces-search", description: "", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [], details: {} }) };
async function ask(sessionKey: () => string | undefined, params: Record<string, unknown>, parentSessionId?: string): Promise<void> {
  const { subagentTools } = buildSubagentTools(
    [{ serverType: "xyne-spaces", serverName: "Xyne_Spaces", tools: [search], writeTools: [] } as never],
    undefined,
    undefined,
    undefined,
    undefined,
    { parentWorkingDir: root, parentMeta: { conversationId: "conv", agentSlug: "helper" }, sessionKey, parentSessionId } as never,
  );
  const tool = subagentTools.find((t) => t.name === "spaces")!;
  const text = Object.keys((tool.parameters as { properties: Record<string, unknown> }).properties).find((name) => !["session_id", "run_in_background"].includes(name))!;
  await tool.execute("call-1", { [text]: "who?", ...params } as never, undefined as never, undefined as never, undefined as never);
}

it("is kept in the session of the run that calls it, named when the call begins", async () => {
  let key: string | undefined;
  const asked = () => key;
  key = "a2a_1_other";
  await ask(asked, {});
  key = "conv__branch__1_helper";
  await ask(asked, {});
  expect(opened.map((o) => path.dirname(o.dir))).toEqual(["a2a_1_other", "conv__branch__1_helper"].map((k) => path.join(sessionDir(k), "subagents", "spaces")));
  expect(existsSync(sessionDir("conv"))).toBe(false);
});

it("is resumed while its transcript is there, and starts anew once that was cleared", async () => {
  const dir = path.join(sessionDir("conv_helper"), "subagents", "spaces", "h1");
  await ask(() => "conv_helper", { session_id: "h1" });
  await writeSealedLines(newTranscriptPath(dir, "s1"), [{ meta: { i: "0", t: "session" }, sealed: "x" }]);
  await ask(() => "conv_helper", { session_id: "h1" });
  expect(readdirSync(dir)).toHaveLength(1);
  expect(opened).toEqual([{ dir, resume: false }, { dir, resume: true }]);
});

it("is shared between equal questions of one session only", async () => {
  await Promise.all(["conv_a", "conv_a", "a2a_2_b"].map((key) => ask(() => key, {}, "run-1")));
  expect(opened.map((o) => path.dirname(o.dir)).sort()).toEqual(["a2a_2_b", "conv_a"].map((key) => path.join(sessionDir(key), "subagents", "spaces")));
});
