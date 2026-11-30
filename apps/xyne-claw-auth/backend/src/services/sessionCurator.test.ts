import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  agent: { findUnique: vi.fn() },
  warn: vi.fn(),
}));

vi.mock("../db.js", () => ({ prisma: { agent: h.agent } }));
vi.mock("../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw.test" } }));
vi.mock("../lib/internal-call.js", () => ({
  serviceCallsConfigured: () => true,
  runtimeAuthHeaders: () => ({}),
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));

import { distillSession, distillSessionFile } from "./sessionCurator.js";
import { memoryScopeFor } from "./memoryBanks.js";

const transcript = {
  sessionId: "s1",
  agentSlug: "my-agent",
  userId: "u1",
  task: "do it",
  result: "done",
  toolsUsed: [],
};

function stubClaw(status = 200, body: unknown = { success: true, updates: [] }) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const sentBody = (fetchMock: ReturnType<typeof stubClaw>) =>
  JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as Record<string, unknown>;

beforeEach(() => {
  h.agent.findUnique.mockResolvedValue({ id: "agent-1" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("curator memory scope", () => {
  it("carries the org and the agent id looked up from the slug", async () => {
    const fetchMock = stubClaw();

    const scope = await memoryScopeFor("org1", "my-agent");
    await distillSession(transcript, scope);

    expect(scope).toEqual({ orgId: "org1", agentId: "agent-1" });
    expect(sentBody(fetchMock)).toEqual({ ...transcript, memoryScope: { orgId: "org1", agentId: "agent-1" } });
  });

  it("uses the agent row's id without a lookup when the caller has it", async () => {
    const fetchMock = stubClaw();

    const memoryScope = await memoryScopeFor("org1", { slug: "my-agent", id: "agent-9" });
    await distillSessionFile({ ...transcript, filename: "f.jsonl", rawSession: "{}" }, memoryScope);

    expect(h.agent.findUnique).not.toHaveBeenCalled();
    expect(sentBody(fetchMock)["memoryScope"]).toEqual({ orgId: "org1", agentId: "agent-9" });
  });

  it("logs a non-OK claw answer by status only", async () => {
    stubClaw(500, { success: false, error: "stored memory text that must not leak" });

    await expect(distillSession(transcript, { orgId: "org1", agentId: "agent-1" })).resolves.toEqual([]);

    expect(h.warn).toHaveBeenCalledWith("[curator-client] claw returned non-OK", { sessionId: "s1", status: 500 });
  });
});
