import { beforeEach, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const m = vi.hoisted(() => ({ findAgent: vi.fn(async () => null) }));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { selfUrl: "https://claw.example", internalUrl: "http://claw-auth.svc", xyneClawUrl: "http://claw.svc" } }));
vi.mock("../db.js", () => ({ prisma: { agent: { findFirst: m.findAgent } } }));
vi.mock("../lib/service-assertion.js", () => ({ requireSpacesService: (_req: unknown, _res: unknown, next: () => void) => next(), serviceAuthHeaders: () => ({}) }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../lib/run-control.js", () => ({ runFor: vi.fn() }));
vi.mock("../lib/data-plane.js", () => ({ sealHeld: vi.fn() }));
vi.mock("../repositories/index.js", () => ({ agentRunRepository: {}, chatMessageRepository: {} }));
vi.mock("../lib/session-context.js", () => ({ setSession: vi.fn() }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn() }));
vi.mock("../agent-proactivity/identity.js", () => ({ resolveAgentIdentity: vi.fn(), AgentIdentityError: class extends Error {} }));
vi.mock("../acl/identity.js", () => ({ agentPrincipal: vi.fn() }));

const { agentProactivityRouter } = await import("./agent-proactivity.js");

function draft(callbackUrl: string): Promise<number> {
  const body = { agentSlug: "helper", workspaceId: "ws-1", channelId: "c1", conversationId: "t1", episodeId: "e1", task: "q", callbackUrl };
  return new Promise((resolve, reject) => {
    let code = 200;
    const res = { status(c: number) { code = c; return this; }, json() { resolve(code); return this; } } as unknown as Response;
    const req = { method: "POST", url: "/proactivity/draft", originalUrl: "/proactivity/draft", headers: {}, body } as unknown as Request;
    (agentProactivityRouter as unknown as { handle: (q: Request, s: Response, n: (e?: unknown) => void) => void }).handle(req, res, (err) => reject(err ?? new Error("no route")));
  });
}

beforeEach(() => vi.clearAllMocks());

it("takes a draft request whose callback is the Spaces draft route", async () => {
  // Past the callback check: the agent is looked up (and is not there).
  expect(await draft("http://xyne-backend.apps.svc.cluster.local/api/internal/proactivity/draft/e1/helper?context=x")).toBe(404);
  expect(m.findAgent).toHaveBeenCalledOnce();
});

it("refuses any other path or an outside host", async () => {
  for (const url of [
    "http://xyne-backend.apps.svc.cluster.local/api/internal/other",
    "http://xyne-backend.apps.svc.cluster.local/api/internal/proactivity/draft/../../other",
    "https://elsewhere.example/api/internal/proactivity/draft/e1/helper",
  ]) expect(await draft(url), url).toBe(400);
  expect(m.findAgent).not.toHaveBeenCalled();
});
