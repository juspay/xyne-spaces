/**
 * The data-plane shim end to end: claim through a fake claw-auth and data plane (real HTTP on
 * loopback), then pi-ai's own clients calling the run's shim, as resolveModel sets them up.
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { completeSimple, type Model } from "@earendil-works/pi-ai";
import { refOf, sliceOutsideMarkers } from "../src/markers.js";

vi.mock("../src/service-assertion.js", async (original) => ({
  ...(await original<object>()),
  serviceAuthHeaders: (method: string, path: string, opts: { aud?: string } = {}) => ({ "x-service-assertion": `${opts.aud ?? "xyne-claw-auth"} ${method} ${path}` }),
  signerFor: () => () => ({}),
  signSandboxCall: () => ({}),
}));
// Every export stubbed: nothing here reaches a bucket.
vi.mock("../src/storage.js", async (original) => Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, async () => undefined])));
vi.mock("../src/run-credentials.js", async (original) => ({
  ...(await original<object>()),
  clawAuthHeaders: (_m: string, _u: string, token?: string) => ({ "x-session-token": token ?? "" }),
  withRunSessionToken: (_token: string, fn: () => unknown) => fn(),
  currentRunSessionToken: () => undefined,
}));

type Seen = { path: string; headers: IncomingMessage["headers"]; body: string };
let seen: Seen[] = [];
/** Saved results by name, as the fake data plane keeps them (files/save). */
const savedFiles = new Map<string, string>();
let podKey: KeyObject | undefined;
let llmReply: (body: Record<string, unknown>) => { status: number; type: string; body: string };
let toolReply: (body: Record<string, unknown>) => { status: number; type: string; body: string } | Promise<{ status: number; type: string; body: string }> = () => ({ status: 500, type: "application/json", body: "{}" });

/** The answer to a release, and to a ticket request when not the usual one. */
let releaseReply = () => json(200, { ok: true });
let ticketReply: (() => { status: number; type: string; body: string }) | undefined;
/** The MCP servers a run is given. */
let mcpServers: unknown[] = [];
let sandboxReply: (path: string) => { status: number; type: string; body: string } = () => json(500, {});

function listen(handler: (req: IncomingMessage, body: string) => { status: number; type: string; body: string } | Promise<{ status: number; type: string; body: string }>): Promise<Server> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ path: req.url ?? "", headers: req.headers, body });
      const out = await handler(req, body);
      res.writeHead(out.status, { "content-type": out.type }).end(out.body);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** The pod's proof: signed by the key it claimed with, over this exact request. */
