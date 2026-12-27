import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync } from "node:crypto";

/** claw-auth's calls to the runtime, Spaces, the data plane and the vault name the body they send (`bh`). */
process.env["ENCRYPTION_KEY"] = "00".repeat(32);
const claw = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const m = vi.hoisted(() => ({
  config: {
    clawServicePrivateKey: "", clawServiceKeyId: "claw-1", selfUrl: "http://claw-auth", internalUrl: "http://claw-auth",
    xyneClawUrl: "http://claw", spacesInternalUrl: "http://spaces", spacesBackendUrl: "http://spaces-public",
    clawDataPlaneUrl: "http://plane", clawEncryptionUrl: "http://vault",
  } as Record<string, unknown>,
  sent: [] as Array<{ url: string; init: { method?: string; headers: Record<string, string>; body?: unknown } }>,
}));
vi.mock("../config.js", () => ({ CONFIG: m.config }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), createTraceId: () => "t" }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, set: async () => "OK", setex: async () => "OK", del: async () => 0 }) } }));
vi.mock("../db.js", () => ({ prisma: { agent: { findFirst: async () => null, findUnique: async () => null }, agentRun: { findFirst: async () => null } } }));
vi.mock("../repositories/agentRepository.js", () => ({ agentRepository: { findBySlugVisibleTo: async () => ({ id: "agent-1", orgId: "org-1" }) } }));
vi.mock("./encryption-scope-token.js", async (original) => ({ ...(await original<object>()), runEncryptionScopeToken: () => "scope-jwt" }));
const keep = vi.hoisted(() => async (url: string, init: never) => {
  m.sent.push({ url, init });
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
});
vi.mock("./safe-fetch.js", async (original) => ({ ...(await original<object>()), internalFetch: keep, callbackFetch: keep }));
vi.mock("xyne-claw-shared/mcp/safe-fetch", async (original) => ({ ...(await original<object>()), configuredFetch: keep }));

m.config["clawServicePrivateKey"] = claw.privateKey.export({ type: "pkcs8", format: "pem" });

const claims = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as { aud: string; bh?: string };

beforeEach(() => {
  m.sent.length = 0;
});

describe("a call's assertion signs the body it is sent with", () => {
  it.each<[string, string, () => Promise<unknown>]>([
    ["a run's start", "xyne-claw", async () => (await import("./claw-fetch.js")).fetchClawRunWithRetry({ method: "POST", body: '{"task":"héllo"}' }, "t")],
    ["a streamed call", "xyne-claw", async () => (await import("./consume-claw-stream.js")).consumeClawStream({ url: "http://claw/run", body: { task: "t" }, handlers: {} } as never)],
    ["clearing a session", "xyne-claw", async () => (await import("./run-control.js")).clearSession({ conversationId: "c1" })],
    ["copying a session", "xyne-claw", async () => (await import("./run-control.js")).cloneSession({ sourceConversationId: "a", targetConversationId: "b", branchMode: "full" })],
    ["a judge", "xyne-claw", async () => (await import("../services/goalJudgeClient.js")).judgeGoalViaClaw({ condition: "done" } as never)],
    ["an uploaded session", "xyne-claw", async () => (await import("../services/sessionCurator.js")).distillSessionFile({ sessionId: "s1" } as never)],
    ["an attachment", "xyne-claw", async () => (await import("../routes/attachments.js")).forwardAttachmentIngest({ fileName: "a.pdf" })],
    ["a run's result", "xyne-spaces", async () => (await import("./internal-service-auth.js")).postRunCallback({} as never, "http://spaces/api/internal/x", { status: "completed" })],
    ["a conversation check", "xyne-spaces", async () => (await import("./conversation-access.js")).checkConversationAccess("c1", "u1")],
    ["a desk canvas", "xyne-spaces", async () => (await import("./desk-canvas-callback.js")).handleDeskCanvasCallback("canvas-1", { status: "completed", result: "r" }, "run-1")],
    ["an agent's service call", "xyne-spaces", async () => (await import("./spaces-agent-client.js")).serviceCall("POST", "/api/claw-agents/service/token", { appId: "app-1" })],
    ["a person's Spaces call", "xyne-spaces", async () => {
      const { spacesFetch } = await import("xyne-claw-shared/mcp/xyne-spaces-client");
      const { clawSessionSpacesAuth } = await import("./spaces-session.js");
      return spacesFetch("/api/x", { method: "POST", body: '{"q":1}' }, clawSessionSpacesAuth("session"));
    }],
    ["the data plane", "xyne-claw-data-plane", async () => (await import("./data-plane.js")).closeMcpSessions({ serverType: "github" })],
    ["a delivered file", "xyne-claw-data-plane", async () => (await import("./data-plane.js")).fileBytes({ runId: "r1", ref: "f1" }, 1000)],
    ["the vault", "xyne-claw-encryption", async () => (await import("./vault-shred.js")).shredConversation("u1", "org-1", "c1", ["ask-ai"])],
  ])("%s", async (_name, aud, send) => {
    // The replies here are empty: only what was sent is checked.
    await send().catch(() => undefined);
    expect(m.sent).toHaveLength(1);
    const { headers, body } = m.sent[0]!.init;
    expect(body).toEqual(expect.any(String));
    expect(claims(headers["x-service-assertion"]!)).toMatchObject({ aud, bh: createHash("sha256").update(body as string).digest("hex") });
  }, 60_000);

  it("a call without a body signs none", async () => {
    await (await import("./spaces-agent-client.js")).serviceCall("GET", "/api/claw-agents/x");
    await (await import("./run-control.js")).interruptRun("s1", "u1");
    expect(m.sent.map((s) => claims(s.init.headers["x-service-assertion"]!).bh)).toEqual([undefined, undefined]);
  }, 60_000);
});
