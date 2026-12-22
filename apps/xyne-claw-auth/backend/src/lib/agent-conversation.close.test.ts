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
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("xyne-claw-shared", () => ({ isAgentInvocableBy: () => true }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://auth.invalid" } }));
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
      duplicate: () => Object.assign(new EventEmitter(), { subscribe: vi.fn(async () => 1), disconnect: vi.fn() }),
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
// The run streams until the caller leaves.
vi.mock("./consume-claw-stream.js", () => ({
  consumeAlreadyOpenStream: vi.fn(() => new Promise((resolve) => state.signal?.addEventListener("abort", () => resolve({ result: undefined })))),
}));

const { handleAgentConversationTurn } = await import("./agent-conversation.js");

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
});