function checkProof(req: IncomingMessage, body: string): void {
  const [h, p, sig] = String(req.headers["x-claw-run-proof"]).split(".");
  expect(verify("sha256", Buffer.from(`${h}.${p}`), { key: podKey!, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
  const claims = JSON.parse(Buffer.from(p!, "base64url").toString());
  expect(claims).toMatchObject({ run: "run_1", htm: "POST", htu: req.url, bh: createHash("sha256").update(body).digest("base64url") });
}

const json = (status: number, v: unknown) => ({ status, type: "application/json", body: JSON.stringify(v) });
const sse = (frames: Array<[string | null, unknown]>) => ({
  status: 200,
  type: "text/event-stream",
  body: frames.map(([e, d]) => `${e ? `event: ${e}\n` : ""}data: ${typeof d === "string" ? d : JSON.stringify(d)}\n\n`).join(""),
});

let plane: Server;
let auth: Server;
let dp: typeof import("../src/data-plane.js");

beforeAll(async () => {
  plane = await listen((req, body) => {
    if (req.url === "/v1/runs/claim") {
      podKey = createPublicKey(JSON.parse(body).podKey);
      return json(200, { leaseUntil: 1 });
    }
    // A file's proof covers the header that names its call, not the bytes.
    checkProof(req, String(req.headers["x-claw-sandbox-file"] ?? body));
    if (req.url === "/v1/sandbox/file") return json(200, { inline: { ref: "r_file", marker: "⟦ref:r_file⟧", facts: { chars: body.length, tokens: 1, empty: false } }, chars: body.length });
    if (req.url === "/v1/runs/end") return json(200, { ok: true });
    if (req.url === "/v1/runs/release") return releaseReply();
    if (req.url === "/v1/decide") return json(200, { answers: { ...Object.fromEntries(Object.keys(JSON.parse(body).request?.questions ?? {}).map((q) => [q, { type: "noul", noul: 0.02 }])), multiStep: { type: "noul", noul: 0.91 }, pii: { type: "noul", noul: body.includes("salary") ? 0.97 : 0.02 } } });
    if (req.url === "/v1/refs/seal") {
      const items = (JSON.parse(body).items as Array<{ text: string }>).map((it, i) => {
        const ref = `r_${String(i).padStart(24, "e")}`;
        return { ref, marker: `⟦ref:${ref}⟧`, facts: { chars: it.text.length, tokens: 1, empty: false } };
      });
      return json(200, { items });
    }
    if (req.url?.startsWith("/v1/sandbox/")) return sandboxReply(req.url);
    if (req.url === "/v1/tool") return toolReply(JSON.parse(body));
    if (req.url === "/v1/files/save") {
      const { ref: id, name } = JSON.parse(body) as { ref: string; name: string };
      savedFiles.set(name, id);
      return json(200, { name });
    }
    if (req.url === "/v1/read") return json(200, { page: { ref: REF, marker: MARKER, facts: { chars: 20, tokens: 5, empty: false } }, totalLines: 30, nextOffset: 8, firstLine: 5, lastLine: 7, clipped: false });
    if (req.url === "/v1/grep") {
      return json(200, { output: { ref: "r_0000000000000000000000ab", marker: "⟦ref:r_0000000000000000000000ab⟧", facts: { chars: 40, tokens: 10, empty: false } }, matches: 3, truncated: false, clipped: false });
    }
    if (req.url === "/v1/measure" && JSON.parse(body).texts) {
      // The second text is one the run may not open.
      return json(200, { items: [], texts: (JSON.parse(body).texts as string[]).map((_, i) => (i === 0 ? { chars: 20_000, tokens: 5000, empty: false } : null)) });
    }
    if (req.url === "/v1/measure") return json(200, { items: [{ chars: 9, tokens: 3, empty: false }] });
    if (req.url === "/v1/texts/write") return json(200, { id: TEXT, version: 2, marker: `⟦text:${TEXT}⟧`, facts: { chars: 120, tokens: 30, empty: false }, created: false });
    if (req.url === "/v1/texts/propose") return json(200, { id: TEXT, version: 9, base: 8, versionMarker: `⟦text:${TEXT}@9⟧`, diff: { added: 4, removed: 1 } });
    if (req.url === "/v1/texts/blob") return JSON.parse(body).id === TEXT ? json(200, { id: TEXT, version: 1, data: Buffer.from("#!/bin/sh\necho hi\n").toString("base64") }) : json(403, { error: "text-not-allowed" });
    return llmReply(JSON.parse(body));
  });
  auth = await listen((req) =>
    req.url?.includes("/mcp/") ? json(200, { success: true, data: mcpServers }) :
    ticketReply?.() ?? json(200, { success: true, data: { runId: "run_1", claimTicket: "t1", platformCredentialRef: "r_platform", classifierCredentialRef: "r_classifier", task: { ref: "r_000000000000000000000task", facts: { chars: 12, tokens: 3, empty: false }, command: "/spec" } } }),
  );
  process.env["CLAW_DATA_PLANE_URL"] = `http://127.0.0.1:${(plane.address() as AddressInfo).port}`;
  process.env["XYNE_CLAW_AUTH_URL"] = `http://127.0.0.1:${(auth.address() as AddressInfo).port}`;
  dp = await import("../src/data-plane.js");
});

afterAll(() => {
  plane.close();
  auth.close();
});

beforeEach(() => {
  seen = [];
});

const REF = "r_000000000000000000000001";
const TEXT = "t_0123456789abcdef01234567";
const MARKER = `⟦ref:${REF}⟧`;

function model(api: "anthropic-messages" | "openai-completions", baseUrl: string): Model<typeof api> {
  return {
    id: "m",
    name: "m",
    api,
    provider: "test",
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 100_000,
    maxTokens: 1000,
  } as Model<typeof api>;
}

describe("a run waiting on something other than the data plane", () => {
  it("makes a call every 30 seconds until it ends; a refused one doesn't fail it", async () => {
    const beats = () => seen.filter((c) => c.path === "/v1/sandbox/may-push").length;
    const every = vi.spyOn(globalThis, "setInterval");
    const stop = vi.spyOn(globalThis, "clearInterval");
    try {
      await dp.withDataPlaneRun("sess-wait", "tok", async () => {
        const at = every.mock.calls.findIndex(([, ms]) => ms === 30_000);
        const tick = every.mock.calls[at]![0] as () => void;
        const timer = every.mock.results[at]!.value;
        for (const [n, reply] of [json(200, { mayPush: false }), json(503, { error: "unavailable" }), json(200, { mayPush: false })].entries()) {
          sandboxReply = () => reply;
          tick();
          await vi.waitFor(() => expect(beats()).toBe(n + 1));
        }
        expect(stop).not.toHaveBeenCalledWith(timer);
      });
      expect(stop).toHaveBeenCalledWith(every.mock.results[every.mock.calls.findIndex(([, ms]) => ms === 30_000)]!.value);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

/** A kubeconfig whose only cluster refuses connections. */
function kubeconfigToNowhere(): string {
  const file = join(mkdtempSync(join(tmpdir(), "kube-")), "config");
  writeFileSync(file, JSON.stringify({
    apiVersion: "v1",
    kind: "Config",
    "current-context": "none",
    clusters: [{ name: "none", cluster: { server: "https://127.0.0.1:1" } }],
    users: [{ name: "none", user: {} }],
    contexts: [{ name: "none", context: { cluster: "none", user: "none" } }],
  }));
  return file;
}

describe("an address a browser tool opens", () => {
  it.each(["open-url", "sandbox-pw-navigate"])("is judged at the data plane before %s opens it", async (slug) => {
    // The direct xor key is for searches, not for this.
    vi.stubEnv("XYNE_COLLEAGUE_CALL_XOR_API_KEY", "unused");
    // The whole address is judged, to its end.
    const url = `https://example.com/${slug}?from=${"1.".repeat(4_000)}&about=salary`;
    try {
      await dp.withDataPlaneRun("sess-browser", "tok", async () => {
        const { loadCustomTools } = await import("../src/custom-tools.js");
        const { tools } = loadCustomTools(
          { sandboxRepo: "browser", tools: { custom: ["sandbox-pw-navigate"] } },
          { userId: "u", conversationId: "conv-browser", agentSlug: "a" },
          { sessionId: "sess-browser", sessionToken: "tok" },
        );
        const result = await tools.find((t) => t.name === slug)!.execute("call-1", { url }, undefined, undefined, {} as never);
        expect(JSON.stringify(result)).toMatch(/Error: Blocked: .*PII/);
      });
    } finally {
      vi.unstubAllEnvs();
    }
    const asked = seen.filter((s) => s.path === "/v1/decide");
    expect(asked).toHaveLength(1);
    expect(JSON.parse(asked[0]!.body)).toMatchObject({ credential: "r_classifier", request: { state: expect.stringContaining(url) } });
    expect(seen.some((s) => s.path.includes("/surface/call"))).toBe(false);
  });
});

describe("a sandbox's git list", () => {
  const request = { profileKey: "team", ns: "n", claim: "c", tpl: "t", exp: 1_900_000_000 };

  it("is asked for as the run, with its proof (checkProof), and the answer comes back as it is", async () => {
    sandboxReply = () => json(200, { token: "a.b.c", mayPush: false, reason: "not-listed" });
    await dp.withDataPlaneRun("sess-sbx", "tok", async () => {
      expect(await dp.sealSandboxClaim(dp.requireRun(), request)).toEqual({ token: "a.b.c", mayPush: false, reason: "not-listed" });
      expect(seen.at(-1)).toMatchObject({ path: "/v1/sandbox/seal-for-claim", body: JSON.stringify(request) });
      expect(seen.at(-1)!.headers["x-service-assertion"]).toBe("xyne-claw-data-plane POST /v1/sandbox/seal-for-claim");
    });
  });

  it("may-push is asked once per run; a refusal counts as no", async () => {
    for (const [reply, answer] of [[json(200, { mayPush: true }), { mayPush: true }], [json(503, { error: "down" }), { mayPush: false }]] as const) {
      sandboxReply = () => reply;
      seen = [];
      await dp.withDataPlaneRun("sess-sbx", "tok", async () => {
        expect(await dp.requireRun().push.get()).toEqual(answer);
        expect(await dp.requireRun().push.get()).toEqual(answer);
      });
      expect(seen.filter((s) => s.path === "/v1/sandbox/may-push").map((s) => s.body)).toEqual(["{}"]);
    }
  });

  it("an agent the run called asks as the run, for its own profile; a refusal makes no sandbox and is passed on", async () => {
    sandboxReply = (path) => (path.endsWith("may-push") ? json(200, { mayPush: true }) : json(400, { error: "tpl is not the template of this profile" }));
    const { loadCustomTools } = await import("../src/custom-tools.js");
    const { withRunSessionToken } = await import("../src/run-credentials.js");
    vi.stubEnv("KATA_ROUTER_URL", "http://127.0.0.1:1");
    // Never this machine's own cluster login.
    vi.stubEnv("KUBECONFIG", kubeconfigToNowhere());
    try {
      await dp.withDataPlaneRun("sess-sbx", "tok", () =>
        withRunSessionToken("callee-token", async () => {
          const { tools } = loadCustomTools(
            { sandboxRepo: "browser", tools: { custom: ["sandbox-create"] } },
            { userId: "u", conversationId: "conv-1", agentSlug: "callee" },
            { sessionId: "sess-sbx", sessionToken: "callee-token" },
          );
          const result = JSON.stringify(await tools.find((t) => t.name === "sandbox-create")!.execute("call-1", {}, undefined, undefined, {} as never).catch((err: unknown) => String(err)));
          expect(result).toContain("/v1/sandbox/seal-for-claim: 400 tpl is not the template of this profile");
        }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
    const asked = seen.filter((s) => s.path === "/v1/sandbox/seal-for-claim").map((s) => JSON.parse(s.body));
    expect(asked).toEqual([expect.objectContaining({ profileKey: "browser" })]);
    expect(asked[0]).not.toHaveProperty("repos");
  });
});

describe("data-plane shim", () => {
  it("claims with this pod's key and carries pi-ai's Anthropic call to /v1/llm", async () => {
    let request: Record<string, unknown> = {};
    llmReply = (b) => {
      request = b;
      return sse([
        ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: "m", usage: { input_tokens: 3, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["claw_ref", { type: "claw_ref", ref: REF, facts: { chars: 11, tokens: 3, empty: false }, at: { index: 0 } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: MARKER } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }],
        ["message_stop", { type: "message_stop" }],
      ]);
    };
    await dp.withDataPlaneRun("sess-1", "session-token", async () => {
      const run = dp.currentDataPlaneRun()!;
      expect(run.platformCredentialRef).toBe("r_platform");
      expect(seen[0]!.headers["x-session-token"]).toBe("session-token");
      const msg = await completeSimple(model("anthropic-messages", run.baseUrl), { messages: [{ role: "user", content: "⟦ref:r_00000000000000000000000a⟧", timestamp: 0 }] }, { apiKey: "r_00000000000000000000cred" });
      expect(msg.stopReason).toBe("stop");
      expect(msg.content).toEqual([expect.objectContaining({ type: "text", text: MARKER })]);
      expect(run.facts.get(REF)).toEqual({ chars: 11, tokens: 3, empty: false });
    });
    expect(request).toMatchObject({ api: "anthropic-messages", path: "/v1/messages", credential: "r_00000000000000000000cred" });
    expect(JSON.stringify(request["request"])).toContain("⟦ref:r_00000000000000000000000a⟧");
    const headers = request["headers"] as Record<string, string>;
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers["anthropic-version"]).toBeDefined();
    expect(seen.at(-1)!.path).toBe("/v1/runs/end");
  });

  it("carries a Chat Completions stream and drops the claw_ref events", async () => {
    llmReply = () =>
      sse([
        [null, { id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { role: "assistant" } }] }],
        ["claw_ref", { type: "claw_ref", ref: REF, facts: { chars: 5, tokens: 2, empty: false }, at: { choice: 0, field: "content" } }],
        [null, { id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { content: MARKER } }] }],
        [null, { id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }],
        [null, "[DONE]"],
      ]);
    await dp.withDataPlaneRun("sess-2", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const msg = await completeSimple(model("openai-completions", run.baseUrl), { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "r_platform" });
      expect(msg.content).toEqual([expect.objectContaining({ type: "text", text: MARKER })]);
      expect(run.facts.get(REF)?.chars).toBe(5);
    });
    const llm = JSON.parse(seen.find((s) => s.path === "/v1/llm")!.body);
    expect(llm).toMatchObject({ api: "openai-completions", path: "/chat/completions", credential: "r_platform" });
  });

  it("turns the reply-step header into `reply` and drops the claw_stream event", async () => {
    let request: Record<string, unknown> = {};
    llmReply = (b) => {
      request = b;
      return sse([
        ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: "m", usage: { input_tokens: 3, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: MARKER } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_stop", { type: "message_stop" }],
        ["claw_stream", { type: "claw_stream", delivered: true, pieces: 1 }],
      ]);
    };
    await dp.withDataPlaneRun("sess-4", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const msg = await completeSimple(model("anthropic-messages", run.baseUrl), { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "r_00000000000000000000cred", headers: { [dp.REPLY_STEP_HEADER]: "7" } });
      expect(msg.stopReason).toBe("stop");
      expect(msg.content).toEqual([expect.objectContaining({ type: "text", text: MARKER })]);
    });
    expect(request["reply"]).toEqual({ step: 7 });
    expect((request["headers"] as Record<string, string>)[dp.REPLY_STEP_HEADER]).toBeUndefined();
  });

  it("tells the call's watcher that output is arriving, and keeps the client's connection busy with it", async () => {
    llmReply = () => {
      const reply = sse([
        ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: "m", usage: { input_tokens: 3, output_tokens: 0 } } }],
        ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: MARKER } }],
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        ["message_stop", { type: "message_stop" }],
      ]);
      return { ...reply, body: reply.body.replace("event: content_block_delta", ": claw_progress\n\n: claw_progress\n\nevent: content_block_delta") };
    };
    await dp.withDataPlaneRun("sess-progress", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const [mine, other] = [vi.fn(), vi.fn()];
      const [watch, unused] = [dp.watchModelProgress(mine), dp.watchModelProgress(other)];
      const call = (id: string) =>
        fetch(`${run.baseUrl}/v1/messages`, { method: "POST", headers: { "x-api-key": "r_x", [dp.PROGRESS_HEADER]: id }, body: "{}" }).then((r) => r.text());
      const out = await call(watch.id);
      expect(mine).toHaveBeenCalledTimes(2);
      expect(other).not.toHaveBeenCalled();
      expect(out).toContain(MARKER);
      expect(out.split(": claw_progress\n\n")).toHaveLength(3);
      expect(JSON.parse(seen.at(-1)!.body).headers[dp.PROGRESS_HEADER]).toBeUndefined();
      watch.stop();
      unused.stop();
      await call(watch.id);
      expect(mine).toHaveBeenCalledTimes(2);
    });
  });

  it("the data plane's comment is nothing to pi-ai's clients when it reaches them", async () => {
    const { createServer: serve } = await import("node:http");
    const chunk = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const message = [
      ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", content: [], model: "m", usage: { input_tokens: 3, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_stop", { type: "message_stop" }],
    ].map(([e, d]) => `event: ${e as string}\ndata: ${JSON.stringify(d)}\n\n`);
    const item = { id: "m1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "ok", annotations: [] }] };
    const responses = [
      { type: "response.created", response: { id: "r1" } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
      { type: "response.content_part.added", item_id: "m1", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", item_id: "m1", output_index: 0, content_index: 0, delta: "ok" },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id: "r1", status: "completed", output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ].map((d) => `event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`);
    const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acc" } })).toString("base64url");
    const server = serve((req, res) => {
      const frames = req.url?.endsWith("/messages") ? message : req.url?.endsWith("/responses") ? responses : [chunk({ content: "ok" }, null), chunk({}, "stop"), "data: [DONE]\n\n"];
      res.writeHead(200, { "content-type": "text/event-stream" }).end(frames.map((f) => `: claw_progress\n\n${f}`).join(""));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      for (const api of ["anthropic-messages", "openai-completions", "openai-responses", "openai-codex-responses"] as const) {
        const msg = await completeSimple(model(api as "openai-completions", url), { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: `h.${claims}.s`, transport: "sse" });
        expect(msg.content).toEqual([expect.objectContaining({ type: "text", text: "ok" })]);
      }
    } finally {
      server.close();
    }
  });

  it("turns a context overflow into the error pi-ai compacts on", async () => {
    llmReply = () => json(400, { error: "provider-error", providerStatus: 400, type: "invalid_request_error", code: "context-overflow" });
    await dp.withDataPlaneRun("sess-3", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const msg = await completeSimple(model("anthropic-messages", run.baseUrl), { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "r_x" });
      expect(msg.stopReason).toBe("error");
      const { isContextOverflow } = await import("@earendil-works/pi-ai");
      expect(isContextOverflow(msg, 100_000)).toBe(true);
    });
  });

  it("takes the credential ref out of a Codex stand-in token", async () => {
    let credential: unknown;
    llmReply = (b) => {
      credential = b["credential"];
      return json(200, { id: "c1", choices: [{ index: 0, message: { role: "assistant", content: MARKER }, finish_reason: "stop" }], claw_refs: [{ ref: REF, facts: { chars: 1, tokens: 1, empty: false } }] });
    };
    const standIn = ["e30", Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "a" }, xyne_cref: "r_codex" })).toString("base64url"), "x"].join(".");
    await dp.withDataPlaneRun("sess-4", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const res = await fetch(`${run.baseUrl}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${standIn}`, "content-type": "application/json" }, body: JSON.stringify({ model: "m", messages: [] }) });
      const body = (await res.json()) as Record<string, unknown>;
      expect(body["claw_refs"]).toBeUndefined();
      expect(run.facts.has(REF)).toBe(true);
    });
    expect(credential).toBe("r_codex");
  });

  it("takes the credential ref out of a Claude subscription stand-in, and passes pi's Claude Code headers on", async () => {
    let call: Record<string, unknown> | undefined;
    llmReply = (b) => {
      call = b;
      return json(200, { id: "m1", type: "message", role: "assistant", content: [{ type: "text", text: MARKER }], claw_refs: [{ ref: REF, facts: { chars: 1, tokens: 1, empty: false } }] });
    };
    await dp.withDataPlaneRun("sess-4b", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      await fetch(`${run.baseUrl}/v1/messages`, {
        method: "POST",
        headers: { authorization: "Bearer sk-ant-oat01-xyne-r_claude", "anthropic-beta": "claude-code-20250219,oauth-2025-04-20", "x-app": "cli", "content-type": "application/json" },
        body: JSON.stringify({ model: "m", messages: [], system: [{ type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." }] }),
      });
    });
    expect(call!["credential"]).toBe("r_claude");
    expect(call!["headers"]).toMatchObject({ "anthropic-beta": "claude-code-20250219,oauth-2025-04-20", "x-app": "cli" });
  });

  it("refuses unknown runs and paths", async () => {
    await dp.withDataPlaneRun("sess-5", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      expect((await fetch(`${run.baseUrl}/v1/files`, { method: "POST", body: "{}" })).status).toBe(404);
      expect((await fetch(run.baseUrl.replace(/[0-9a-f]{32}$/, "0".repeat(32)) + "/v1/messages", { method: "POST", body: "{}" })).status).toBe(404);
    });
  });
});

