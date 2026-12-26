/**
 * claw-auth never sends itself a request: a URL of its own is refused by internal-service-auth,
 * and its callbacks are function calls, after its route's checks (lib/run-callbacks.ts): the run
 * must be the run of the session the request names, as requireResultToken checks its token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; args: unknown[] }>, seenAs: [] as unknown[] }));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("./reveal-answer.js", () => ({
  storedAnswer: vi.fn(async (_sid: unknown, body: Record<string, unknown>) => ({ ...body, stored: true })),
  revealForDelivery: vi.fn(async (_sid: unknown, body: Record<string, unknown>) => ({ ...body, revealed: true })),
}));
vi.mock("./desk-canvas-callback.js", () => ({ handleDeskCanvasCallback: vi.fn(async () => ({ success: true, persisted: true })) }));

// The desk canvas runs: sess-a generates canvas cv-a in its own conversation; sess-g is the desk
// agent's own run (webhook.ts /automation), moved to a conversation of its own, its row bound to
// canvas cv-g before dispatch; sess-h's row binds none. Each lookup records who it ran as.
const RUNS: Record<string, { sessionId: string; userId: string; orgId: string; agentSlug: string; conversationId: string; canvasConversationId: string | null }> = {
  "sess-a": { sessionId: "sess-a", userId: "user-a", orgId: "org-1", agentSlug: "desk", conversationId: "desk-canvas-cv-a", canvasConversationId: "desk-canvas-cv-a" },
  "sess-g": { sessionId: "sess-g", userId: "agent", orgId: "org-2", agentSlug: "desk", conversationId: "automation-0f3c", canvasConversationId: "desk-canvas-cv-g" },
  "sess-h": { sessionId: "sess-h", userId: "agent", orgId: "org-2", agentSlug: "desk", conversationId: "automation-9a1d", canvasConversationId: null },
};
vi.mock("../db.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  return {
    prisma: {
      agentRun: {
        findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => {
          m.seenAs.push(currentPrincipal());
          return RUNS[where.sessionId] ?? null;
        }),
      },
    },
  };
});
const redis = vi.hoisted(() => new Map<string, string>());
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => redis.get(k) ?? null,
      set: async (k: string, v: string) => { redis.set(k, v); return "OK"; },
    }),
  },
}));
// A run's principal, as its route's gate builds it; an agent's own run's, from its row.
vi.mock("../acl/identity.js", () => ({
  runPrincipal: async (run: { sid: string; uid: string; aslug?: string }) =>
    ({ kind: "run", userId: run.uid, ids: [run.uid], orgId: run.uid === "agent" ? undefined : "org-1", sessionId: run.sid, agentSlug: run.aslug }),
  storedRunPrincipal: async (sid: string, held: { userId?: string; agentSlug?: string }) => {
    const row = RUNS[sid];
    if (!row || (held.userId && held.userId !== row.userId) || (held.agentSlug && held.agentSlug !== row.agentSlug)) return undefined;
    return { kind: "run", userId: row.userId, ids: [row.userId], orgId: row.orgId, sessionId: sid, agentSlug: row.agentSlug };
  },
}));
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: (aud: string, method: string) => ({ "x-service-assertion": `test:${aud}:${method}` }) }));

/** A route module's function, recording what it was called with. */
type Out = (...args: unknown[]) => unknown;
const spies = vi.hoisted(() => (fns: Record<string, Out | undefined>) => {
  const ack = () => ({ status: 200, body: { success: true } });
  return Object.fromEntries(Object.entries(fns).map(([fn, out]) => [fn, (...args: unknown[]) => {
    m.calls.push({ fn, args });
    return (out ?? ack)(...args);
  }]));
});
const none = async () => undefined;
// handleRunResult records who it ran as.
vi.mock("../routes/webhook.js", () => spies({
  handleRunResult: async () => { m.seenAs.push((await import("../acl/principal.js")).currentPrincipal()); },
  handleRunProgress: none,
}));
vi.mock("../routes/scheduled-jobs.js", () => spies({ handleScheduledJobResult: undefined }));
vi.mock("../routes/agent-chat.js", () => spies({ handleAgentChatProgress: undefined, handleAgentChatCallback: undefined }));
vi.mock("../routes/run-stream.js", () => spies({ handleRunStreamProgress: undefined, handleRunStreamCallback: undefined }));
vi.mock("../routes/mcp.js", () => spies({ listSessionMcpTools: () => ({ data: [{ serverType: "x" }] }) }));
vi.mock("./agent-conversation.js", () => spies({ relayAgentConversationProgress: none }));

