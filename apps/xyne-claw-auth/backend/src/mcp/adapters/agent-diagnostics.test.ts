import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
const findUnique = vi.fn();
const isAgentAdmin = vi.fn();

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../../db.js", () => ({ prisma: { agentRun: { findMany }, agent: { findUnique } } }));
vi.mock("../../middleware/agent-acl.js", () => ({ isAgentAdmin, isOrgAdmin: vi.fn(async () => false) }));

const { runAs, grantsFor } = await import("../../acl/principal.js");
type Principal = import("../../acl/principal.js").Principal;
// The tool runs under the calling run's principal (routes/mcp.ts): here an admin's run in "org".
const adminRun: Principal = { kind: "run", userId: "admin", ids: ["admin"], orgId: "org", sessionId: "s-ops", agentSlug: "ops" };
const asAdminRun = <T>(fn: () => Promise<T>) => runAs(adminRun, fn);

const { accumulateInvocations, buildAgentDiagnostics, handleGetAgentDiagnostics } = await import("./agent-diagnostics.js");
const { RUN_ERROR_CLASSES, classify, runErrorClass } = await import("../../lib/run-error-class.js");
type Run = import("./agent-diagnostics.js").DiagRun;

const t0 = new Date("2026-10-14T10:00:00.000Z");
const run = (over: Partial<Run>): Run => ({
  sessionId: "s", status: "completed", provider: "claude", model: "opus", triggerSource: "spaces", startedAt: t0,
  completedAt: new Date(t0.getTime() + 60_000), totalMs: 60_000, llmTotalMs: 20_000, toolMs: 30_000, llmTurns: 5,
  llmRetries: 0, lastRetryReason: null, error: null, tokensIn: 10_000, tokensOut: 500, tokensCacheRead: 30_000,
  rating: null, toolsUsed: ["a"], parentSessionId: null, ...over,
});

describe("classify", () => {
  it.each([
    ["session_locked", "session-lock"],
    ["Tool Juspay_Alerts__alert_data({\"ts\": \"x\"})</arg_value> not found", "tool-call-format"],
    ["Tool todo-write not found", "unknown-tool"],
    ["Validation failed for tool \"x\": - workspace: must have required properties workspace", "bad-arguments"],
    ["Invalid content_query regex: Invalid regular expression: /(?s).*/", "bad-arguments"],
    ["No connection found for user and server type: xyne-spaces", "missing-connection"],
    ["Permission Denied: `juspay` forbids access via a personal access token (classic)", "credentials"],
    ["Bitbucket call failed (status=403): Permission denied: getting diff", "permissions"],
    ["File 'src/A.hs' not found in JBIZ/repo on branch 'main'", "wrong-path"],
    ["ENOENT: no such file or directory, access '/app/x'", "wrong-path"],
    ["MCP error -32001: TimeoutError: The operation was aborted due to timeout", "timeout"],
    ["429 Rate limit exceeded for api_key: x. Limit type: max_parallel_requests", "rate-limit"],
    ["Circuit breaker is OPEN for service 'lightbox_logviewer'", "upstream-down"],
    ["Failed to search code: Request failed with status code 500", "upstream-error"],
    ["get_victoria_logs No result", "empty-result"],
    ["Maximum call stack size exceeded", "tool-crash"],
    ["Verification passed: artifact type x is the PRDs type", "output-recorded-as-error"],
    ["Run cancelled by user", "user-cancel"],
    ["something nobody has seen", "other"],
    ["SHUTDOWN_DRAIN: pod stopping", "shutdown-drain"],
    ["run_interrupted: timeout", "run-interrupted"],
    ["sandbox_unavailable", "sandbox-unavailable"],
    ["lost: no claw pod held the run and it never reported back", "lost"],
    ["orphaned run cleaned by /stop", "orphaned"],
    ["The run could not be started. Please try again.", "not-started"],
    ["Dispatch did not complete.", "not-started"],
    ["data plane: ref-unavailable r_1", "context-unavailable"],
    ["provider error 402: over budget", "model-refused"],
    ["run conversation held by another user", "conversation-held"],
    ["session_locked (lock never released)", "session-lock"],
  ])("%s → %s", (text, category) => {
    expect(classify(text).category).toBe(category);
  });

  it("is closed: every class is in the list, and a stored class keeps its own hint", () => {
    for (const text of ["session_locked", "provider error 401", "no heartbeat before timeout", "x"]) expect(RUN_ERROR_CLASSES).toContain(runErrorClass(text));
    const raw = classify("provider error 401");
    expect(classify(raw.category)).toEqual(raw);
    expect(classify("other").category).toBe("other");
  });
});

