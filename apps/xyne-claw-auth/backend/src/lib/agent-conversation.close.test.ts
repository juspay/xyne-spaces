import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { EventEmitter } from "node:events";
import { currentPrincipal, enterAs } from "../acl/principal.js";

/**
 * A caller who leaves mid-turn (POST /agent-conversation) gets the data-plane run cancelled.
 * "close" fires from the socket's context, which has no principal, so the cancel must run as the
 * turn's own (the agent's run) or the backstop refuses its AgentRun lookup.
 */

const state = vi.hoisted(() => ({
  cancels: [] as Array<{ sessionId: string; principal: unknown }>,
  signal: undefined as AbortSignal | undefined,
  answer: undefined as Record<string, unknown> | undefined,
  /** Every pod's subscription, by channel. */
  subs: [] as Array<{ channel: string; on: import("node:events").EventEmitter }>,
  sent: [] as Array<{ channel: string; raw: string }>,
  finish: undefined as ((answer: Record<string, unknown>) => void) | undefined,
}));
const deliver = (channel: string, raw: string) => state.subs.filter((s) => s.channel === channel).forEach((s) => s.on.emit("message", channel, raw));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("xyne-claw-shared", () => ({ isAgentInvocableBy: () => true }));
vi.mock("../config.js", async () => ({ CONFIG: { internalUrl: "http://auth.invalid", sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findMany: vi.fn(async () => [{ id: "agent-1", slug: "colleague", name: "Colleague", orgId: "org-1", enabled: true, config: null, spacesAppId: "app-1" }]),
      findUnique: vi.fn(async () => ({ orgId: "org-1", slug: "colleague" })),
    },
  },
}));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("./spaces-agent-client.js", () => ({ findAgentInstall: vi.fn(async () => ({ botUserId: "bot-1" })) }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: vi.fn(async () => null),
      set: vi.fn(async () => "OK"),
      publish: async (channel: string, raw: string) => (state.sent.push({ channel, raw }), deliver(channel, raw), 1),
      duplicate: () => {
        const on = new EventEmitter();
        return Object.assign(on, { subscribe: async (channel: string) => state.subs.push({ channel, on }), disconnect: vi.fn() });
      },
    }),
  },
}));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: { listRunningByConversation: vi.fn(async () => []), findBySessionId: vi.fn(async () => null), finalize: vi.fn(async () => ({})) },
  chatMessageRepository: { create: vi.fn(async () => ({ id: "m1" })) },
}));
vi.mock("../repositories/agentRunRepository.js", () => ({ clawMetricsFields: () => ({}) }));
vi.mock("./agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })) }));
vi.mock("./message-queue.js", () => ({
  attachSlotSession: vi.fn(async () => undefined),
  getSlotOwner: vi.fn(async () => null),
  refreshSlot: vi.fn(async () => undefined),
  releaseSlot: vi.fn(async () => undefined),
  tryAcquireSlot: vi.fn(async () => "token-1"),
}));
vi.mock("./session-context.js", () => ({ setSession: vi.fn(async () => undefined) }));
vi.mock("./data-plane.js", () => ({ sealHeld: vi.fn(async (_owner: unknown, texts: string[]) => texts.map(() => "⟦ref:r_held⟧")) }));
vi.mock("./run-control.js", () => ({
  cancelRun: vi.fn(async (sessionId: string) => {
    state.cancels.push({ sessionId, principal: currentPrincipal() });
    return { status: 200, body: {} };
  }),
  interruptRun: vi.fn(async () => ({ status: 200, body: {} })),
  openRunStream: vi.fn(async (_body: unknown, opts: { signal: AbortSignal }) => {
    state.signal = opts.signal;
    return { ok: true, stream: {} };
  }),
}));
// The run streams until the caller leaves, or ends with state.answer.
vi.mock("./consume-claw-stream.js", () => ({
  consumeAlreadyOpenStream: vi.fn(() => state.answer ? Promise.resolve({ result: state.answer }) : new Promise((resolve) => {
    state.finish = (answer) => resolve({ result: answer });
    state.signal?.addEventListener("abort", () => resolve({ result: undefined }));
  })),
}));
vi.mock("./reveal-answer.js", () => ({
  storedAnswer: async (_sid: string, p: unknown) => p,
  revealForDelivery: async (_sid: string, p: Record<string, unknown>) => {
    if (String(p["result"]).includes("r_gone")) throw new Error("plane down");
    return { ...p, result: "The plan is ready" };
  },
}));

const { handleAgentConversationTurn, relayAgentConversationProgress } = await import("./agent-conversation.js");
const { agentRunRepository, chatMessageRepository } = await import("../repositories/index.js");
const { sealHeld } = await import("./data-plane.js");
const { setSession } = await import("./session-context.js");
const { openRunStream } = await import("./run-control.js");

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // As routes/webhook.ts mounts it: behind the Spaces service gate.
  app.post("/agent-conversation", (req, _res, next) => enterAs(req, { kind: "service", name: "xyne-spaces" }, next), handleAgentConversationTurn);
  server = app.listen(0);
  await new Promise<void>((r) => server.on("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("POST /agent-conversation: the caller leaves mid-turn", () => {
  it("cancels the run as the turn's agent run, not with no principal", async () => {
    const abort = new AbortController();
    const res = await fetch(`${base}/agent-conversation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentSlug: "colleague", workspaceId: "ws-1", conversationKey: "call-1", message: "hi" }),
      signal: abort.signal,
    });
    const reader = res.body!.getReader();
    await reader.read(); // the `started` frame: the run is dispatched
    abort.abort();
    await vi.waitFor(() => expect(state.cancels).toHaveLength(1));
    expect(state.cancels[0]!.sessionId).toMatch(/^conv-/);
    expect(state.cancels[0]!.principal).toMatchObject({ kind: "run", userId: "agent", ids: ["agent"], orgId: "org-1" });
  });

  it("holds the message sealed for its conversation: the session and the run carry the marker", async () => {
    await vi.waitFor(() => expect(sealHeld).toHaveBeenCalled());
    expect(sealHeld).toHaveBeenCalledWith(expect.objectContaining({ userId: "agent", agentId: "agent-1", conversationId: expect.stringMatching(/^agent-/) }), ["hi"], "held");
    expect(setSession).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ task: "⟦ref:r_held⟧" }));
    expect(openRunStream).toHaveBeenCalledWith(expect.objectContaining({ task: "⟦ref:r_held⟧" }), expect.anything());
  });
});

describe("POST /agent-conversation: the turn's text as it is written", () => {
  it("reaches the stream from whichever pod got it, before the run opened and after, once and in order", async () => {
    vi.mocked(openRunStream).mockImplementationOnce(async (body: unknown) => {
      await relayAgentConversationProgress(String((body as { sessionId: string }).sessionId), { textDelta: "The plan " });
      return { ok: true, stream: {} } as never;
    });
    state.sent.length = 0;
    const res = await fetch(`${base}/agent-conversation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentSlug: "colleague", workspaceId: "ws-1", conversationKey: "call-9", message: "hi" }),
    });
    await vi.waitFor(() => expect(state.finish).toBeDefined());
    const { channel, raw } = state.sent[0]!;
    expect(channel).toMatch(/^sealed:claw:agent-conv:conv-/);
    expect(raw).not.toContain("plan");
    deliver(channel, raw);
    deliver(channel, "plain");
    await relayAgentConversationProgress(channel.slice("sealed:claw:agent-conv:".length), { textDelta: "is ready" });
    state.finish!({ status: "completed", result: "⟦ref:r_answer⟧" });
    const deltas = [...(await res.text()).matchAll(/event: text\ndata: (.*)/g)].map((m) => JSON.parse(m[1]!).delta);
    expect(deltas).toEqual(["The plan ", "is ready"]);
  });
});