import { CONFIG } from "../config.js";
import { mintSessionToken } from "./session-tokens.js";
import { internalServiceHeaders, postRunCallback, serviceForUrl } from "./internal-service-auth.js";
import { handleDeskCanvasCallback } from "./desk-canvas-callback.js";
import { revealForDelivery } from "./reveal-answer.js";
import {
  agentChatCallback,
  agentConversationProgress,
  postOwnCallback,
  runProgress,
  runResult,
  runStreamCallback,
  scheduledJobResult,
  sessionMcpTools,
} from "./run-callbacks.js";

const own = (p: string) => `${CONFIG.internalUrl}/claw/api/v1${p}`;
const runA = { sessionId: "sess-a", userId: "user-a", agentSlug: "desk" };
const called = (fn: string) => m.calls.filter((c) => c.fn === fn);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  m.calls.length = 0;
  vi.mocked(handleDeskCanvasCallback).mockClear();
  fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("internal-service-auth", () => {
  it("refuses claw-auth's own origin: a self-call fails loudly", () => {
    expect(() => serviceForUrl(own("/webhook/result"))).toThrow(/claw-auth itself/);
    expect(() => internalServiceHeaders("POST", `${CONFIG.selfUrl}/claw/api/v1/webhook/progress`)).toThrow(/claw-auth itself/);
    // A shared public host's /claw paths are claw-auth's; the rest stay the backend's.
    expect(() => serviceForUrl(`${CONFIG.spacesBackendUrl}/claw/api/v1/internal/desk-canvas/callback/c1`)).toThrow(/claw-auth itself/);
    expect(serviceForUrl(`${CONFIG.spacesBackendUrl}/api/v1/automations/claw-callback/x`)).toBe("xyne-spaces");
    expect(serviceForUrl(`${CONFIG.xyneClawUrl}/internal/run`)).toBe("xyne-claw");
  });

  it("postRunCallback calls claw-auth's own function by path and sends no request", async () => {
    const res = await postRunCallback(runA, own("/webhook/result"), { sessionId: "sess-a", status: "completed" });
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(called("handleRunResult")).toEqual([{ fn: "handleRunResult", args: [{ sessionId: "sess-a", status: "completed", stored: true }, { sessionId: "sess-a", status: "completed", stored: true, revealed: true }] }]);
  });

  it("postRunCallback sends any other target over HTTP, signed for that service and with no run token", async () => {
    const sent = () => new Headers((fetchMock.mock.calls.at(-1)![1] as RequestInit).headers);
    await postRunCallback(runA, `${CONFIG.xyneClawUrl}/internal/callback`, { sessionId: "sess-a" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent().get("x-service-assertion")).toBe("test:xyne-claw:POST");
    expect(sent().get("x-session-token")).toBeNull();
    await postRunCallback(runA, `${CONFIG.spacesInternalUrl}/api/v1/automations/claw-callback/x`, { sessionId: "sess-a" });
    expect(sent().get("x-service-assertion")).toBe("test:xyne-spaces:POST");
    expect(m.calls).toEqual([]);
  });
});

describe("postOwnCallback", () => {
  it("refuses a path with no callback, and a URL that isn't claw-auth's", async () => {
    await expect(postOwnCallback(runA, own("/sessions/sess-a/mcp/call"), {})).rejects.toThrow(/no callback/);
    await expect(postOwnCallback(runA, own("/webhook/result/extra"), {})).rejects.toThrow(/no callback/);
    await expect(postOwnCallback(runA, `${CONFIG.xyneClawUrl}/internal/run`, {})).rejects.toThrow(/not a claw-auth URL/);
    expect(m.calls).toEqual([]);
  });

  it("takes the route's params and query from the URL", async () => {
    await postOwnCallback(runA, own("/internal/agent-chat/desk/chat/conv-1/callback?callbackId=cb-1"), { sessionId: "sess-a" });
    await postOwnCallback(runA, own("/internal/run-stream/st-1/callback?assistantMessageId=msg-1"), { sessionId: "sess-a" });
    await postOwnCallback(runA, own("/scheduled-jobs/job-1/result"), { sessionId: "sess-a" });
    const stored = { sessionId: "sess-a", stored: true };
    const delivered = { ...stored, revealed: true };
    expect(called("handleAgentChatCallback")[0]!.args).toEqual(["sess-a", { slug: "desk", convId: "conv-1", callbackId: "cb-1", hint: undefined }, stored, delivered]);
    expect(called("handleRunStreamCallback")[0]!.args).toEqual(["sess-a", "st-1", stored, delivered, "msg-1"]);
    expect(called("handleScheduledJobResult")[0]!.args).toEqual([{ sid: "sess-a", uid: "user-a", aslug: "desk" }, "job-1", stored, delivered]);
  });

  it("answers a callback's refusal as its route would", async () => {
    const res = await postOwnCallback(runA, own("/webhook/result"), { sessionId: "sess-b" });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe(JSON.stringify({ success: false, error: "session token sid-mismatch" }));
  });
});

describe("the route's checks, for the run", () => {
  it("refuses a body naming another run's session, and one naming none", async () => {
    expect((await runResult(runA, { sessionId: "sess-b" })).status).toBe(401);
    expect((await runResult(runA, {})).status).toBe(401);
    expect((await agentChatCallback(runA, { slug: "desk", convId: "conv-1" }, { sessionId: "sess-b" })).status).toBe(401);
    expect((await runStreamCallback(runA, "st-1", { sessionId: 7 })).status).toBe(401);
    expect((await scheduledJobResult(runA, "job-1", { sessionId: "sess-b" })).status).toBe(401);
    // The agent conversation's route names the session in its path.
    expect((await agentConversationProgress(runA, "sess-b", { sessionId: "sess-a", textDelta: "hi" })).status).toBe(401);
    expect(m.calls).toEqual([]);
  });

  it("checks the run's own token against its session", async () => {
    const token = mintSessionToken({ sessionId: "sess-a", userId: "user-a", agentSlug: "desk", ttlSeconds: 60 });
    expect((await runResult({ token, sessionId: "sess-a" }, { sessionId: "sess-a" })).status).toBe(200);
    expect((await runResult({ token, sessionId: "sess-b" }, { sessionId: "sess-b" })).status).toBe(401);
    expect((await runResult({ token: "forged", sessionId: "sess-a" }, { sessionId: "sess-a" })).status).toBe(401);
    expect(called("handleRunResult")).toHaveLength(1);
  });

  it("answers 503 and delivers nothing when the data plane can't reveal the answer", async () => {
    vi.mocked(revealForDelivery).mockRejectedValueOnce(new Error("data plane down"));
    expect((await runResult(runA, { sessionId: "sess-a", status: "completed" })).status).toBe(503);
    expect(called("handleRunResult")).toEqual([]);
  });

  it("gives progress the run's own session and its tool card as it came", async () => {
    expect((await runProgress(runA, { sessionId: "sess-a", toolLabel: "Searching" })).status).toBe(200);
    expect(called("handleRunProgress")[0]).toEqual({ fn: "handleRunProgress", args: [{ sessionId: "sess-a", toolLabel: "Searching" }] });
  });

  it("relays an agent conversation's progress for the path's session", async () => {
    expect((await agentConversationProgress(runA, "sess-a", { textDelta: "hi" })).status).toBe(200);
    expect(called("relayAgentConversationProgress")[0]!.args).toEqual(["sess-a", { textDelta: "hi" }]);
  });

  it("lists the run's own tools", async () => {
    expect(await sessionMcpTools(runA)).toEqual({ status: 200, body: { success: true, data: [{ serverType: "x" }] } });
    expect(called("listSessionMcpTools")[0]!.args).toEqual([{ userId: "user-a", sessionId: "sess-a", agentSlug: "desk" }]);
  });
});

describe("an agent's own run, by the ids claw-auth holds (no token)", () => {
  it("acts as that agent in its run's org, as the route's gate would", async () => {
    expect((await runResult({ sessionId: "sess-g", userId: "agent", agentSlug: "desk" }, { sessionId: "sess-g" })).status).toBe(200);
    await vi.waitFor(() => expect(m.seenAs.at(-1)).toMatchObject({ kind: "run", userId: "agent", orgId: "org-2", sessionId: "sess-g", agentSlug: "desk" }));
  });

  it("never broader: ids naming another agent than the run's have no org", async () => {
    expect((await runResult({ sessionId: "sess-g", userId: "agent", agentSlug: "other" }, { sessionId: "sess-g" })).status).toBe(200);
    await vi.waitFor(() => expect(m.seenAs.at(-1)).toMatchObject({ kind: "run", userId: "agent", orgId: undefined, sessionId: "sess-g" }));
  });
});

describe("a run's principal", () => {
  it("is built again after a minute: a moved run acts in its new org", async () => {
    const run = { sessionId: "sess-g", userId: "agent", agentSlug: "desk" };
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 10 * 60_000);
    try {
      await runResult(run, { sessionId: "sess-g" });
      await vi.waitFor(() => expect(m.seenAs.at(-1)).toMatchObject({ orgId: "org-2" }));
      RUNS["sess-g"]!.orgId = "org-3";
      clock.mockReturnValue(now + 10 * 60_000 + 30_000);
      await runResult(run, { sessionId: "sess-g" });
      await vi.waitFor(() => expect(m.seenAs.at(-1)).toMatchObject({ orgId: "org-2" }));
      clock.mockReturnValue(now + 10 * 60_000 + 61_000);
      await runResult(run, { sessionId: "sess-g" });
      await vi.waitFor(() => expect(m.seenAs.at(-1)).toMatchObject({ orgId: "org-3" }));
    } finally {
      RUNS["sess-g"]!.orgId = "org-2";
      clock.mockRestore();
    }
  });
});