describe("buildAgentDiagnostics", () => {
  it("groups run errors with causes and example sessions, and reports effort and telemetry gaps", () => {
    const tools = new Map();
    accumulateInvocations(tools, [
      { toolName: "Bitbucket__get_file_content", durationMs: 4000, isError: true, result: "File 'a.hs' not found in X/y on branch 'main'" },
      { toolName: "Bitbucket__get_file_content", durationMs: 3000, isError: false, result: "ok" },
      { toolName: "Bitbucket__get_file_content", durationMs: 2000, isError: true, result: { text: "Permission denied: getting file" } },
      { toolName: "webfetch", durationMs: 100 },
      { name: "legacy", durationMs: 5 },
      null,
    ]);
    const d = buildAgentDiagnostics({
      agentSlug: "doctor",
      days: 7,
      now: new Date(t0.getTime() + 5 * 3_600_000),
      sampledRuns: 2,
      tools,
      runs: [
        run({ sessionId: "a" }),
        run({ sessionId: "b", totalMs: null, llmTotalMs: null, toolMs: null, completedAt: new Date(t0.getTime() + 600_000), tokensIn: 900_000 }),
        run({ sessionId: "c", status: "failed", error: "session-lock", completedAt: null }),
        run({ sessionId: "d", status: "failed", error: "session-lock", completedAt: null }),
        run({ sessionId: "e", status: "running", completedAt: null }),
        run({ sessionId: "f", status: "cancelled", error: "interrupted (orphaned run)", completedAt: null }),
        run({ sessionId: "g", rating: "down", llmRetries: 2, lastRetryReason: "rate-limit" }),
      ],
    }) as Record<string, any>;
    expect(d.runs).toMatchObject({ total: 6, completed: 3, failed: 2, stuckRunning: 1 });
    expect(d.latency.missingTimingPct).toBe(33.3);
    expect(d.latency.maxS).toBe(600);
    expect(d.effort.tokensInP95).toBeGreaterThan(800_000);
    expect(d.effort.llmRetries).toBe(2);
    expect(d.runErrors[0]).toMatchObject({ message: "session-lock", count: 2, category: "session-lock", exampleSessions: ["c", "d"] });
    const bb = d.tools.failing[0];
    expect(bb).toMatchObject({ tool: "Bitbucket__get_file_content", calls: 3, errors: 2, errorPct: 66.7 });
    expect(bb.errorKinds.map((k: { category: string }) => k.category).sort()).toEqual(["permissions", "wrong-path"]);
    expect(JSON.stringify(d)).not.toContain("a.hs");
    expect(d.causeTotals[0]).toEqual({ category: "session-lock", count: 2 });
    expect(d.heaviestContextSessions[0].sessionId).toBe("b");
    expect(d.slowestSessions[0].sessionId).toBe("b");
  });
});

describe("handleGetAgentDiagnostics", () => {
  beforeEach(() => {
    findMany.mockReset();
    findUnique.mockReset();
    isAgentAdmin.mockReset();
  });

  it("is admin-only, needs a slug and an existing agent", async () => {
    isAgentAdmin.mockResolvedValue(false);
    expect(JSON.parse(await handleGetAgentDiagnostics({ agentSlug: "x" }, "org", "u")).error).toMatch(/admins of this org/);
    isAgentAdmin.mockResolvedValue(true);
    expect(JSON.parse(await asAdminRun(() => handleGetAgentDiagnostics({}, "org", "u"))).error).toMatch(/agentSlug/);
    findUnique.mockResolvedValue(null);
    expect(JSON.parse(await asAdminRun(() => handleGetAgentDiagnostics({ agentSlug: "x" }, "org", "u"))).error).toMatch(/No agent/);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("scopes to org+agent, clamps the window and pages the tool sample", async () => {
    isAgentAdmin.mockResolvedValue(true);
    findUnique.mockResolvedValue({ slug: "doctor" });
    findMany
      .mockResolvedValueOnce([run({ sessionId: "a" })])
      .mockResolvedValueOnce(Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, toolInvocations: [{ toolName: "webfetch", durationMs: 10 }] })));
    let grants: readonly object[] = [];
    const out = JSON.parse(await asAdminRun(async () => {
      const text = await handleGetAgentDiagnostics({ agentSlug: "doctor", days: 99, sampleRuns: 3 }, "org", "admin");
      grants = grantsFor("AgentRun");
      return text;
    }));
    // The org's runs open to the admin's run, not only the admin's own.
    expect(grants).toEqual([{ orgId: "org" }]);
    expect(out.windowDays).toBe(30);
    expect(out.tools.sampledRuns).toBe(10);
    expect(out.tools.mostUsed[0]).toEqual({ tool: "webfetch", calls: 10, errorPct: 0 });
    for (const [arg] of findMany.mock.calls) expect(arg.where).toMatchObject({ orgId: "org", agentSlug: "doctor" });
    expect(findMany.mock.calls[1]![0].take).toBe(10);
  });
});