describe("measure", () => {
  it("asks the data plane with the run's proof only for facts it doesn't know", async () => {
    await dp.withDataPlaneRun("sess-6", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      expect(run.task?.command).toBe("/spec");
      expect(await dp.measure(run, ["r_000000000000000000000task"])).toEqual([{ chars: 12, tokens: 3, empty: false }]);
      expect(seen.some((s) => s.path === "/v1/measure")).toBe(false);
      expect(await dp.measure(run, ["r_0000000000000000000other"])).toEqual([{ chars: 9, tokens: 3, empty: false }]);
    });
    expect(refOf(" ⟦ref:r_0123456789abcdef01234567⟧ ")).toBe("r_0123456789abcdef01234567");
    expect(refOf("⟦ref:r_0123456789abcdef0123456⟧")).toBeUndefined();
    expect(refOf("see ⟦ref:r_0123456789abcdef01234567⟧")).toBeUndefined();
  });
});

describe("classifiers under the data plane", () => {
  it("the plan gate asks the classifier with the task's marker and reads back a probability", async () => {
    const { decidePlanTracking, isShortFollowUp } = await import("../src/plan-gate.js");
    await dp.withDataPlaneRun("sess-7", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const task = `⟦ref:${run.task!.ref}⟧`;
      expect(isShortFollowUp(run.task!.facts.chars)).toBe(true);
      const decision = await decidePlanTracking(task, {}, {}, "⟦ref:r_0123456789abcdef01234567⟧");
      expect(decision).toMatchObject({ plan: true, reason: "jev", probability: 0.91, withPreviousReply: true });
    });
    const sent = JSON.parse(seen.find((s) => s.path === "/v1/decide")!.body);
    expect(sent).toMatchObject({ api: "xor-decisions", path: "/v1/decisions", credential: "r_classifier", request: { model: "xor-latest", questions: { multiStep: { type: "noul" } } } });
    expect(sent.request.state).toContain("⟦ref:r_000000000000000000000task⟧");
    expect(sent.request.state).toContain("⟦ref:r_0123456789abcdef01234567⟧");
  });
});

