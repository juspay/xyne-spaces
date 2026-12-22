import { describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

const gcs = vi.hoisted(() => ({ objects: new Map<string, Buffer>() }));
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async (buf: Buffer, name: string) => void gcs.objects.set(name, buf)),
    listFiles: vi.fn(async (prefix: string) => [...gcs.objects.keys()].filter((k) => k.startsWith(prefix))),
    getFileBuffer: vi.fn(async (name: string) => gcs.objects.get(name)!),
  },
}));
vi.mock("../redis.js", () => ({ redisService: {} }));

describe("session archive identifiers", () => {
  it("accepts Claw store keys through the runtime's 128-character limit", async () => {
    const { isSafeConversationId } = await import("./sessions-archive.js");
    const sdlcConversationId =
      "chat-sdlc-setup-cmsegpz6z001usrtig8j2mko7-core_code_map-7acde1a5-86f1-431d-96bf-4b92d426a313";
    const storeKey = `${sdlcConversationId}_sdlc-agent`;

    expect(storeKey).toHaveLength(103);
    expect(isSafeConversationId(storeKey)).toBe(true);
    expect(isSafeConversationId("x".repeat(128))).toBe(true);
    expect(isSafeConversationId("x".repeat(129))).toBe(false);
    expect(isSafeConversationId("unsafe/path")).toBe(false);
  });
});

describe("session archive: transcripts are sealed only", () => {
  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    const { sessionsArchiveRouter } = await import("./sessions-archive.js");
    const { enterAs } = await import("../acl/principal.js");
    // As the runtime, as requireRuntime enters it at the mount (http/routes.ts).
    const app = express()
      .use(express.json())
      .use((req, _res, next) => enterAs(req, { kind: "service", name: "xyne-claw" }, next))
      .use(sessionsArchiveRouter);
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    } finally {
      server.close();
    }
  }
  const file = (path: string, text: string) => ({ path, contentBase64: Buffer.from(text).toString("base64") });

  it("archives a sealed transcript and debug runs, but never a plaintext one", async () => {
    gcs.objects.clear();
    const res = await call("POST", "/archive", {
      conversationId: "conv-one-0001",
      files: [file("1_s.jsonl.enc", "sealed"), file("debug/run-1/events.jsonl", "{}"), file("planted.jsonl", '{"type":"session"}')],
    });
    expect(res).toMatchObject({ status: 200, json: { uploaded: 2 } });
    expect([...gcs.objects.keys()].sort()).toEqual(["claw-sessions/conv-one-0001/1_s.jsonl.enc", "claw-sessions/conv-one-0001/debug/run-1/events.jsonl"]);
  });

  it("restores without a plaintext transcript already in the bucket", async () => {
    gcs.objects.clear();
    gcs.objects.set("claw-sessions/conv-two-0002/1_s.jsonl.enc", Buffer.from("sealed"));
    gcs.objects.set("claw-sessions/conv-two-0002/planted.jsonl", Buffer.from('{"type":"session"}'));
    gcs.objects.set("claw-sessions/conv-two-0002/debug/run-1/events.jsonl", Buffer.from("{}"));
    const res = await call("GET", "/restore/conv-two-0002");
    expect((res.json["files"] as Array<{ path: string }>).map((f) => f.path)).toEqual(["1_s.jsonl.enc", "debug/run-1/events.jsonl"]);
  });

  it("refuses a path spelled to pass as nested", async () => {
    const res = await call("POST", "/archive", { conversationId: "conv-one-0001", files: [file("./planted.jsonl", "{}")] });
    expect(res.status).toBe(400);
  });
});
