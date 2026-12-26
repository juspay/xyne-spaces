import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  steps: [] as string[],
  body: {} as Record<string, unknown>,
  setSession: vi.fn(async (..._args: unknown[]) => undefined),
  start: vi.fn(async (..._args: unknown[]) => undefined),
  failIfRunning: vi.fn(async (..._args: unknown[]) => 1),
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://claw-auth" } }));
vi.mock("../db.js", () => ({ prisma: { agent: { findFirst: async () => ({ id: "ag-1", slug: "helper", name: "Helper", orgId: "org-1", config: {} }) } } }));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: { start: m.start, failIfRunning: m.failIfRunning },
  chatMessageRepository: { create: async () => undefined },
}));
vi.mock("../lib/session-context.js", () => ({ setSession: m.setSession }));
vi.mock("../lib/service-assertion.js", () => ({ requireSpacesService: vi.fn() }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: async () => ({ providerConfigs: {}, providerOrder: [] }) }));
vi.mock("../agent-proactivity/identity.js", () => ({
  AgentIdentityError: class extends Error {},
  resolveAgentIdentity: async () => ({ spacesAppId: "app-1", spacesAppUserId: "bot-1", bot: { workspaceId: "ws-1" } }),
}));
vi.mock("../surfaces/external-api/delivery.js", () => ({ isInternalCallbackOrigin: () => true }));
vi.mock("../lib/data-plane.js", () => ({ sealHeld: async (_who: unknown, texts: string[]) => texts }));
// As start-run.ts: a run whose rows weren't written is not dispatched, and one that names no
// callback gets a session of start-run's own.
vi.mock("../lib/run-control.js", () => ({
  runFor: async (body: Record<string, unknown>, who: { onTask: (marker: string) => Promise<void> }) => {
    m.body = body;
    try {
      await who.onTask("marker-1");
    } catch {
      return { ok: false, status: 500, error: "Could not start the run" };
    }
    if (!body["callbackUrl"]) await m.setSession(body["sessionId"], {});
    m.steps.push("dispatched");
    return { ok: true, sessionId: body["sessionId"], task: "marker-1" };
  },
}));

const { agentProactivityRouter } = await import("./agent-proactivity.js");

function draft() {
  type Layer = { route?: { path: string; stack: Array<{ handle: (req: Request, res: Response, next: (err?: unknown) => void) => unknown }> } };
  const handler = (agentProactivityRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/proactivity/draft")!.route!.stack.at(-1)!.handle;
  const body = { agentSlug: "helper", workspaceId: "ws-1", channelId: "ch-1", conversationId: "conv-1", episodeId: "ep-1", task: "a question", callbackUrl: "http://spaces/api/internal/proactivity/draft/ep-1" };
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    let status = 200;
    const res = { status: (code: number) => ((status = code), res), json: (b: Record<string, unknown>) => (resolve({ status, body: b }), res) } as unknown as Response;
    void handler({ body, headers: {} } as unknown as Request, res, reject);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.steps = [];
  m.setSession.mockImplementation(async () => void m.steps.push("session"));
  m.start.mockImplementation(async () => void m.steps.push("row"));
});

describe("POST /proactivity/draft", () => {
  it("records what kind of run it is before it is dispatched", async () => {
    const { body } = await draft();
    expect(m.steps).toEqual(["session", "row", "dispatched"]);
    expect(m.setSession).toHaveBeenLastCalledWith(body["sessionId"], expect.objectContaining({ triggerSource: "proactivity", resultForwardUrl: "http://spaces/api/internal/proactivity/draft/ep-1", task: "marker-1" }), { skipConversationIndex: true });
    expect(m.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId: body["sessionId"], triggerSource: "proactivity" }));
  });

  it.each([["session", m.setSession], ["row", m.start]])("isn't dispatched when its %s can't be written", async (_what, write) => {
    write.mockRejectedValueOnce(new Error("down"));
    expect((await draft()).status).toBe(502);
    expect(m.steps).not.toContain("dispatched");
    expect(m.failIfRunning).toHaveBeenCalledWith(m.body["sessionId"], "dispatch failed");
  });
});
