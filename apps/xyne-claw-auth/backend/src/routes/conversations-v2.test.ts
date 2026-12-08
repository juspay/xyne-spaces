import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

/**
 * T-08 — GET /claw/api/v2/conversations/:id/events, driven over a real socket.
 *
 * Boots the REAL router and reads the SSE bytes, so the lifecycle is what is
 * under test: the refusal happens before any header, the snapshot arrives, live
 * frames fan out, another user's frames do not, and a disconnect tears the
 * subscription down.
 *
 * Only the edges are stubbed: the ACL owner (Spaces), the live bus's Redis
 * transport, the repositories, and the verified-user accessor.
 */

const state = vi.hoisted(() => ({
  who: { userId: "u-1", orgId: "org-1", via: "session" } as
    | { userId: string; orgId?: string; via: string }
    | undefined,
  /** What the Spaces ACL answers. */
  access: "ok" as "ok" | "denied" | "unreachable",
  /** Whether the reader is a claw admin (debug-frame gate). */
  isAdmin: false,
  messages: [] as Array<Record<string, unknown>>,
  runs: [] as Array<Record<string, unknown>>,
}));

const probes = vi.hoisted(() => ({
  /** conversationId -> handlers, so a test can publish into the real route. */
  subscribers: new Map<string, Array<(e: unknown) => void>>(),
  unsubscribes: 0,
}));

vi.mock("../config.js", () => ({
  CONFIG: { spacesInternalUrl: "http://spaces.invalid", internalUrl: "http://claw.invalid" },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: (_q: unknown, _s: unknown, n: () => void) => n(),
  verifiedUser: vi.fn(() => state.who),
}));
vi.mock("../lib/conversation-access.js", () => ({
  conversationAccessError: vi.fn(async () => {
    if (state.access === "denied") return "You don't have access to that conversation";
    if (state.access === "unreachable") return "Could not verify access to that conversation — please try again";
    return null;
  }),
}));
vi.mock("../lib/live-conversation-bus.js", () => ({
  subscribeLive: vi.fn((conversationId: string, handler: (e: unknown) => void) => {
    const list = probes.subscribers.get(conversationId) ?? [];
    list.push(handler);
    probes.subscribers.set(conversationId, list);
    return () => {
      probes.unsubscribes += 1;
      const l = probes.subscribers.get(conversationId) ?? [];
      probes.subscribers.set(
        conversationId,
        l.filter((h) => h !== handler),
      );
    };
  }),
}));
vi.mock("../middleware/agent-acl.js", () => ({
  isClawAdmin: vi.fn(async () => state.isAdmin),
}));
vi.mock("../repositories/index.js", () => ({
  chatMessageRepository: { findByConversation: vi.fn(async () => state.messages) },
  agentRunRepository: { listByUser: vi.fn(async () => state.runs) },
}));

const { conversationsV2Router } = await import("./conversations-v2.js");

let baseUrl: string;
let listener: ReturnType<ReturnType<typeof express>["listen"]>;

beforeAll(async () => {
  const app = express();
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
  state.access = "ok";
  state.isAdmin = false;
  state.messages = [];
  state.runs = [];
  probes.subscribers.clear();
  probes.unsubscribes = 0;
});