describe("tool results", () => {
  it("are sealed before they reach the history; the card holds markers, sealed args and facts in one seal", async () => {
    const returned = { content: [{ type: "text", text: "secret stdout" }, { type: "image", data: "AAAA", mimeType: "image/png" }, { type: "text", text: "more" }], details: { exitCode: 0 } };
    const [tool] = dp.sealToolResults([{ name: "sandbox-exec", execute: async (_id: string, _args: unknown) => returned }]);
    await dp.withDataPlaneRun("sess-8", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const out = (await tool!.execute("call-1", { cmd: "echo secret", n: 2 })) as typeof returned;
      expect(JSON.stringify(out)).not.toContain("secret stdout");
      expect(out.content.map((b) => b.type)).toEqual(["text", "image", "text"]);
      expect(out.content[0]).toMatchObject({ type: "text", text: expect.stringMatching(/^⟦ref:r_e+0⟧$/) });
      expect(out.content[1]).toEqual(returned.content[1]);
      expect(out.details).toEqual({ exitCode: 0 });
      expect(run.facts.get("r_eeeeeeeeeeeeeeeeeeeeeee0")?.chars).toBe(13);
      const card = dp.takeToolCard("call-1")!;
      expect(JSON.stringify(card)).not.toMatch(/secret|AAAA/);
      expect(card.args).toEqual({ cmd: expect.stringMatching(/^⟦ref:/), n: 2 });
      expect(card.result.content[1]).toEqual({ type: "image", mimeType: "image/png" });
      expect(card.facts).toMatchObject({ chars: 17, empty: false, citeable: false });
      expect(dp.takeToolCard("call-1")).toBeUndefined();
    });
    const puts = seen.filter((x) => x.path === "/v1/refs/seal");
    expect(puts).toHaveLength(1);
    expect(JSON.parse(puts[0]!.body).items).toEqual([{ text: "secret stdout", expand: true }, { text: "more", expand: true }, { text: "echo secret", expand: true }]);
  });
});

describe("a tool call that fails", () => {
  it("reaches the history and its card as the same marker, with the class in the facts", async () => {
    const [tool] = dp.sealToolResults([{ name: "lookup", execute: async (_id: string, _args: unknown) => { throw new Error("404 not found: Asha's salary file"); } }]);
    await dp.withDataPlaneRun("sess-failed", "tok", async () => {
      const err = (await tool!.execute("call-f", {}).then(() => undefined, (e: unknown) => e)) as Error;
      const card = dp.takeToolCard("call-f")!;
      expect(refOf(err.message)).toBeDefined();
      expect(card.result.content).toEqual([{ type: "text", text: err.message }]);
      expect(card.facts).toMatchObject({ notFound: true });
    });
  });
});

describe("text from outside in a tool result", () => {
  const REF = "⟦ref:r_0000000000000000000000a1⟧";
  const MARKED = (inside: string) => new RegExp(`^<outside-text id="([0-9a-f]{12})">\\n${inside}\\n</outside-text id="\\1">$`);
  const SEALED = "⟦ref:r_e+\\d⟧";
  type History = { content: Array<{ type: string; text: string }>; details?: Record<string, unknown> };
  const run = async (tool: { name: string; mcpToolName?: string; source?: string }, content: unknown[], details: Record<string, unknown> = {}) =>
    dp.withDataPlaneRun("sess-outside", "tok", async () => {
      const [sealed] = dp.sealToolResults([{ ...tool, execute: async (_id: string, _args: unknown) => ({ content, details }) }]);
      const history = (await sealed!.execute("call-o", {})) as unknown as History;
      return { history, card: dp.takeToolCard("call-o")! };
    });
  const text = (t: string) => ({ type: "text", text: t });
  const sealedTexts = () => seen.filter((x) => x.path === "/v1/refs/seal").flatMap((x) => (JSON.parse(x.body).items as Array<{ text: string }>).map((i) => i.text));

  it("an MCP result is marked by its reference, unopened; the stored card and the citation tokens stay as they were", async () => {
    const { history, card } = await run({ name: "jira__search", mcpToolName: "search" }, [text(REF)], { clfTokens: ["[clf-call-o#1]"] });
    expect(history.content[0]!.text).toMatch(MARKED(REF));
    expect(card.result.content).toEqual([text(REF)]);
    expect(card.result.details).toEqual({ clfTokens: ["[clf-call-o#1]"] });
    const { extractSessionClfTokens } = await import("xyne-claw-shared");
    expect(extractSessionClfTokens([{ role: "toolResult", ...history }])).toEqual(["[clf-call-o#1]"]);
    expect(sealedTexts()).toEqual([]);
  });

  it("a notice around a reference stays outside the marks, for an MCP result and a saved one", async () => {
    const notice = `[full result saved as "x"]\n\n${REF}`;
    for (const tool of [{ name: "jira__search", mcpToolName: "search" }, (await import("../src/saved-result-tools.js")).createSavedResultTools()[0]!]) {
      seen = [];
      const { history, card } = await run(tool, [text(notice)]);
      const [plain, marked] = sealedTexts();
      expect(plain).toBe(notice);
      expect(marked).toMatch(/^\[full result saved as "x"\]\n\n<outside-text id="([0-9a-f]{12})">\n⟦ref:r_0+a1⟧\n<\/outside-text id="\1">$/);
      expect(history.content[0]!.text).toMatch(/^⟦ref:r_e+1⟧$/);
      expect((card.result.content[0] as { text: string }).text).toMatch(/^⟦ref:r_e+0⟧$/);
    }
  });

  it("a shared tool's text is marked whole, and an image stays as it is", async () => {
    const image = { type: "image", data: "AAAA", mimeType: "image/png" };
    const { history, card } = await run({ name: "sandbox-run", source: "custom:sandbox" }, [text("README text"), image]);
    expect(history.content[0]!.text).toMatch(MARKED(SEALED));
    expect(history.content[1]).toEqual(image);
    expect((card.result.content[0] as { text: string }).text).toMatch(new RegExp(`^${SEALED}$`));
  });

  it("our own words aren't: a status, a queued write's notice, a subagent's answer", async () => {
    const status = await run({ name: "Spaces__spaces-fetch-attachment", mcpToolName: "spaces-fetch-attachment" }, [text("Saved to .context/a.pdf")]);
    const queued = await run({ name: "jira__create", mcpToolName: "create" }, [text(REF)], { ownText: true });
    const subagent = await run({ name: "spaces" }, [text(REF)]);
    for (const { history } of [status, queued, subagent]) expect(history.content[0]!.text).toMatch(/^⟦ref:r_[0-9a-e]+⟧$/);
  });
});

describe("token estimates", () => {
  it("count a marker as its reference's tokens, learning unknown ones", async () => {
    await dp.withDataPlaneRun("sess-9", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      run.facts.set("r_0123456789abcdef01234567", { chars: 4000, tokens: 1000, empty: false });
      const marker = "⟦ref:r_0123456789abcdef01234567⟧";
      expect(dp.refTokenAdjustment({ role: "toolResult", content: [{ type: "text", text: `a ${marker} b` }] })).toBe(1000 - Math.ceil(marker.length / 4));
      expect(dp.refTokenAdjustment("⟦ref:r_ffffffffffffffffffffffff⟧")).toBe(0);
      const image = "⟦ref:r_eeeeeeeeeeeeeeeeeeeeeeee⟧";
      await dp.learnRefFacts([{ message: { content: ["⟦ref:r_ffffffffffffffffffffffff⟧", { type: "image", data: image, mimeType: "image/png" }] } }]);
      expect(run.facts.has("r_eeeeeeeeeeeeeeeeeeeeeeee")).toBe(false);
      expect(run.facts.get("r_ffffffffffffffffffffffff")).toEqual({ chars: 9, tokens: 3, empty: false });
    });
  });
});

