import { afterEach, beforeEach, expect, test, vi } from "vitest";

const litellm = vi.fn();
vi.mock("@xyne/litellm-client", async (original) => ({ ...(await original<typeof import("@xyne/litellm-client")>()), fetchLiteLLMWithRetry: litellm }));
const gateway = vi.fn();
const download = vi.fn();
vi.mock("../src/safe-fetch.js", async (original) => ({ ...(await original<typeof import("../src/safe-fetch.js")>()), internalFetch: gateway, safeFetch: download }));
vi.mock("xyne-claw-shared", async (original) => ({ ...(await original<typeof import("xyne-claw-shared")>()), getMemoryProvider: () => ({ listMemories: async () => ({ memories: [] }) }) }));
vi.hoisted(() => {
  for (const name of ["LITELLM_API_KEY", "XOR_API_KEY"]) process.env[name] = "test";
  process.env["XOR_URL"] = "https://xor.test/v1/decide";
});

const { logger } = await import("../src/logger.js");
const { createCommandGuard } = await import("../src/command-guard.js");
const { distillSession } = await import("../src/curator.js");
const { judgeGoalProgress, judgeGoalProgressLlm } = await import("../src/goal-judge.js");
const { handleRunControlMessage } = await import("../src/run-control.js");
const { buildSuggestConnectorsTool } = await import("../src/suggest-connectors.js");
const { buildSuggestProvidersTool } = await import("../src/suggest-providers.js");
const { buildDescribeAgentTool } = await import("../src/describe-agent.js");
const { buildProposeAgentTool } = await import("../src/propose-agent.js");
const { buildMemoryFileTools } = await import("../src/memory-file-tools.js");
const { fetchAgentPromptFiles } = await import("../src/twin-persona.js");
const { xor } = await import("../src/xor.js");
const { distillUserMemory } = await import("../src/user-memory-curator.js");
const { attachmentsRouter } = await import("../src/routes/attachments.js");
const { failureCause, runRouter } = await import("../src/routes/run.js");

const { ProviderTerminalError } = await import("../src/agent.js");

const written: unknown[] = [];
const SPLAT = Symbol.for("splat");
/** What was logged, with the arguments after the message; an error as its stack. */
const lines = () => JSON.stringify(written.map((w) => [w, (w as Record<symbol, unknown>)[SPLAT]]), (_key, v: unknown) => (v instanceof Error ? v.stack : v));

beforeEach(() => {
  written.length = 0;
  vi.spyOn(logger, "write").mockImplementation((line: unknown) => (written.push(line), true));
});
afterEach(() => {
  vi.restoreAllMocks();
  litellm.mockReset();
  gateway.mockReset();
  download.mockReset();
});

const reply = (message: unknown) => Response.json({ choices: [{ message }] });
const args = (name: string, text: string) => ({ tool_calls: [{ function: { name, arguments: text } }] });

test("a blocked command is logged by its rule and length", async () => {
  const context = { toolCall: { name: "bash" }, args: { command: "rm -rf /zebra" } } as unknown as Parameters<ReturnType<typeof createCommandGuard>>[0];
  await expect(createCommandGuard()(context)).resolves.toMatchObject({ block: true });
  expect(lines()).toContain("(rm -rf): chars=13");
  expect(lines()).not.toContain("zebra");
});

test("an unreadable control message is logged by its length", () => {
  expect(handleRunControlMessage("zebra")).toBe("invalid");
  expect(lines()).toContain("chars=5");
  expect(lines()).not.toContain("zebra");
});

const goal = { condition: "c", lastTurnOutput: "o", turnCount: 1, maxTurns: 2 } as Parameters<typeof judgeGoalProgressLlm>[0];

test("the goal judge logs the gateway's error code", async () => {
  gateway.mockResolvedValue(Response.json({ error: { code: "context_length_exceeded", message: "zebra" } }, { status: 400 }));
  await expect(judgeGoalProgressLlm(goal)).resolves.toEqual({ done: false, reason: "judge_unavailable" });
  expect(lines()).toContain("400: context_length_exceeded");
  expect(lines()).not.toContain("zebra");
});