describe("POST /agent-conversation: the turn's answer", () => {
  it("is sent revealed and stored as it came", async () => {
    state.answer = { status: "completed", result: "⟦ref:r_answer⟧" };
    const res = await fetch(`${base}/agent-conversation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentSlug: "colleague", workspaceId: "ws-1", conversationKey: "call-2", message: "hi" }),
    });
    expect(await res.text()).toContain('"text":"The plan is ready"');
    await vi.waitFor(() => expect(agentRunRepository.finalize).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ result: "⟦ref:r_answer⟧" })));
    expect(chatMessageRepository.create).toHaveBeenLastCalledWith(expect.objectContaining({ role: "assistant", content: "⟦ref:r_answer⟧" }));
    expect(JSON.stringify([vi.mocked(chatMessageRepository.create).mock.calls, vi.mocked(agentRunRepository.finalize).mock.calls])).not.toContain("The plan is ready");
  });

  it("is an error frame, never the marker, when the data plane can't reveal it", async () => {
    state.answer = { status: "completed", result: "⟦ref:r_gone⟧" };
    const res = await fetch(`${base}/agent-conversation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentSlug: "colleague", workspaceId: "ws-1", conversationKey: "call-3", message: "hi" }),
    });
    const body = await res.text();
    expect(body).toContain("event: error");
    expect(body).not.toContain("r_gone");
    await vi.waitFor(() => expect(agentRunRepository.finalize).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ result: "⟦ref:r_gone⟧" })));
  });
});