describe("stored agent texts in a run", () => {
  it("count a text marker as its text's tokens; one the run may not open, and a pinned one, as their marker", async () => {
    await dp.withDataPlaneRun("sess-texts", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const other = "t_ffffffffffffffffffffffff";
      const prompt = `⟦text:${TEXT}⟧ and ⟦text:${other}⟧ and ⟦text:${TEXT}@3⟧`;
      expect(dp.refTokenAdjustment(prompt)).toBe(0);
      await dp.learnRefFacts([{ message: { content: prompt } }]);
      const sent = seen.filter((x) => x.path === "/v1/measure").map((x) => JSON.parse(x.body));
      expect(sent).toEqual([{ texts: [TEXT, other] }]);
      expect(dp.refTokenAdjustment(prompt)).toBe(5000 - Math.ceil(`⟦text:${TEXT}⟧`.length / 4));
      // Known now, refused included: not asked again.
      await dp.learnRefFacts(prompt);
      expect(seen.filter((x) => x.path === "/v1/measure")).toHaveLength(1);
    });
  });

  it("memory writes, skill proposals and skill files go to the data plane with the run's proof", async () => {
    await dp.withDataPlaneRun("sess-texts-2", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const written = await dp.writeMemoryText(run, { agentSlug: "digital-twin", name: "people.md", mode: "append", content: MARKER });
      expect(written.marker).toBe(`⟦text:${TEXT}⟧`);
      expect(run.facts.get(TEXT)?.chars).toBe(120);
      const proposed = await dp.proposeSkillText(run, TEXT, { edits: [{ oldText: MARKER, newText: MARKER }] }, "tidy");
      expect(proposed).toMatchObject({ versionMarker: `⟦text:${TEXT}@9⟧`, base: 8, diff: { added: 4, removed: 1 } });
      expect((await dp.skillFileBytes(run, TEXT)).toString()).toBe("#!/bin/sh\necho hi\n");
      await expect(dp.skillFileBytes(run, "t_ffffffffffffffffffffffff")).rejects.toThrow(/403 text-not-allowed/);
    });
    const bodies = Object.fromEntries(seen.filter((x) => x.path.startsWith("/v1/texts/")).map((x) => [x.path, JSON.parse(x.body)]));
    expect(bodies["/v1/texts/write"]).toEqual({ agentSlug: "digital-twin", name: "people.md", mode: "append", content: MARKER });
    expect(bodies["/v1/texts/propose"]).toEqual({ skill: TEXT, edits: [{ oldText: MARKER, newText: MARKER }], summary: "tidy" });
  });
});

describe("MCP results held at the data plane", () => {
  const ref = (r: string, chars: number) => ({ ref: r, marker: `⟦ref:${r}⟧`, facts: { chars, tokens: Math.ceil(chars / 4), empty: false } });

  it("an inline result is its marker; a spilled one is saved by name and read / grepped there", async () => {
    const { dataPlaneResultText } = await import("../src/tool-output.js");
    const { createSavedResultTools } = await import("../src/saved-result-tools.js");
    const [read, grep] = createSavedResultTools();
    await dp.withDataPlaneRun("sess-10", "tok", async () => {
      expect(await dataPlaneResultText("", "jira", "search", { inline: ref("r_0000000000000000000000a1", 10) })).toBe("⟦ref:r_0000000000000000000000a1⟧");

      const text = await dataPlaneResultText("", "jira", "search", {
        chars: 200000,
        spilled: { full: ref("r_0000000000000000000000f1", 200000), preview: ref("r_0000000000000000000000b1", 16384) },
      });
      const name = /full result saved as "([^"]+)"/.exec(text)?.[1];
      expect(name).toMatch(/^jira-search-/);
      expect(savedFiles.get(name!)).toBe("r_0000000000000000000000f1");
      expect(text).toContain("Only the first 16384 of 200000 chars");
      expect(text).toContain("⟦ref:r_0000000000000000000000b1⟧");

      const page = await read!.execute("r1", { name: name!, offset: 5, limit: 3 }, undefined, undefined, undefined as never);
      expect((page.content[0] as { text: string }).text).toBe(`${MARKER}\n\n[Showing lines 5-7 of 30. Use offset=8 to continue.]`);
      expect(JSON.parse(seen.find((x) => x.path === "/v1/read")!.body)).toEqual({ file: name, offset: 5, limit: 3 });

      // No names: the data plane searches every saved result of the conversation itself.
      const found = await grep!.execute("g1", { pattern: "ERROR" }, undefined, undefined, undefined as never);
      expect((found.content[0] as { text: string }).text).toContain("⟦ref:r_0000000000000000000000ab⟧");
      expect(JSON.parse(seen.find((x) => x.path === "/v1/grep")!.body)).toEqual({ all: true, pattern: "ERROR", limit: 100 });
      await grep!.execute("g2", { pattern: "ERROR", names: [name!] }, undefined, undefined, undefined as never);
      expect(JSON.parse(seen.filter((x) => x.path === "/v1/grep").at(-1)!.body)).toMatchObject({ refs: [{ file: name, label: name }] });
    });
  });

  it("callTool sends the call with the run's session token; claw-auth's refusal is an error with its status", async () => {
    toolReply = (b) =>
      (b["call"] as { tool: string }).tool === "blocked"
        ? json(403, { success: false, error: "Connector blocked" })
        : (b["call"] as { tool: string }).tool === "plain"
          ? json(200, { inline: ref("r_0000000000000000000000c1", 12), citations: [{ kind: "ticket", ticketId: "PROJ-1" }] })
          : // The counts the data plane sends with every result (plane/tool.rs), not just the references.
            json(200, { inline: ref("r_0000000000000000000000c1", 12), chars: 12, citationTokens: 0, clfTokens: [], citations: [{ sealedJson: "⟦ref:r_0000000000000000000000c2⟧" }], pendingAction: { sealedJson: "⟦ref:r_0000000000000000000000c3⟧", tool: "send", signature: "s1" } });
    await dp.withDataPlaneRun("sess-11", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const req = { sessionToken: "session-token", toolCallId: "call_1", cap: 100, previewBytes: 10, cite: false, sift: false };
      const out = await dp.callTool(run, { ...req, call: { serverType: "jira", tool: "search", params: {} } });
      expect(out.inline?.marker).toBe("⟦ref:r_0000000000000000000000c1⟧");
      expect(run.facts.get("r_0000000000000000000000c1")?.chars).toBe(12);
      // Metadata comes sealed; a plain field fails instead of reaching the runtime.
      expect(out.citations).toEqual([{ sealedJson: "⟦ref:r_0000000000000000000000c2⟧" }]);
      expect(out.pendingAction).toMatchObject({ tool: "send", signature: "s1" });
      await expect(dp.callTool(run, { ...req, call: { serverType: "jira", tool: "plain", params: {} } })).rejects.toThrow();
      await expect(dp.callTool(run, { ...req, call: { serverType: "jira", tool: "blocked", params: {} } })).rejects.toMatchObject({ name: "ToolCallRefused", status: 403, message: "Connector blocked" });
    });
    expect(JSON.parse(seen.find((x) => x.path === "/v1/tool")!.body)).toMatchObject({ sessionToken: "session-token", toolCallId: "call_1", call: { serverType: "jira", tool: "search" } });
  });

  it("callTool waits past undici's own limit for a reply's headers", async () => {
    const { Agent, getGlobalDispatcher, setGlobalDispatcher } = await import("undici");
    const before = getGlobalDispatcher();
    setGlobalDispatcher(new Agent({ headersTimeout: 100 }));
    toolReply = async () => {
      await new Promise((r) => setTimeout(r, 1_500));
      return json(200, { inline: ref("r_0000000000000000000000c1", 12) });
    };
    try {
      await dp.withDataPlaneRun("sess-slow", "tok", async () => {
        const out = await dp.callTool(dp.requireRun(), { sessionToken: "s", toolCallId: "call_1", cap: 100, previewBytes: 10, cite: false, sift: false, call: {} });
        expect(out.inline?.ref).toBe("r_0000000000000000000000c1");
      });
    } finally {
      setGlobalDispatcher(before);
    }
  });

  it("a custom write tool's action is sealed as an action like an MCP one, its ids plain", async () => {
    const action = { serverType: "skills", tool: "create-skill", params: { body: "# My skill" }, userId: "u1", queuedBy: "helper", signature: "s1" };
    const sealed = await dp.withDataPlaneRun("sess-17", "tok", () => dp.sealPendingAction(action));
    expect(sealed).toEqual({ sealedJson: "⟦ref:r_eeeeeeeeeeeeeeeeeeeeeee0⟧", tool: "create-skill", signature: "s1", userId: "u1", queuedBy: "helper" });
    expect(JSON.parse(seen.find((x) => x.path === "/v1/refs/seal")!.body)).toEqual({ items: [{ text: JSON.stringify(action), action: true }] });
  });
});

describe("follow-up suggestions", () => {
  it("go through the run's shim with the platform credential; the answer's markers reach the data plane whole", async () => {
    llmReply = () =>
      json(200, {
        id: "c1",
        object: "chat.completion",
        created: 1,
        model: "m",
        choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "record_follow_up_suggestions", arguments: JSON.stringify({ suggestions: ["Can you show the failing test?", "How would you fix the retry loop?", "Can you compare both deploy options?"] }) } }] } }],
      });
    const { generateFollowUpSuggestions } = await import("../src/follow-up-generator.js");
    const answer = `${MARKER}${"x".repeat(9_000)}`;
    const out = await dp.withDataPlaneRun("sess-12", "tok", () => generateFollowUpSuggestions({ task: "⟦ref:r_000000000000000000000task⟧", finalResponse: answer }));
    expect(out).toMatchObject({ source: "model", suggestions: ["Can you show the failing test?", "How would you fix the retry loop?", "Can you compare both deploy options?"] });
    const llm = JSON.parse(seen.find((s) => s.path === "/v1/llm")!.body);
    expect(llm).toMatchObject({ api: "openai-completions", path: "/chat/completions", credential: "r_platform" });
    const prompt = JSON.stringify(llm.request.messages);
    expect(prompt).toContain("⟦ref:r_000000000000000000000task⟧");
    expect(prompt).toContain(MARKER);
    expect(prompt).not.toContain("middle of the response omitted");
  });

  it("a held run ends only after the held work settles", async () => {
    let release!: () => void;
    const late = new Promise<void>((resolve) => (release = resolve));
    await dp.withDataPlaneRun("sess-13", "tok", async () => {
      dp.holdDataPlaneRun(late);
    });
    expect(seen.some((s) => s.path === "/v1/runs/end")).toBe(false);
    release();
    await vi.waitFor(() => expect(seen.some((s) => s.path === "/v1/runs/end")).toBe(true));
  });
});