/** Open the stream and read frames until `want` of them arrive (or it ends). */
async function openStream(conversationId = "conv-1", headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/claw/api/v2/conversations/${conversationId}/events`, {
    headers: { Accept: "text/event-stream", ...headers },
    signal: controller.signal,
  });
  const frames: Array<{ id?: string; event: string; data: Record<string, unknown> }> = [];
  const read = (async () => {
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
          const id = /^id: (.+)$/m.exec(block)?.[1];
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: ([\s\S]*)$/m.exec(block)?.[1];
          if (event && data) frames.push({ ...(id ? { id } : {}), event, data: JSON.parse(data) as Record<string, unknown> });
        }
      }
    } catch {
      /* aborted */
    }
  })();
  const waitFor = async (n: number, ms = 1500) => {
    const started = Date.now();
    while (frames.length < n && Date.now() - started < ms) await new Promise((r) => setTimeout(r, 15));
    return frames;
  };
  return { res, frames, waitFor, close: () => controller.abort(), read };
}

function publish(conversationId: string, evt: Record<string, unknown>): void {
  for (const h of probes.subscribers.get(conversationId) ?? []) h(evt);
}

describe("T-08 refuses before it streams", () => {
  it("403s a conversation the caller may not access — not an empty stream", async () => {
    // CA-070 wrote a 200 SSE header and then filtered, so "no access" and
    // "nothing happening" were indistinguishable.
    state.access = "denied";
    const res = await fetch(`${baseUrl}/claw/api/v2/conversations/conv-1/events`);
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).not.toContain("text/event-stream");
    await res.text();
  });

  it("fails CLOSED when the ACL owner cannot be reached", async () => {
    state.access = "unreachable";
    const res = await fetch(`${baseUrl}/claw/api/v2/conversations/conv-1/events`);
    expect(res.status).toBe(403);
    await res.text();
  });

  it("401s with no authenticated user", async () => {
    state.who = undefined;
    const res = await fetch(`${baseUrl}/claw/api/v2/conversations/conv-1/events`);
    expect(res.status).toBe(401);
    await res.text();
  });

  it("401s a run token — it names a run, not a reader", async () => {
    state.who = { userId: "u-1", orgId: "org-1", via: "run-token" };
    const res = await fetch(`${baseUrl}/claw/api/v2/conversations/conv-1/events`);
    expect(res.status).toBe(401);
    expect(String(((await res.json()) as { error?: unknown }).error)).toContain("run token");
  });

  it("subscribes to nothing when it refuses", async () => {
    state.access = "denied";
    const res = await fetch(`${baseUrl}/claw/api/v2/conversations/conv-1/events`);
    await res.text();
    expect(probes.subscribers.get("conv-1") ?? []).toHaveLength(0);
  });
});

describe("T-08 streams a conversation", () => {
  it("opens with a seq-numbered frame", async () => {
    const s = await openStream();
    const frames = await s.waitFor(1);
    expect(frames[0]!.event).toBe("open");
    expect(frames[0]!.data["conversationId"]).toBe("conv-1");
    expect(frames[0]!.id).toBe("1");
    s.close();
  });

  it("sends a snapshot so a mid-run joiner sees what already happened", async () => {
    state.messages = [{ id: "m-1", role: "assistant", content: "hi", status: "completed", userId: "u-1" }];
    state.runs = [{ chatMessageId: "m-1", toolInvocations: [{ toolName: "search" }] }];
    const s = await openStream();
    const frames = await s.waitFor(2);
    const snap = frames.find((f) => f.event === "snapshot")!;
    expect((snap.data["messages"] as unknown[])).toHaveLength(1);
    expect(snap.data["invocationsByMsgId"]).toMatchObject({ "m-1": [{ toolName: "search" }] });
    s.close();
  });

  it("pairs runs to messages by assistantMessageId ONLY", async () => {
    // The old route fell back to chronological index pairing, which handed one
    // agent's tool calls to another agent's reply in an interleaved thread.
    state.messages = [{ id: "m-1", role: "assistant", content: "a", userId: "u-1" }];
    state.runs = [{ chatMessageId: null, toolInvocations: [{ toolName: "unlinked" }] }];
    const s = await openStream();
    const frames = await s.waitFor(2);
    const snap = frames.find((f) => f.event === "snapshot")!;
    expect(snap.data["invocationsByMsgId"]).toEqual({});
    s.close();
  });

  it("fans out live frames, each with an increasing seq", async () => {
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", { type: "label", conversationId: "conv-1", userId: "u-1", toolLabel: "Searching…", ts: 1 });
    publish("conv-1", { type: "delta", conversationId: "conv-1", userId: "u-1", textDelta: "hello", ts: 2 });
    publish("conv-1", { type: "done", conversationId: "conv-1", userId: "u-1", status: "completed", ts: 3 });
    const frames = await s.waitFor(5);
    const types = frames.map((f) => f.event);
    expect(types).toContain("label");
    expect(types).toContain("text");
    expect(types).toContain("done");
    const seqs = frames.map((f) => Number(f.data["seq"]));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    s.close();
  });

  it("does NOT deliver another user's frames", async () => {
    // There is no `allRuns` mode any more: a reader sees the runs of the
    // conversation it was granted, not every user's.
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", { type: "label", conversationId: "conv-1", userId: "u-SOMEONE-ELSE", toolLabel: "secret", ts: 1 });
    publish("conv-1", { type: "label", conversationId: "conv-1", userId: "u-1", toolLabel: "mine", ts: 2 });
    const frames = await s.waitFor(3);
    expect(JSON.stringify(frames)).not.toContain("secret");
    expect(JSON.stringify(frames)).toContain("mine");
    s.close();
  });

  it("skips the snapshot on a resume, so the turn is not duplicated", async () => {
    state.messages = [{ id: "m-1", role: "assistant", content: "hi", userId: "u-1" }];
    const s = await openStream("conv-1", { "Last-Event-ID": "7" });
    const frames = await s.waitFor(1);
    expect(frames[0]!.event).toBe("open");
    expect(frames[0]!.data["resumed"]).toBe(true);
    // and it continues numbering from where the client left off
    expect(Number(frames[0]!.data["seq"])).toBe(8);
    expect(frames.find((f) => f.event === "snapshot")).toBeUndefined();
    s.close();
  });

  it("keeps streaming when the snapshot fails", async () => {
    // A failed snapshot is not a failed stream — a live run must still arrive.
    const { chatMessageRepository } = (await import("../repositories/index.js")) as unknown as {
      chatMessageRepository: { findByConversation: ReturnType<typeof vi.fn> };
    };
    chatMessageRepository.findByConversation.mockRejectedValueOnce(new Error("db down"));
    const s = await openStream();
    const frames = await s.waitFor(2);
    expect(frames.find((f) => f.event === "error")?.data["fatal"]).toBe(false);
    publish("conv-1", { type: "done", conversationId: "conv-1", userId: "u-1", status: "completed", ts: 1 });
    const after = await s.waitFor(3);
    expect(after.map((f) => f.event)).toContain("done");
    s.close();
  });
});

describe("T-08 cleans up after itself", () => {
  it("unsubscribes when the client disconnects", async () => {
    const s = await openStream();
    await s.waitFor(1);
    expect(probes.subscribers.get("conv-1") ?? []).toHaveLength(1);
    const before = probes.unsubscribes;
    s.close();
    // Wait on the real condition — the handler being gone — rather than the
    // counter, which a late teardown from an earlier stream can also bump.
    const started = Date.now();
    while ((probes.subscribers.get("conv-1") ?? []).length > 0 && Date.now() - started < 2000) {
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(probes.subscribers.get("conv-1") ?? []).toHaveLength(0);
    expect(probes.unsubscribes).toBeGreaterThan(before);
  });

  it("caps how many streams one user may hold open", async () => {
    const { MAX_STREAMS_PER_USER } = await import("./conversations-v2.js");
    const open: Array<{ close: () => void }> = [];
    for (let i = 0; i < MAX_STREAMS_PER_USER; i++) {
      const s = await openStream(`conv-cap-${i}`);
      await s.waitFor(1);
      open.push(s);
    }
    const res = await fetch(`${baseUrl}/claw/api/v2/conversations/conv-over/events`);
    expect(res.status).toBe(429);
    await res.text();
    for (const s of open) s.close();
  });
});

describe("driving-frame parity on the stream", () => {
  it("delivers a plan frame with its todos", async () => {
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", { type: "plan", conversationId: "conv-1", userId: "u-1", todos: [{ text: "step 1" }], title: "The plan", ts: 1 });
    const frames = await s.waitFor(3);
    const plan = frames.find((f) => f.event === "plan")!;
    expect(plan.data["todos"]).toEqual([{ text: "step 1" }]);
    expect(plan.data["title"]).toBe("The plan");
    s.close();
  });

  it("delivers an attachment ANNOUNCEMENT — metadata, never bytes", async () => {
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", {
      type: "attachment",
      conversationId: "conv-1",
      userId: "u-1",
      attachment: { fileName: "deck.pptx", mimeType: "application/vnd.ms-powerpoint", sizeBytes: 12345 },
      ts: 1,
    });
    const frames = await s.waitFor(3);
    const att = frames.find((f) => f.event === "attachment")!;
    expect(att.data["attachment"]).toMatchObject({ fileName: "deck.pptx", sizeBytes: 12345 });
    expect(JSON.stringify(att.data)).not.toContain("data:");
    s.close();
  });

  it("withholds debug frames from a non-admin reader", async () => {
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", { type: "debug", conversationId: "conv-1", userId: "u-1", debugEvent: { kind: "session_start", secret: "internals" }, ts: 1 });
    publish("conv-1", { type: "label", conversationId: "conv-1", userId: "u-1", toolLabel: "after", ts: 2 });
    const frames = await s.waitFor(3);
    expect(JSON.stringify(frames)).not.toContain("internals");
    expect(frames.map((f) => f.event)).toContain("label");
    s.close();
  });

  it("delivers debug frames to an admin reader", async () => {
    state.isAdmin = true;
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", { type: "debug", conversationId: "conv-1", userId: "u-1", debugEvent: { kind: "session_start" }, ts: 1 });
    const frames = await s.waitFor(3);
    expect(frames.find((f) => f.event === "debug")?.data["debugEvent"]).toMatchObject({ kind: "session_start" });
    s.close();
  });
});

describe("completion parity: done is the legacy complete, follow_ups its sibling", () => {
  it("passes the finalization payload through done", async () => {
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", {
      type: "done",
      conversationId: "conv-1",
      userId: "u-1",
      status: "completed",
      messageId: "amsg-1",
      userMessageId: "umsg-1",
      content: "The final answer, with citations.",
      pendingActions: [{ kind: "approve" }],
      followUpSuggestions: ["a?", "b?", "c?"],
      parts: [{ type: "text", text: "The final answer" }],
      attachments: [{ fileName: "deck.pptx", mimeType: "application/x" }],
      ts: 9,
    });
    const frames = await s.waitFor(3);
    const done = frames.find((f) => f.event === "done")!;
    expect(done.data).toMatchObject({
      status: "completed",
      messageId: "amsg-1",
      userMessageId: "umsg-1",
      content: "The final answer, with citations.",
      followUpSuggestions: ["a?", "b?", "c?"],
    });
    expect((done.data["attachments"] as unknown[])).toHaveLength(1);
    s.close();
  });

  it("delivers follow_ups as its own frame, bound to the message", async () => {
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", {
      type: "follow_ups",
      conversationId: "conv-1",
      userId: "u-1",
      suggestions: ["a?", "b?", "c?"],
      messageId: "amsg-1",
      ts: 1,
    });
    const frames = await s.waitFor(3);
    const fu = frames.find((f) => f.event === "follow_ups")!;
    expect(fu.data["suggestions"]).toEqual(["a?", "b?", "c?"]);
    expect(fu.data["messageId"]).toBe("amsg-1");
    s.close();
  });

  it("a cancelled run reads as done{status:cancelled} — the spec's folding", async () => {
    const s = await openStream();
    await s.waitFor(2);
    publish("conv-1", { type: "done", conversationId: "conv-1", userId: "u-1", status: "cancelled", ts: 1 });
    const frames = await s.waitFor(3);
    expect(frames.find((f) => f.event === "done")?.data["status"]).toBe("cancelled");
    s.close();
  });
});
