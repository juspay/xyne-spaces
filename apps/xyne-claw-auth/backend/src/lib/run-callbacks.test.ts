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
  finishAnswer: vi.fn(async (_sid: unknown, body: Record<string, unknown>) => ({ ...body, revealed: true })),
  revealProgressPost: vi.fn(async (body: Record<string, unknown>) => { body["revealedProgress"] = true; }),
}));
vi.mock("../services/canvasContent.js", () => ({
  CanvasFailure: class CanvasFailure extends Error {},
  fillDeskCanvas: vi.fn(async () => ({ persisted: true })),
  reportDeskCanvasStatus: vi.fn(async () => undefined),
}));

// The desk canvas run: sess-a generates canvas cv-a. Each lookup records who it ran as.
vi.mock("../db.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  return {
    prisma: {
      agentRun: {
        findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => {
          m.seenAs.push(currentPrincipal());
          return where.sessionId === "sess-a" ? { conversationId: "desk-canvas-cv-a" } : null;
        }),
      },
    },
  };
});
// A run's principal, as its route's gate builds it.
vi.mock("../acl/identity.js", () => ({
  runPrincipal: async (run: { sid: string; uid: string; aslug?: string }) =>
    ({ kind: "run", userId: run.uid, ids: [run.uid], orgId: "org-1", sessionId: run.sid, agentSlug: run.aslug }),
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
vi.mock("../routes/webhook.js", () => spies({ handleRunResult: none, handleRunProgress: none }));
vi.mock("../routes/scheduled-jobs.js", () => spies({ handleScheduledJobResult: undefined }));
vi.mock("../routes/agent-chat.js", () => spies({ handleAgentChatProgress: undefined, handleAgentChatCallback: undefined }));
vi.mock("../routes/run-stream.js", () => spies({ handleRunStreamProgress: undefined, handleRunStreamCallback: undefined }));
vi.mock("../routes/mcp.js", () => spies({ listSessionMcpTools: () => ({ data: [{ serverType: "x" }] }) }));
vi.mock("./agent-conversation.js", () => spies({ relayAgentConversationProgress: none }));

import { CONFIG } from "../config.js";
import { mintSessionToken } from "./session-tokens.js";
import { internalServiceHeaders, postRunCallback, serviceForUrl } from "./internal-service-auth.js";
import { fillDeskCanvas } from "../services/canvasContent.js";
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
  vi.mocked(fillDeskCanvas).mockClear();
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
    expect(called("handleRunResult")).toEqual([{ fn: "handleRunResult", args: [{ sessionId: "sess-a", status: "completed", revealed: true }] }]);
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
    expect(called("handleAgentChatCallback")[0]!.args).toEqual(["sess-a", { slug: "desk", convId: "conv-1", callbackId: "cb-1", hint: undefined }, { sessionId: "sess-a", revealed: true }]);
    expect(called("handleRunStreamCallback")[0]!.args).toEqual(["sess-a", "st-1", { sessionId: "sess-a", revealed: true }, "msg-1"]);
    expect(called("handleScheduledJobResult")[0]!.args).toEqual([{ sid: "sess-a", uid: "user-a", aslug: "desk" }, "job-1", { sessionId: "sess-a", revealed: true }]);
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

  it("gives progress the run's own session and its revealed tool card", async () => {
    expect((await runProgress(runA, { sessionId: "sess-a", toolLabel: "Searching" })).status).toBe(200);
    expect(called("handleRunProgress")[0]).toEqual({ fn: "handleRunProgress", args: [{ sessionId: "sess-a", toolLabel: "Searching", revealedProgress: true }] });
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

describe("a desk canvas result (webhook.ts forwardResult)", () => {
  it("fills the canvas with no request", async () => {
    const res = await postRunCallback(runA, own("/internal/desk-canvas/callback/cv-a"), { sessionId: "sess-a", status: "completed", result: "# done" });
    expect(res.status).toBe(200);
    expect(fillDeskCanvas).toHaveBeenCalledWith("cv-a", "# done");
    expect(fetchMock).not.toHaveBeenCalled();
    // As the run, as the route's gate enters it.
    expect(m.seenAs.at(-1)).toMatchObject({ kind: "run", userId: "user-a", sessionId: "sess-a" });
  });

  it("refuses a run that isn't generating that canvas, as its route does", async () => {
    const res = await postRunCallback(runA, own("/internal/desk-canvas/callback/cv-b"), { sessionId: "sess-a", status: "completed", result: "# done" });
    expect(res.status).toBe(404);
    expect(fillDeskCanvas).not.toHaveBeenCalled();
  });
});