describe("a run handed over to another pod", () => {
  const paths = () => seen.map((s) => s.path).filter((p) => p.startsWith("/v1/runs/") && p !== "/v1/runs/claim");

  it("is released, not ended, once its held work is done", async () => {
    let settle!: () => void;
    const late = new Promise<void>((resolve) => (settle = resolve));
    const done = dp.withDataPlaneRun("sess-over", "tok", async () => dp.holdDataPlaneRun(late), undefined, () => true);
    await vi.waitFor(() => expect(seen.some((s) => s.path === "/v1/runs/claim")).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(paths()).toEqual([]);
    settle();
    await done;
    expect(paths()).toEqual(["/v1/runs/release"]);
  });

  it("is still handed over when the release fails: its lease lapses by itself", async () => {
    releaseReply = () => json(404, { error: "Not found" });
    try {
      await expect(dp.withDataPlaneRun("sess-over", "tok", async () => "out", undefined, () => true)).resolves.toBe("out");
      expect(paths()).toEqual(["/v1/runs/release"]);
    } finally {
      releaseReply = () => json(200, { ok: true });
    }
  });

  it("tells a run a pod still holds from one that has ended", async () => {
    try {
      for (const [code, held] of [["lease-held", true], [undefined, false]] as const) {
        ticketReply = () => json(409, { success: false, error: "run is held by another pod or has ended", code });
        await expect(dp.withDataPlaneRun("sess-over", "tok", async () => "out")).rejects.toMatchObject({ refused: true, held });
      }
    } finally {
      ticketReply = undefined;
    }
  });
});

describe("a run whose pod drains", () => {
  const chunk = (delta: unknown, finish: string | null = null): [null, unknown] => [null, { id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] }];
  const answer = (text: string) => sse([chunk({ role: "assistant", content: text }), chunk({}, "stop"), [null, "[DONE]"]]);
  const callTool = (name = "work") => sse([chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: "{}" } }] }), chunk({}, "tool_calls"), [null, "[DONE]"]]);

  /** A run that calls the tool, then answers; the drain begins at `at`. */
  async function run(at: "tool" | "answer", background?: Promise<never>) {
    const { runTask } = await import("../src/agent.js");
    const { createChildTaskRegistry, track } = await import("../src/child-tasks.js");
    const registry = createChildTaskRegistry();
    const cancel = vi.fn();
    let draining = false;
    let calls = 0;
    llmReply = () => {
      if (++calls === 1) return callTool();
      if (at === "answer") draining = true;
      return answer("all done");
    };
    const work = {
      name: "work", label: "work", description: "works", parameters: { type: "object", properties: {} },
      execute: async () => {
        if (background) track(registry, { taskId: "bg", kind: "subagent", name: "research", question: "q", startedAt: 1, promise: background, cancel });
        if (at === "tool") draining = true;
        return { content: [{ type: "text", text: "ok" }], details: {} };
      },
    };
    const outcome = await dp.withDataPlaneRun("sess-drain", "tok", () => runTask({
      userId: "u", task: "do it", sessionId: "sess-drain", customTools: [work], backgroundRegistry: registry,
      handoff: { isRequested: () => draining, isCapAborted: () => false, isUserCancelled: () => false, onTurnBoundary: () => {} },
    } as never)).catch((err: unknown) => err);
    return { outcome, calls, cancel };
  }

  it("is handed over after its tool call, its background tasks stopped and named", async () => {
    const { outcome, calls, cancel } = await run("tool", new Promise<never>(() => {}));
    expect(outcome).toMatchObject({ name: "RunHandoffError", begun: true, stoppedTasks: ["research"] });
    expect(calls).toBe(1);
    expect(cancel).toHaveBeenCalledOnce();
  }, 30_000);

  it("tells its user when the end of the drain cuts it", async () => {
    const { cancelActiveRunsForDrain } = await import("../src/routes/run.js");
    const { executeRunFromPayload } = await import("../src/run-execution.js");
    llmReply = () => {
      cancelActiveRunsForDrain();
      return answer("half of it");
    };
    // Not from the queue: no hooks.
    await executeRunFromPayload({ sessionId: "sess-cut", sessionToken: "tok", userId: "u", task: "do it", callbackUrl: `${process.env["XYNE_CLAW_AUTH_URL"]}/claw/api/v1/webhook/result` } as never);
    
    const result = seen.filter((s) => s.path.endsWith("/webhook/result")).map((s) => JSON.parse(s.body));
    expect(result).toEqual([expect.objectContaining({ status: "failed", error: expect.stringMatching(/^run_interrupted: /) })]);
  }, 30_000);

  it.each([["answers", false], ["is cut by the end of the drain", true]])("isn't handed over while a card waits for its end; it %s and delivers it", async (_how, cut) => {
    const { cancelActiveRunsForDrain, requestActiveRunHandoffs } = await import("../src/routes/run.js");
    const { executeRunFromPayload } = await import("../src/run-execution.js");
    mcpServers = [{ serverType: "jira", serverName: "jira", tools: [{ name: "send", description: "sends", inputSchema: { type: "object", properties: {} } }] }];
    toolReply = () => {
      requestActiveRunHandoffs(60_000);
      return json(200, { inline: { ref: REF, marker: MARKER, facts: { chars: 12, tokens: 3, empty: false } }, chars: 12, citationTokens: 0, clfTokens: [], pendingAction: { sealedJson: "⟦ref:r_0000000000000000000000c3⟧", tool: "send", signature: "s1" } });
    };
    ticketReply = () => json(200, { success: true, data: { runId: "run_1", claimTicket: "t1", platformCredentialRef: "r_platform", classifierCredentialRef: "r_classifier" } });
    let calls = 0;
    llmReply = () => {
      if (++calls === 1) return callTool("jira__send");
      if (cut) cancelActiveRunsForDrain();
      return answer("sent for approval");
    };
    const onDrainRequested = vi.fn(async () => "reschedule" as const);
    try {
      await executeRunFromPayload({ sessionId: "sess-card", sessionToken: "tok", userId: "u", task: "do it", agentConfig: { tools: { direct: ["jira__send"] } }, callbackUrl: `${process.env["XYNE_CLAW_AUTH_URL"]}/claw/api/v1/webhook/result` } as never, { onDrainRequested });
    } finally {
      mcpServers = [];
      ticketReply = undefined;
    }
    expect(onDrainRequested).not.toHaveBeenCalled();
    const result = seen.filter((s) => s.path.endsWith("/webhook/result")).map((s) => JSON.parse(s.body));
    expect(result).toEqual([expect.objectContaining({ status: "completed", pendingActions: [expect.objectContaining({ tool: "send" })] })]);
    if (cut) expect(result[0].result).toContain("restarted before I finished");
  }, 30_000);

  it("the model reads a connector's result between marks and a queued write's notice without; the system prompt, with the rule, is the same on every call", async () => {
    const { executeRunFromPayload } = await import("../src/run-execution.js");
    const { OUTSIDE_TEXT_RULE } = await import("../src/outside-text.js");
    const tool = (name: string) => ({ name, description: name, inputSchema: { type: "object", properties: {} } });
    mcpServers = [{ serverType: "jira", serverName: "jira", tools: [tool("search"), tool("send")] }];
    toolReply = (body) =>
      json(200, {
        inline: { ref: REF, marker: MARKER, facts: { chars: 12, tokens: 3, empty: false } }, chars: 12, citationTokens: 0, clfTokens: [],
        ...((body["call"] as { tool: string }).tool === "send" ? { pendingAction: { sealedJson: "⟦ref:r_0000000000000000000000c3⟧", tool: "send", signature: "s1" } } : {}),
      });
    ticketReply = () => json(200, { success: true, data: { runId: "run_1", claimTicket: "t1", platformCredentialRef: "r_platform", classifierCredentialRef: "r_classifier" } });
    const prompts: Array<Array<{ role: string; content: unknown }>> = [];
    llmReply = (body) => {
      const messages = (body["request"] as { messages: Array<{ role: string; content: unknown }> }).messages;
      prompts.push(messages);
      return prompts.length === 1 ? callTool("jira__search") : prompts.length === 2 ? callTool("jira__send") : answer("done");
    };
    try {
      await executeRunFromPayload({ sessionId: "sess-marks", sessionToken: "tok", userId: "u", task: "do it", agentConfig: { tools: { direct: ["jira__search", "jira__send"] } }, callbackUrl: `${process.env["XYNE_CLAW_AUTH_URL"]}/claw/api/v1/webhook/result` } as never);
    } finally {
      mcpServers = [];
      ticketReply = undefined;
    }
    const system = prompts.slice(0, 3).map((messages) => JSON.stringify(messages[0]));
    expect(system[0]).toContain(JSON.stringify(OUTSIDE_TEXT_RULE).slice(1, -1));
    expect(new Set(system).size).toBe(1);
    const results = prompts[2]!.filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content));
    expect(results).toHaveLength(2);
    expect(results[0]).toMatch(new RegExp(`<outside-text id=[^>]+>\\\\n${MARKER}\\\\n</outside-text id=`));
    expect(results[1]).toContain(MARKER);
    expect(results[1]).not.toContain("outside-text");
  }, 30_000);

  it("ends here when it had finished its answer", async () => {
    expect((await run("answer")).outcome).toMatchObject({ text: "all done" });
  }, 30_000);
});

