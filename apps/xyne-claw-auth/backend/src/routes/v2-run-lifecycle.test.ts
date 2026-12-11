import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

/**
 * The v2 pair, together: POST /claw/api/v2/runs starts a turn, GET
 * /claw/api/v2/conversations/:id/events is where its output arrives.
 *
 * Unlike the two per-route suites, NOTHING between them is faked here: the real
 * runs-v2 route runs the real canonical path and the REAL chat-run-record over
 * an in-memory message store, and the real T-08 route reads that same store for
 * its snapshot. The live bus is one in-memory emitter shared by both sides, so
 * "the runtime posted progress" is one publish call — exactly what the internal
 * agent-chat progress handler does in production.
 *
 * What this pins that neither suite can alone: the ids in the 202 are the ids
 * the stream shows. A client that starts a run and opens the stream sees ITS
 * user message, ITS placeholder, and frames for ITS run — with nothing
 * hand-copied between the two routes.
 */

const state = vi.hoisted(() => ({
  who: { userId: "u-1", orgId: "org-1", via: "session" } as { userId: string; orgId?: string; via: string } | undefined,
}));

const probes = vi.hoisted(() => ({
  startRun: [] as Array<Record<string, unknown>>,
  /** The in-memory ChatMessage store BOTH routes see. */
  messages: [] as Array<Record<string, unknown>>,
  runRows: [] as Array<Record<string, unknown>>,
  /** The shared in-memory live bus. */
  bus: new Map<string, Array<(e: unknown) => void>>(),
}));

vi.mock("../config.js", () => ({
  CONFIG: { internalUrl: "http://claw.invalid", spacesInternalUrl: "http://spaces.invalid", xyneClawUrl: "http://claw.local" },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: (_q: unknown, _s: unknown, n: () => void) => n(),
  verifiedUser: vi.fn(() => state.who),
}));
vi.mock("../middleware/pin-user-id-param.js", () => ({
  getRequesterAliases: vi.fn(() => []),
}));
vi.mock("../lib/conversation-access.js", () => ({
  conversationAccessError: vi.fn(async () => null),
}));
vi.mock("xyne-claw-shared", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  isAgentInvocableBy: vi.fn(() => true),
}));
vi.mock("../repositories/index.js", () => {
  let seq = 0;
  return {
    agentRepository: {
      findBySlugVisibleTo: vi.fn(async (slug: string) => ({ id: "agent-1", slug, orgId: "org-1", config: null })),
    },
    chatAttachmentRepository: {
      findManyByIdsForUser: vi.fn(async (ids: string[]) => ids.map((id) => ({ id }))),
      linkToMessage: vi.fn(async () => ({})),
    },
    chatMessageRepository: {
      create: vi.fn(async (data: Record<string, unknown>) => {
        seq += 1;
        const row = { id: `msg-${seq}`, createdAt: new Date(), ...data };
        probes.messages.push(row);
        return row;
      }),
      update: vi.fn(async () => ({})),
      findByConversation: vi.fn(async (conversationId: string) =>
        probes.messages.filter((m) => m["conversationId"] === conversationId),
      ),
      latestLocalFolderContext: vi.fn(async () => null),
    },
    agentRunRepository: {
      start: vi.fn(async (row: Record<string, unknown>) => {
        probes.runRows.push(row);
        return {};
      }),
      failIfRunning: vi.fn(async () => 0),
      listByUser: vi.fn(async () => probes.runRows),
    },
  };
});
vi.mock("../redis.js", () => {
  const store = new Map<string, string>();
  const known: Record<string, unknown> = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, ...rest: unknown[]) => {
      if (rest.includes("NX") && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    },
    publish: async () => 0,
  };
  const conn = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : async () => null), has: () => true });
  return { redisService: { getConnection: () => conn } };
});
vi.mock("../lib/live-conversation-bus.js", () => ({
  publishLiveEvent: vi.fn((conversationId: string, evt: unknown) => {
    for (const h of probes.bus.get(conversationId) ?? []) h(evt);
  }),
  subscribeLive: vi.fn((conversationId: string, handler: (e: unknown) => void) => {
    const list = probes.bus.get(conversationId) ?? [];
    list.push(handler);
    probes.bus.set(conversationId, list);
    return () => probes.bus.set(conversationId, (probes.bus.get(conversationId) ?? []).filter((h) => h !== handler));
  }),
}));
vi.mock("../lib/start-run.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  startRun: vi.fn(async (input: Record<string, unknown>) => {
    probes.startRun.push(input);
    return { ok: true, sessionId: String((input["body"] as Record<string, unknown>)["sessionId"] ?? "sess-x") };
  }),
}));
vi.mock("../lib/sdlc-repository-context.js", () => ({
  resolveSdlcRepositoryForUser: vi.fn(async () => ({ ok: true, repository: null })),
  resolveSdlcHubContextForUser: vi.fn(async () => undefined),
}));
vi.mock("../services/storageService.js", () => ({
  // The storage client builds itself from CONFIG at import time; hydration only
  // needs bytes back.
  gcsService: { getFileBuffer: vi.fn(async () => Buffer.from("file-bytes")) },
}));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findFirst: vi.fn(async () => null) }, chatAttachment: { findMany: vi.fn(async () => []) } } }));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull") }, PrismaClient: class {} }));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-u1"),
  ensureUserExists: vi.fn(async () => null),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
}));
vi.mock("../surfaces/messaging/plugin.js", () => ({ MESSAGING_CHANNEL_KEYS: ["whatsapp", "whatsapp-cloud"] }));
vi.mock("../lib/data-plane.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  cancelDataPlaneRun: vi.fn(async () => undefined),
}));
vi.mock("../lib/service-assertion.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  serviceAuthHeaders: vi.fn(() => ({})),
}));