test("the goal judge logs its verdict without the model's reason", async () => {
  gateway.mockImplementation(async () => reply(args("decide", JSON.stringify({ done: false, reason: "a zebra is missing" }))));
  const decision = await judgeGoalProgress(goal);
  expect(decision).toMatchObject({ done: false, reason: "a zebra is missing" });
  expect(lines()).toContain("action=continue");
  expect(lines()).not.toContain("zebra");
});

test("the goal judge logs a malformed decision as a parse error", async () => {
  gateway.mockResolvedValue(reply(args("decide", "zebra")));
  await expect(judgeGoalProgressLlm(goal)).resolves.toEqual({ done: false, reason: "judge_unavailable" });
  expect(lines()).toContain("SyntaxError");
  expect(lines()).not.toContain("zebra");
});

test.each([
  ["a reply without a tool call", () => reply({ content: "a zebra" }), "chars=7"],
  ["malformed arguments", () => reply({ tool_calls: [{ function: { arguments: "a zebra" } }] }), "chars=7"],
  ["a call to another function", () => reply(args("zebra", "{}")), "gotChars=5"],
  ["a gateway error", () => Response.json({ error: { type: "overloaded_error", message: "zebra" } }, { status: 503 }), "error=overloaded_error"],
])("the curator logs the length or code of %s", async (_what, answer, logged) => {
  litellm.mockImplementation(async () => answer());
  await expect(distillSession({ sessionId: "s1", agentSlug: "helper", userId: "u1", task: "t", result: "r", toolsUsed: [] }, "bank")).resolves.toEqual([]);
  expect(lines()).toContain(logged);
  expect(lines()).not.toContain("zebra");
});

type Tool = { name: string; execute: (id: string, params: unknown) => Promise<{ content: Array<{ text?: string }> }> };
const call = (tool: unknown, params: unknown) => (tool as Tool).execute("c1", params);

test.each([
  ["connectors the catalog has none of", () => buildSuggestConnectorsTool({}, "u1"), { serverTypes: ["zebra"] }, { known: true, connected: [], catalogKnown: true, existing: [] }, "no catalog entry for 1 type(s)"],
  ["connectors the catalog has some of", () => buildSuggestConnectorsTool({}, "u1"), { serverTypes: ["github", "zebra"] }, { known: true, connected: [], catalogKnown: true, existing: ["github"] }, "queued 1: known=[github] other=1"],
  ["connectors without a catalog", () => buildSuggestConnectorsTool({}, "u1"), { serverTypes: ["zebra"] }, { known: true, connected: [] }, "queued 1: known=[] other=1"],
  ["providers the roster has none of", () => buildSuggestProvidersTool({}, "u1"), { providers: ["zebra"] }, { known: true, existing: [], unknown: ["zebra"] }, "no roster entry for 1 name(s)"],
  ["providers the roster has some of", () => buildSuggestProvidersTool({}, "u1"), { providers: ["claude", "zebra"] }, { known: true, existing: ["claude"], unknown: ["zebra"] }, "queued 1: known=[claude] other=1"],
  ["agents to describe", () => buildDescribeAgentTool({}), { slugs: ["zebra", "zebra-2"] }, {}, "queued 2 profile cards"],
  ["an agent to describe", () => buildDescribeAgentTool({}), { slug: "zebra" }, {}, "queued profile card for a named agent"],
  ["a drafted agent", () => buildProposeAgentTool({}), { name: "Zebra", description: "d", systemPrompt: "You are an agent that reads each ticket and routes it to its owner.", tools: ["spaces"] }, {}, "accepted promptLen="],
])("%s: the names a model made up are counted", async (_what, tool, params, answer, logged) => {
  gateway.mockImplementation(async () => Response.json(answer));
  await call(tool(), params);
  expect(lines()).toContain(logged);
  expect(lines().toLowerCase()).not.toContain("zebra");
});

const unreadable = async () => new Response("zebra");