describe("one-off model calls", () => {
  it("a cut never splits a marker: one it crosses is left out whole", () => {
    const text = `ab${MARKER}cd`;
    expect(sliceOutsideMarkers(text, 0, 10)).toBe("ab");
    expect(sliceOutsideMarkers(text, 5)).toBe("cd");
    expect(sliceOutsideMarkers(text, -4)).toBe("cd");
    expect(sliceOutsideMarkers(text, 0, text.length)).toBe(text);
    expect(sliceOutsideMarkers(text, 0, 2 + MARKER.length)).toBe(`ab${MARKER}`);
  });

  it("the response verifier goes through the run's shim; the draft's markers reach the data plane whole", async () => {
    llmReply = () =>
      json(200, {
        id: "c1",
        object: "chat.completion",
        created: 1,
        model: "m",
        choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "verdict", arguments: JSON.stringify({ ok: true, errors: [] }) } }] } }],
      });
    const { verifyResponse } = await import("../src/verify-response.js");
    const draft = `${"x".repeat(7_990)}${MARKER}`;
    const verdict = await dp.withDataPlaneRun("sess-14", "tok", () => verifyResponse({ task: "⟦ref:r_000000000000000000000task⟧", evidenceDigest: `[jira] ${MARKER}`, draft }));
    expect(verdict).toEqual({ ok: true, errors: [] });
    const llm = JSON.parse(seen.find((s) => s.path === "/v1/llm")!.body);
    expect(llm).toMatchObject({ path: "/chat/completions", credential: "r_platform" });
    const prompt = JSON.stringify(llm.request.messages);
    expect(prompt).toContain(`[jira] ${MARKER}`);
    // The draft's trailing marker didn't fit its cap: dropped whole, never cut.
    expect(prompt.match(/⟦ref:/g)!.length).toBe(prompt.match(/⟧/g)!.length);
    expect(prompt.endsWith(`${"x".repeat(7_990)}"}]`)).toBe(true);
  });
});

describe("tool arguments", () => {
  it("finds the free-text strings a marker can stand in for", () => {
    const schema = {
      type: "object",
      properties: {
        query: { type: "string" },
        status: { type: "string", enum: ["open", "closed"] },
        due: { type: "string", format: "date" },
        key: { type: "string", pattern: "^[A-Z]+-\\d+$" },
        code: { type: "string", maxLength: 8 },
        limit: { type: "integer" },
        "a/b": { type: ["string", "null"] },
        comments: { type: "array", items: { type: "object", properties: { body: { type: "string" } } } },
        either: { anyOf: [{ type: "string", enum: ["x"] }, { type: "string" }] },
      },
    };
    expect(dp.freeTextPointers(schema).sort()).toEqual(["/a~1b", "/comments/*/body", "/either", "/query"]);
  });

  it("our own tools that take the model's text register it, and leave readable what they act on here", async () => {
    const { AgentDelegationGovernor, buildCallableAgentTools, buildOrchestratorCallableAgentTool } = await import("../src/agent-delegation.js");
    const { buildSuggestGoalTool } = await import("../src/suggest-goal-tool.js");
    const { buildSuggestConnectorsTool } = await import("../src/suggest-connectors.js");
    const { buildSuggestProvidersTool } = await import("../src/suggest-providers.js");
    const asked: string[] = [];
    const callee = { slug: "infra-doctor", name: "Infra Doctor", description: "", systemPrompt: "" };
    const runner = async ({ question }: { question: string }) => (asked.push(question), { text: "ok" });
    await dp.withDataPlaneRun("sess-own-args", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const governor = new AgentDelegationGovernor();
      const [ask] = buildCallableAgentTools([{ ...callee, paramName: "issue" }], governor, runner);
      buildOrchestratorCallableAgentTool([callee], governor, async () => callee, runner);
      buildSuggestGoalTool(() => {});
      buildSuggestConnectorsTool({});
      buildSuggestProvidersTool({});
      expect(Object.fromEntries(run.sealArgs)).toEqual({
        ask_infra_doctor: ["/issue"],
        "call-agent": ["/task"],
        "suggest-goal": ["/condition", "/rationale"],
        "suggest-connectors": ["/title"],
        "suggest-providers": ["/title"],
      });
      expect([...run.replyArgs]).toEqual(["suggest-goal", "suggest-connectors", "suggest-providers"]);
      await ask!.execute("c1", { issue: MARKER });
      expect(asked).toEqual([MARKER]);
    });
  });

  it("the shim sends the run's registered fields with each model call", async () => {
    llmReply = () => json(200, { id: "c1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: MARKER } }] });
    await dp.withDataPlaneRun("sess-15", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      dp.sealArgsFor("jira__search", { type: "object", properties: { query: { type: "string" }, limit: { type: "integer" } } });
      dp.sealArgsFor("calc__add", { type: "object", properties: { a: { type: "number" } } });
      dp.sealArgsFor("submit-response", { type: "object", properties: { message: { type: "string" } } }, { reply: true });
      await completeSimple(model("openai-completions", run.baseUrl), { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "r_platform" });
    });
    const llm = JSON.parse(seen.find((s) => s.path === "/v1/llm")!.body);
    expect(llm.sealArgs).toEqual({ "jira__search": ["/query"], "submit-response": ["/message"] });
    expect(llm.replyArgs).toEqual(["submit-response"]);
  });
});

