import type { Request, Response } from "express";
import { beforeEach, expect, it, vi } from "vitest";

/** POST /proactivity/draft: the draft run's row is written before the run is dispatched. */
const m = vi.hoisted(() => ({ runFor: vi.fn(), startRow: vi.fn(), failRow: vi.fn(async () => 1), message: vi.fn(async () => ({})), setSession: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://claw-auth" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: { agent: { findFirst: async () => ({ id: "a1", slug: "helper", name: "Helper", orgId: "org-1", config: {}, spacesAppId: "app", spacesAppUserId: "bot" }) } },
}));
vi.mock("../lib/service-assertion.js", () => ({ requireSpacesService: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../acl/identity.js", () => ({
  agentPrincipal: (orgId: string, agentSlug: string) => ({ kind: "run", userId: "agent", ids: ["agent"], orgId, agentSlug, sessionId: "s" }),
}));
vi.mock("../lib/run-control.js", () => ({ runFor: m.runFor }));
vi.mock("../repositories/index.js", () => ({ agentRunRepository: { start: m.startRow, failIfRunning: m.failRow }, chatMessageRepository: { create: m.message } }));
vi.mock("../lib/session-context.js", () => ({ setSession: m.setSession }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: async () => ({ providerConfigs: {}, providerOrder: [] }) }));
vi.mock("../agent-proactivity/identity.js", () => ({
  AgentIdentityError: class extends Error {},
  resolveAgentIdentity: async () => ({ spacesAppUserId: "bot", spacesAppId: "app", bot: { workspaceId: "ws-1" } }),
}));
vi.mock("../surfaces/external-api/delivery.js", () => ({ isInternalCallbackOrigin: (url: string) => url.startsWith("http://spaces.local/") }));
vi.mock("../lib/data-plane.js", () => ({ sealHeld: async (_owner: unknown, texts: string[]) => texts }));

const { agentProactivityRouter } = await import("./agent-proactivity.js");

const MARKER = `⟦ref:r_${"a".repeat(24)}⟧`;
const dispatched = vi.fn();

function draft(callbackUrl = "http://spaces.local/api/internal/proactivity/draft/e-1/helper?context=x"): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const req = {
      method: "POST", url: "/proactivity/draft", originalUrl: "/proactivity/draft", headers: {}, query: {},
      body: { agentSlug: "helper", workspaceId: "ws-1", channelId: "ch-1", conversationId: "c-1", episodeId: "e-1", task: "how?", callbackUrl },
    } as unknown as Request;
    const res = { status(code: number) { status = code; return this; }, json(body: Record<string, unknown>) { resolve({ status, body }); return this; } } as unknown as Response;
    (agentProactivityRouter as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void }).handle(req, res, reject);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.startRow.mockReset();
  // As start-run: the caller's row is written once there is a marker, or the run isn't dispatched.
  m.runFor.mockImplementation(async (body: { sessionId: string }, who: { onTask: (marker: string) => Promise<void> }) => {
    try {
      await who.onTask(MARKER);
    } catch {
      return { ok: false, status: 500, error: "Could not start the run" };
    }
    dispatched();
    return { ok: true, sessionId: body.sessionId, task: MARKER };
  });
});

it("writes the draft run's row, as proactivity's, before the run is dispatched", async () => {
  const { status, body } = await draft();
  expect(status).toBe(200);
  expect(m.startRow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: body["sessionId"], userId: "agent", triggerSource: "proactivity", task: MARKER, workspaceId: "ws-1" }));
  expect(m.startRow.mock.invocationCallOrder[0]!).toBeLessThan(dispatched.mock.invocationCallOrder[0]!);
});

it("starts no draft whose row can't be written", async () => {
  m.startRow.mockRejectedValue(new Error("db down"));
  expect((await draft()).status).toBe(502);
  expect(m.startRow).toHaveBeenCalledOnce();
  expect(dispatched).not.toHaveBeenCalled();
  expect(m.setSession).not.toHaveBeenCalled();
});

it("writes the draft's session, as proactivity's, before the run is dispatched, and none if it can't", async () => {
  const { body } = await draft();
  expect(m.setSession).toHaveBeenCalledExactlyOnceWith(body["sessionId"], expect.objectContaining({ triggerSource: "proactivity", channelId: "ch-1", task: MARKER }), { skipConversationIndex: true });
  expect(m.setSession.mock.invocationCallOrder[0]!).toBeLessThan(dispatched.mock.invocationCallOrder[0]!);
  // Its own callback is named, so start-run.ts stores no session of its own over this one.
  expect(m.runFor.mock.calls[0]![0].callbackUrl).toBe("http://claw-auth/claw/api/v1/webhook/result");
  dispatched.mockClear();
  m.setSession.mockRejectedValueOnce(new Error("redis down"));
  expect((await draft()).status).toBe(502);
  expect(dispatched).not.toHaveBeenCalled();
  expect(m.failRow).toHaveBeenCalledOnce();
});

it("closes the row of a draft that wasn't dispatched", async () => {
  m.runFor.mockResolvedValue({ ok: false, status: 502, error: "no" });
  expect((await draft()).status).toBe(502);
  expect(m.failRow).toHaveBeenCalledWith(m.runFor.mock.calls[0]![0].sessionId, "no");
});

it("takes a draft request only with the Spaces draft route as its callback", async () => {
  for (const url of [
    "http://spaces.local/api/internal/other",
    "http://spaces.local/api/internal/proactivity/draft/../../other",
    "https://elsewhere.example/api/internal/proactivity/draft/e-1/helper",
  ]) expect((await draft(url)).status, url).toBe(400);
  expect(m.runFor).not.toHaveBeenCalled();
});