describe("a desk canvas result (webhook.ts forwardResult)", () => {
  it("is passed on with the id Spaces gave the run", async () => {
    const res = await postRunCallback(runA, own("/internal/desk-canvas/callback/cv-a?runId=r-1"), { sessionId: "sess-a", status: "completed", result: "# done" });
    expect(res.status).toBe(200);
    expect(handleDeskCanvasCallback).toHaveBeenCalledWith("sess-a", "cv-a", { sessionId: "sess-a", status: "completed", result: "# done" }, "r-1");
    expect(fetchMock).not.toHaveBeenCalled();
    // As the run, as the route's gate enters it.
    expect(m.seenAs.at(-1)).toMatchObject({ kind: "run", userId: "user-a", sessionId: "sess-a" });
  });

  it("fills the canvas of an agent's own run, whose conversation was moved off the canvas's", async () => {
    // Its row binds no canvas: its conversation (automation-…) names none.
    const runH = { sessionId: "sess-h", userId: "agent", agentSlug: "desk" };
    expect((await postRunCallback(runH, own("/internal/desk-canvas/callback/cv-h"), { sessionId: "sess-h", result: "# h" })).status).toBe(404);
    const runG = { sessionId: "sess-g", userId: "agent", agentSlug: "desk" };
    expect((await postRunCallback(runG, own("/internal/desk-canvas/callback/cv-g"), { sessionId: "sess-g", status: "completed", result: "# g" })).status).toBe(200);
    expect(handleDeskCanvasCallback).toHaveBeenCalledWith("sess-g", "cv-g", { sessionId: "sess-g", status: "completed", result: "# g" }, undefined);
    // The binding is that run's only: another canvas stays refused.
    expect((await postRunCallback(runG, own("/internal/desk-canvas/callback/cv-a"), { sessionId: "sess-g", result: "x" })).status).toBe(404);
  });

  it("refuses a run that isn't generating that canvas, as its route does", async () => {
    const res = await postRunCallback(runA, own("/internal/desk-canvas/callback/cv-b"), { sessionId: "sess-a", status: "completed", result: "# done" });
    expect(res.status).toBe(404);
    expect(handleDeskCanvasCallback).not.toHaveBeenCalled();
  });
});