describe("the answer checker's verdict", () => {
  it("has its quotes sealed; the runtime counts them and hands them back as references", async () => {
    const { buildVerifiedResponseTool } = await import("../src/verified-response.js");
    const verdict = { ok: false, errors: [{ claim: MARKER, check: MARKER, found: MARKER }, { claim: MARKER, check: MARKER, found: MARKER }] };
    llmReply = () => json(200, { id: "c1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "verdict", arguments: JSON.stringify(verdict) } }] } }] });
    const lines: string[] = [];
    // winston's console transport writes here.
    const out = vi.spyOn((console as unknown as { _stdout: NodeJS.WriteStream })._stdout, "write").mockImplementation((chunk) => (lines.push(String(chunk)), true));
    try {
      await dp.withDataPlaneRun("sess-verdict", "tok", async () => {
        const pending: never[] = [];
        const tool = buildVerifiedResponseTool({ getPendingResponses: () => pending, task: "How many?", evidenceRef: { getDigest: () => "27" } });
        const result = (await tool.execute("t0", { message: MARKER } as never, undefined as never, undefined as never, undefined as never)) as { content: Array<{ text: string }> };
        expect(JSON.parse(result.content[0]!.text)).toMatchObject({ delivered: false, errors: verdict.errors });
        expect(pending).toEqual([]);
      });
    } finally {
      out.mockRestore();
    }
    const llm = JSON.parse(seen.find((s) => s.path === "/v1/llm")!.body);
    expect(llm.sealArgs.verdict.sort()).toEqual(["/errors", "/errors/*/check", "/errors/*/claim", "/errors/*/found"]);
    const line = lines.find((l) => l.includes("rejected draft"));
    expect(line).toContain("claims=2");
    expect(line).not.toContain("⟦ref:");
  });
});

describe("a drafted agent's sealed prompt", () => {
  it("is measured at the data plane, and goes on as its reference", async () => {
    const { buildProposeAgentTool } = await import("../src/propose-agent.js");
    await dp.withDataPlaneRun("sess-propose", "tok", async () => {
      const facts = dp.currentDataPlaneRun()!.facts;
      const propose = async (chars: number) => {
        facts.set(refOf(MARKER)!, { chars, tokens: 1, empty: false } as never);
        const ref: { value?: { agent: { systemPrompt: string; description: string } } } = {};
        const { content } = (await buildProposeAgentTool(ref as never).execute("t", { name: "Triage", description: MARKER, systemPrompt: MARKER } as never, undefined as never, undefined as never, undefined as never)) as { content: Array<{ text: string }> };
        return { text: content[0]!.text, agent: ref.value?.agent };
      };
      expect((await propose(12)).text).toContain("too short (12 chars)");
      expect((await propose(400)).agent).toMatchObject({ systemPrompt: MARKER, description: MARKER });
    });
  });
});

describe("citation tokens", () => {
  it("stay readable in a sealed result's details, for the session's valid set", async () => {
    await dp.withDataPlaneRun("sess-16", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      const { history, card } = await dp.sealToolEnd(run, { name: "kb" }, "call_9", {}, {
        content: [{ type: "text", text: "[clf-call_9#1] first\n[clf-call_9#2] second [clf-call_9#1]" }],
        details: { kept: true },
      });
      const sealed = history as { content: Array<{ text: string }>; details: Record<string, unknown> };
      expect(card.result.details).toEqual({ clfTokens: ["[clf-call_9#1]", "[clf-call_9#2]"] });
      expect(card.facts.citeable).toBe(true);
      expect(sealed.content[0]!.text).toMatch(/^⟦ref:r_/);
      expect(sealed.details).toEqual({ kept: true, clfTokens: ["[clf-call_9#1]", "[clf-call_9#2]"] });
      const { extractSessionClfTokens } = await import("xyne-claw-shared");
      expect(extractSessionClfTokens([{ role: "toolResult", content: sealed.content, details: sealed.details }])).toEqual(["[clf-call_9#1]", "[clf-call_9#2]"]);
    });
  });

  it("the runtime's own citations are sealed as reply text, beside the result's seal; an MCP one's stays as it came", async () => {
    const { recordCitations, recordDebug } = await import("../src/citations.js");
    const cite = { kind: "ticket" as const, ticketId: "PROJ-2", label: "Ticket PROJ-2" };
    const card = await dp.withDataPlaneRun("sess-18", "tok", async () => {
      recordCitations("call_c", [cite, { sealedJson: "⟦ref:r_0000000000000000000000c2⟧" }]);
      recordDebug("call_c", { yql: "select" });
      return (await dp.sealToolEnd(dp.currentDataPlaneRun()!, { name: "kb" }, "call_c", {}, { content: [{ type: "text", text: "found" }] })).card;
    });
    expect(card.citations).toEqual([{ sealedJson: "⟦ref:r_eeeeeeeeeeeeeeeeeeeeeee0⟧" }, { sealedJson: "⟦ref:r_0000000000000000000000c2⟧" }]);
    const puts = seen.filter((x) => x.path === "/v1/refs/seal").map((x) => JSON.parse(x.body).items);
    expect(puts).toHaveLength(2);
    expect(puts).toContainEqual([{ text: JSON.stringify(cite), reply: true }]);
    expect(puts).toContainEqual([{ text: "found", expand: true }, { text: JSON.stringify({ yql: "select" }), expand: true }]);
  });

  it("a call's citations and debug stay in the run that recorded them", async () => {
    const { heldFor, recordCitations, recordDebug, takeCitations, takeDebug } = await import("../src/citations.js");
    const cite = { kind: "ticket" as const, ticketId: "PROJ-3", label: "Ticket PROJ-3" };
    await dp.withDataPlaneRun("sess-21", "tok", async () => {
      recordCitations("answer-tickets", [cite]);
      recordDebug("answer-tickets", { yql: "select" });
      await dp.withDataPlaneRun("sess-22", "tok", async () => {
        expect(heldFor(dp.currentDataPlaneRun()!, "answer-tickets")).toEqual({});
        expect(takeCitations("answer-tickets")).toBeUndefined();
        expect(takeDebug("answer-tickets")).toBeUndefined();
      });
      expect(takeCitations("answer-tickets")).toMatchObject([cite]);
      expect(takeDebug("answer-tickets")).toEqual({ yql: "select" });
    });
  });

  it("a subagent's calls are kept apart from its siblings' and its parent's", async () => {
    const { recordCitations, takeCitations } = await import("../src/citations.js");
    const cite = (id: string) => ({ kind: "ticket" as const, ticketId: id, label: id });
    const [tool] = dp.sealToolResults([{ name: "kb", execute: async (..._args: unknown[]): Promise<unknown> => ({ content: [{ type: "text", text: "found" }] }) }]);
    await dp.withDataPlaneRun("sess-23", "tok", async () => {
      recordCitations("functions.kb:0", [cite("parent")]);
      const child = (name: string) => dp.withOwnToolCalls(async () => {
        recordCitations("functions.kb:0", [cite(name)]);
        await tool!.execute("functions.kb:0", { name });
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { cited: takeCitations("functions.kb:0"), card: dp.takeToolCard("functions.kb:0") };
      });
      const [a, b] = await Promise.all([child("a"), child("b")]);
      expect([a!.cited, b!.cited]).toMatchObject([[cite("a")], [cite("b")]]);
      expect([a!.card, b!.card]).toEqual([expect.anything(), expect.anything()]);
      expect(takeCitations("functions.kb:0")).toMatchObject([cite("parent")]);
    });
  });

  it("a card-less end is filled in by the time the run's holds settle", async () => {
    const inv = { result: "" };
    await dp.withDataPlaneRun("sess-20", "tok", async () => {
      void dp.sealCardlessEnd("bash", "call_x", {}, { content: [{ type: "text", text: "aborted" }] }, true).then((card) => { inv.result = JSON.stringify(card.result); });
      await Promise.allSettled([...dp.currentDataPlaneRun()!.holds]);
      expect(inv.result).toContain("⟦ref:");
    });
  });
});

describe("ask-user-question", () => {
  it("posts claw-auth its questions with their free text sealed as reply text, ids, types and options plain", async () => {
    const { getAllCustomTools } = await import("xyne-claw-shared");
    const ask = getAllCustomTools().find((t) => t.slug === "ask-user-question")!;
    const pendingQuestions: import("xyne-claw-shared").PendingQuestion[] = [];
    const questions = [
      { id: "scope", label: "Scope", question: "Which version?", type: "single_choice", options: [{ label: "v1", description: "the old one" }, "v2"] },
      { id: "the secret plan text", question: "Why?", type: "open_ended" },
    ];
    await dp.withDataPlaneRun("sess-19", "tok", () =>
      ask.execute({ questions }, { config: { XYNE_CLAW_AUTH_URL: process.env["XYNE_CLAW_AUTH_URL"]! }, pendingQuestions, sealQuestions: (q) => dp.sealReplyTexts(q, dp.QUESTION_TEXT_KEYS) }),
    );
    const m = (i: number) => `⟦ref:r_${String(i).padStart(24, "e")}⟧`;
    const posted = JSON.parse(seen.find((x) => x.path === "/claw/api/v1/pending-questions")!.body);
    // A model id that isn't a short token would be plain text beside the markers: replaced.
    // Options stay plain: flow-action checks the chosen label against them.
    expect(posted.questions).toEqual([{ id: "scope", label: m(0), question: m(1), type: "single_choice", options: [{ label: "v1", description: "the old one" }, "v2", "Skip this question"] }, { id: "q2", question: m(2), type: "open_ended" }]);
    expect(JSON.parse(seen.find((x) => x.path === "/v1/refs/seal")!.body).items.map((it: { text: string; reply?: boolean }) => it.reply)).toEqual(Array(3).fill(true));
    expect(pendingQuestions[0]!.questions).toEqual(posted.questions);
  });
});

describe("a file from a sandbox", () => {
  it("is passed on as it comes, its proof over the call it names", async () => {
    await dp.withDataPlaneRun("sess-17", "tok", async () => {
      const run = dp.currentDataPlaneRun()!;
      let sent = 0;
      const records = new ReadableStream<Uint8Array>({
        pull(c) {
          if (sent++ < 5) c.enqueue(new TextEncoder().encode("record;"));
          else c.close();
        },
      });
      const call = { sandbox: "box-1", namespace: "sandboxes", id: "n.stream.1", cap: 100, previewBytes: 10 };
      expect(await dp.receiveSandboxFile(run, call, records, 5_000)).toMatchObject({ inline: { ref: "r_file" }, chars: 35 });
      const got = seen.find((s) => s.path === "/v1/sandbox/file")!;
      expect(got.body).toBe("record;".repeat(5));
      expect(got.headers["content-type"]).toBe("application/octet-stream");
      expect(JSON.parse(Buffer.from(String(got.headers["x-claw-sandbox-file"]), "base64url").toString())).toEqual(call);
    });
  });
});
