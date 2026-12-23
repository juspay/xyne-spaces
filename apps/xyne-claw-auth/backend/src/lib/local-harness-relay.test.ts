import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalHarnessRun } from "@prisma/client";

/** A local harness run's tool calls, progress and result never become a request to claw-auth itself. */
const own = vi.hoisted(() => ({
  postOwnCallback: vi.fn(async () => ({ ok: true, status: 200, body: { success: true }, text: async () => "" })),
  sessionMcpTools: vi.fn(),
}));
vi.mock("./run-callbacks.js", () => own);
vi.mock("./service-assertion.js", () => ({
  serviceAuthHeaders: (aud: string, method: string) => ({ "x-service-assertion": `test:${aud}:${method}` }),
}));
vi.mock("./run-control.js", () => ({ runFor: vi.fn() }));
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://auth.local",
    localHarnessRunTimeoutMs: 600000,
    localHarnessEnabled: true,
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

vi.mock("../db.js", () => ({ prisma: { user: { findUnique: vi.fn(async () => null) } } }));

vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ get: vi.fn(async () => null), set: vi.fn(async () => "OK"), del: vi.fn(async () => 1) }) },
}));

vi.mock("../repositories/localHarnessRepository.js", () => ({
  authenticatedProviders: vi.fn(() => ["codex-cli"]),
  localHarnessRepository: {
    setPendingAction: vi.fn(async () => true),
    enqueueRun: vi.fn(async () => ({ id: "run-2" })),
  },
}));

function makeRun(overrides: Partial<LocalHarnessRun> = {}): LocalHarnessRun {
  return {
    id: "run-1",
    sessionId: "sess-1",
    userId: "user-1",
    orgId: "org-1",
    agentSlug: "assistant",
    provider: "codex-cli",
    model: null,
    pendingActionId: null,
    progressUrl: "http://auth.local/claw/api/v1/webhook/progress",
    callbackUrl: "http://auth.local/claw/api/v1/webhook/result",
    ...overrides,
  } as unknown as LocalHarnessRun;
}

describe("local harness relays", () => {
  beforeEach(() => {
    vi.resetModules();
    own.postOwnCallback.mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no request to claw-auth itself"); }));
  });

  it("refuses a connector's tool call: it runs only through the data plane, and nothing is called", async () => {
    const { callToolForRun } = await import("./local-harness.js");
    const result = await callToolForRun(makeRun(), { serverType: "xyne-spaces", toolName: "spaces-search", params: {} });
    expect(result).toEqual({ ok: false, content: "MCP tool calls go through the data plane" });
    expect(own.postOwnCallback).not.toHaveBeenCalled();
    expect(own.sessionMcpTools).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("hands progress and the result to claw-auth's own callbacks as function calls, as the run", async () => {
    const { relayProgress, relayResult } = await import("./local-harness.js");
    const run = makeRun();
    await relayProgress(run, { toolLabel: "Searching" });
    await relayResult(run, { status: "failed", text: "", error: "boom" });
    expect(own.postOwnCallback).toHaveBeenNthCalledWith(1, run, run.progressUrl, { toolLabel: "Searching", sessionId: "sess-1" }, {});
    expect(own.postOwnCallback).toHaveBeenNthCalledWith(2, run, run.callbackUrl, expect.objectContaining({ status: "failed", sessionId: "sess-1", error: "boom" }), {});
    expect(fetch).not.toHaveBeenCalled();
  });
});