const { runsV2Router } = await import("./runs-v2.js");
const { conversationsV2Router } = await import("./conversations-v2.js");
const { publishLiveEvent } = await import("../lib/live-conversation-bus.js");

let baseUrl: string;
let listener: ReturnType<ReturnType<typeof express>["listen"]>;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/claw/api/v2/runs", runsV2Router);
  app.use("/claw/api/v2/conversations", conversationsV2Router);
  listener = app.listen(0);
  await new Promise<void>((r) => listener.on("listening", () => r()));
  const addr = listener.address();
  baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((r) => listener.close(() => r()));
});

beforeEach(() => {
  state.who = { userId: "u-1", orgId: "org-1", via: "session" };
  probes.startRun.length = 0;
  probes.messages.length = 0;
  probes.runRows.length = 0;
  probes.bus.clear();
});

async function startRun() {
  const res = await fetch(`${baseUrl}/claw/api/v2/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "helper", input: { text: "do the thing" }, source: { type: "chat" } }),
  });
  const body = (await res.json()) as { data: Record<string, unknown> };
  return { status: res.status, data: body.data };
}

async function readStream(conversationId: string, wantFrames: number) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/claw/api/v2/conversations/${conversationId}/events`, {
    headers: { Accept: "text/event-stream" },
    signal: controller.signal,
  });
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  void (async () => {
    if (!res.body) return;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: ([\s\S]*)$/m.exec(block)?.[1];
          if (event && data) frames.push({ event, data: JSON.parse(data) as Record<string, unknown> });
        }
      }
    } catch {
      /* aborted */
    }
  })();
  const started = Date.now();
  while (frames.length < wantFrames && Date.now() - started < 2000) await new Promise((r) => setTimeout(r, 15));
  controller.abort();
  return frames;
}

describe("start a run, then read it — the v2 lifecycle, end to end", () => {
  it("the ids in the 202 are the ids the stream's snapshot shows", async () => {
    const { status, data } = await startRun();
    expect(status).toBe(202);
    const conversationId = String(data["conversationId"]);

    const frames = await readStream(conversationId, 2);
    const snapshot = frames.find((f) => f.event === "snapshot")!;
    const ids = (snapshot.data["messages"] as Array<{ id: string; role: string; status: string | null }>).map((m) => m.id);
    expect(ids).toContain(data["userMessageId"]);
    expect(ids).toContain(data["assistantMessageId"]);
    const placeholder = (snapshot.data["messages"] as Array<{ id: string; role: string; status: string | null }>).find(
      (m) => m.id === data["assistantMessageId"],
    )!;
    expect(placeholder.role).toBe("assistant");
    expect(placeholder.status).toBe("running");
  });

  it("the dispatched run and the 202 agree on one runId, and the row exists", async () => {
    const { data } = await startRun();
    expect(probes.runRows).toHaveLength(1);
    expect(probes.runRows[0]!["sessionId"]).toBe(data["runId"]);
    expect((probes.startRun[0]!["body"] as Record<string, unknown>)["sessionId"]).toBe(data["runId"]);
  });

  it("progress published for the conversation arrives as live frames after the snapshot", async () => {
    const { data } = await startRun();
    const conversationId = String(data["conversationId"]);

    const framesPromise = readStream(conversationId, 5);
    // Give the stream a beat to connect and snapshot, then play the runtime.
    await new Promise((r) => setTimeout(r, 120));
    publishLiveEvent(conversationId, { type: "label", conversationId, userId: "u-1", toolLabel: "Searching…", ts: 1 });
    publishLiveEvent(conversationId, { type: "delta", conversationId, userId: "u-1", textDelta: "part", ts: 2 });
    publishLiveEvent(conversationId, { type: "done", conversationId, userId: "u-1", status: "completed", ts: 3 });

    const frames = await framesPromise;
    const order = frames.map((f) => f.event);
    expect(order[0]).toBe("open");
    expect(order[1]).toBe("snapshot");
    expect(order.slice(2)).toEqual(["label", "text", "done"]);
  });

  it("another user starting a turn in their own conversation leaks nothing into this stream", async () => {
    const mine = await startRun();
    state.who = { userId: "u-2", orgId: "org-1", via: "session" };
    const theirs = await startRun();
    expect(theirs.data["conversationId"]).not.toBe(mine.data["conversationId"]);

    state.who = { userId: "u-1", orgId: "org-1", via: "session" };
    const frames = await readStream(String(mine.data["conversationId"]), 2);
    const snapshot = frames.find((f) => f.event === "snapshot")!;
    const ids = (snapshot.data["messages"] as Array<{ id: string }>).map((m) => m.id);
    expect(ids).toContain(mine.data["userMessageId"]);
    expect(ids).not.toContain(theirs.data["userMessageId"]);
  });
});