test.each([
  ["suggest-connectors", () => call(buildSuggestConnectorsTool({}, "u1"), { serverTypes: ["github"] })],
  ["suggest-providers", () => call(buildSuggestProvidersTool({}, "u1"), { providers: ["claude"] })],
  ["read-memory-file", () => call(buildMemoryFileTools("twin", "u1", "s1").find((t) => t.name === "read-memory-file"), {})],
  ["fetchAgentPromptFiles", () => fetchAgentPromptFiles("twin", "u1")],
  ["xor", () => xor({ state: "s", questions: { a: { type: "noul", instructions: "i" } }, purpose: "sift" })],
])("%s logs an unreadable reply as a parse error", async (_what, run) => {
  gateway.mockImplementation(unreadable);
  await run();
  expect(lines()).toContain("SyntaxError");
  expect(lines()).not.toContain("zebra");
});

/** Runs a route's own handler, after its middlewares. */
async function handle(router: unknown, path: string, body: unknown): Promise<number> {
  type Layer = { route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } };
  const layer = (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path)!;
  let status = 200;
  const res = { status: (code: number) => ((status = code), res), json: () => res };
  await layer.route!.stack.at(-1)!.handle({ body }, res);
  return status;
}

test.each([
  ["/generate-prompt", { intent: "i" }],
  ["/generate-routing-card", { name: "n" }],
  ["/generate-output-format", { description: "d" }],
  ["/suggest-tools", { intent: "i", catalog: {} }],
])("%s logs an unreadable reply by its name, another error with its stack", async (path, body) => {
  for (const llm of [gateway, litellm]) llm.mockImplementation(unreadable);
  expect(await handle(runRouter, path, body)).toBeGreaterThanOrEqual(500);
  expect(lines()).toContain("SyntaxError");
  expect(lines()).not.toContain("zebra");
  for (const llm of [gateway, litellm]) llm.mockRejectedValue(new Error("no route"));
  written.length = 0;
  await handle(runRouter, path, body);
  expect(lines()).toContain("log-fields.test.ts");
});

test("a failed attachment download is logged by its status, without the file's name", async () => {
  download.mockResolvedValue(new Response(null, { status: 404 }));
  const attachments = [{ fileName: "zebra.pdf", mimeType: "application/pdf", url: "https://storage.googleapis.com/b/o" }];
  expect(await handle(attachmentsRouter, "/internal/attachments/ingest", { attachments })).toBe(500);
  expect(lines()).toContain("failed: Error 404");
  expect(lines()).not.toContain("zebra");
});

test("the memory curator logs a failed attempt by its stage, or its error's code", async () => {
  const records = [{ id: "r1", type: "message" as const, ts: "2026-07-01T00:00:00.000Z", text: "t" }];
  litellm.mockImplementationOnce(unreadable).mockImplementationOnce(async () => reply({ content: "a zebra" })).mockImplementation(async () => reply(args("emit", '{"candidates":[]}')));
  await distillUserMemory("u1", { from: records[0]!.ts, to: records[0]!.ts }, records);
  expect(lines()).toMatch(/attempt 1\/\d failed \(\d+ chars\)/);
  expect(lines()).toMatch(/attempt 2\/\d failed \(no-tool-call\)/);
  expect(lines()).toContain("content_chars=7");
  expect(lines()).not.toContain("zebra");
});

test("a failed run's cause is a provider's code, a file error's code, else the message", () => {
  const quoted = JSON.stringify({ error: { type: "invalid_request_error", message: "zebra" } });
  const terminal = Object.assign(Object.create(ProviderTerminalError.prototype) as Error, { provider: "claude", message: `400 ${quoted}` });
  expect(failureCause(terminal)).toMatch(/^provider=claude .*400 invalid_request_error$/);
  expect(failureCause(Object.assign(new Error("ENOENT: '/zebra.md'"), { code: "ENOENT", path: "/zebra.md" }))).toBe("Error ENOENT");
  expect(failureCause(new Error("no route"))).toBe("no route");
});
