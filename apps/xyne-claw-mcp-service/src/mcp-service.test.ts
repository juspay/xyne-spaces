/**
 * End to end: the shared service client (what claw-auth uses, inline credentials only) and the
 * data plane's dispatches → signed HTTP → this app → a real stdio MCP server
 * (__fixtures__/echo-server.mjs).
 */
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { request, type Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { logger } from "xyne-claw-shared";
import type { SharedState } from "./shared-state.js";

// Spaces rounds are stubbed per test; everything else in the module is real.
// Servers start directly here: this host has no bubblewrap (child-sandbox.test.ts covers it).
vi.mock("./child-sandbox.js", () => ({ sandboxed: (command: string, args: string[]) => ({ command, args }) }));

vi.mock("xyne-claw-shared/mcp/spaces-tools/servers", async (importOriginal) => {
  const real = await importOriginal<typeof import("xyne-claw-shared/mcp/spaces-tools/servers")>();
  return { ...real, callSpacesTool: vi.fn(real.callSpacesTool) };
});

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const PRIVATE_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PUBLIC_PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const planePair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const ENC_PRIVATE_PEM = planePair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ENC_PUBLIC_PEM = planePair.publicKey.export({ type: "spki", format: "pem" }).toString();

process.env["ENCRYPTION_KEY"] = "must-not-reach-children";
process.env["DATABASE_URL"] = "postgres://must-not-reach-children";

const { AssertionVerifier, callerKeysFromEnv, parsePublicKeys, SERVICE_ASSERTION_HEADER } = await import("./auth.js");
const { createMcpServiceApp } = await import("./app.js");
const { localSharedState } = await import("./shared-state.js");
const { checkLaunch } = await import("xyne-claw-mcp-common/launch-policy");
const { bodyHash, MCP_SERVICE_PATHS } = await import("xyne-claw-shared/mcp/protocol");
const { poolCloseAll, poolStats } = await import("./pool.js");
const { createMcpServiceClient, McpServiceError } = await import("./mcp-client.testkit.js");

const { callSpacesTool } = await import("xyne-claw-shared/mcp/spaces-tools/servers");

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "echo-server.mjs");

// Connectors for the echo fixture (and launches the policy must refuse), so dispatches can build them.
const { STATIC_ADAPTERS } = await import("xyne-claw-shared/mcp/connectors/static-adapters");
type Command = { cmd: string; args: string[]; env: Record<string, string>; files?: Record<string, string> };
function stdioAdapter(type: string, buildCommand: (c: Record<string, unknown>) => Command): void {
  (STATIC_ADAPTERS as Record<string, unknown>)[type] = { transport: "stdio", type, credentialFields: [], healthCheck: { name: "echo", params: {} }, buildCommand };
}
stdioAdapter("echo", (c) => ({ cmd: process.execPath, args: [FIXTURE], env: { FIXTURE_TOKEN: String(c["token"] ?? "") } }));
stdioAdapter("echo-files", () => ({ cmd: process.execPath, args: [FIXTURE], env: { FIXTURE_TOKEN: "{{file:key.json}}" }, files: { "key.json": "{\"secret\":1}" } }));
stdioAdapter("echo-missing", () => ({ cmd: process.execPath, args: [path.join(path.dirname(FIXTURE), "missing-server.mjs")], env: {} }));
stdioAdapter("echo-noisy", (c) => ({ cmd: process.execPath, args: [path.join(path.dirname(FIXTURE), `missing-${String(c["token"])}.mjs`)], env: {} }));
const REFUSED: Command[] = [
  { cmd: process.execPath, args: ["-e", "process.exit(3)"], env: {} },
  { cmd: "/bin/sh", args: ["-c", "id"], env: {} },
  { cmd: "npx", args: ["-y", "evil-package@1.0.0"], env: {} },
];
REFUSED.forEach((command, i) => stdioAdapter(`refused-${i}`, () => command));
(STATIC_ADAPTERS as Record<string, unknown>)["refused-http"] = {
  transport: "http",
  type: "refused-http",
  credentialFields: [],
  healthCheck: { name: "echo", params: {} },
  buildHttpUrl: () => ({ url: "http://169.254.169.254/latest/meta-data", headers: {} }),
};

let server: Server;
let baseUrl = "";
let client: ReturnType<typeof createMcpServiceClient>;
const mcpExecutor = () => client;
/** What this pod shares with others: a pod of its own, unless a test says otherwise. */
const shared = { ...localSharedState(), onClose: vi.fn<SharedState["onClose"]>() };

beforeAll(async () => {
  const verifier = new AssertionVerifier(
    new Map([
      ["xyne-claw-data-plane", parsePublicKeys(JSON.stringify({ "dp-1": ENC_PUBLIC_PEM }))],
    ]),
    (id, ttlMs) => shared.claimOnce(id, ttlMs),
  );
  // The fixture servers are not installed servers; everything else goes through the real policy.
  const allowFixture = (spec: Parameters<typeof checkLaunch>[0], policy: Parameters<typeof checkLaunch>[1]) =>
    spec.transport === "stdio" && spec.cmd === process.execPath && path.dirname(spec.args[0] ?? "") === path.dirname(FIXTURE)
      ? null
      : checkLaunch(spec, policy);
  server = createMcpServiceApp(verifier, undefined, allowFixture, shared).listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = createMcpServiceClient({
    baseUrl,
    sign: (_method, p, claims) => assertion({ htu: p, ...claims }),
    send: (url, init) => fetch(url, init),
  });
});

afterAll(async () => {
  await poolCloseAll();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** A dispatch with a credential claw-auth issued (inline). */
function req(key: string, token: string, opts: { serverType?: string; tool?: string; args?: Record<string, unknown>; meta?: Record<string, unknown> } = {}) {
  const serverType = opts.serverType ?? "echo";
  return {
    session: { key, serverType, fingerprint: `tok:${token}` },
    connector: { serverType, credentials: { inline: { token } } },
    tool: opts.tool ?? "echo",
    arguments: opts.args ?? {},
    ...(opts.meta ? { meta: opts.meta } : {}),
    flags: {},
  };
}

function text(result: { content: string }): Record<string, unknown> {
  return JSON.parse(result.content) as Record<string, unknown>;
}

function assertion(
  claims: Record<string, unknown>,
  key = ENC_PRIVATE_PEM,
  caller: { iss: string; kid: string } = { iss: "xyne-claw-data-plane", kid: "dp-1" },
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "ES256", typ: "xyne-service+jwt", kid: caller.kid };
  const payload = { iss: caller.iss, aud: "xyne-claw-mcp", iat: now, exp: now + 60, jti: randomUUID(), htm: "POST", ...claims };
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const input = `${enc(header)}.${enc(payload)}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

async function rawPost(p: string, body: string, headers: Record<string, string>): Promise<number> {
  return (await rawPostJson(p, body, headers)).status;
}

async function rawPostJson(p: string, body: string, headers: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${p}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function dispatchBody(key: string, token: string, args: Record<string, unknown>) {
  return {
    session: { key, serverType: "echo", fingerprint: `tok:${token}` },
    connector: { serverType: "echo", credentials: { opened: { token } } },
    tool: "echo",
    arguments: args,
    flags: {},
  };
}

function signedBy(caller: { iss: string; kid: string }, key: string, p: string, body: string): Record<string, string> {
  return { [SERVICE_ASSERTION_HEADER]: assertion({ htu: p, bh: bodyHash(body) }, key, caller) };
}

describe("xyne-claw-mcp service", () => {
  it("starts a session once, reuses it, and keeps claw-auth secrets out of the child", async () => {
    const executor = mcpExecutor();
    const tools = await executor.listTools(req("u1:echo", "a"));
    expect(tools.map((t) => t.name)).toEqual(["echo"]);

    const first = text(await executor.callTool(req("u1:echo", "a", { args: { text: "hi" }, meta: { xyneSpacesAuth: { agentToken: "t1" } } })));
    const second = text(await executor.callTool(req("u1:echo", "a", { args: { text: "again" } })));
    expect(first).toMatchObject({ text: "hi", token: "a", meta: { xyneSpacesAuth: { agentToken: "t1" } }, leaked: [] });
    expect(second["pid"]).toBe(first["pid"]);
  });

  it("restarts the session when the credential fingerprint changes", async () => {
    const executor = mcpExecutor();
    const before = text(await executor.callTool(req("u2:echo", "a")));
    const after = text(await executor.callTool(req("u2:echo", "b")));
    expect(after["token"]).toBe("b");
    expect(after["pid"]).not.toBe(before["pid"]);
  });

  it("evicts scoped sessions so the next call starts fresh", async () => {
    const executor = mcpExecutor();
    const before = text(await executor.callTool(req("u3:echo:ws:w1", "a")));
    const sessionsBefore = poolStats().sessions;
    await executor.evict({ scopedKeys: ["u3:echo"] });
    expect(poolStats().sessions).toBe(sessionsBefore - 1);
    const after = text(await executor.callTool(req("u3:echo:ws:w1", "a")));
    expect(after["pid"]).not.toBe(before["pid"]);
  });

  it("closes a session that was still starting when it was evicted", async () => {
    const before = poolStats().sessions;
    const call = mcpExecutor().callTool(req("u10:echo", "a")).catch(() => undefined);
    await vi.waitFor(() => expect(poolStats().starting).toBe(1), { interval: 1 });
    await mcpExecutor().evict({ scopedKeys: ["u10:echo"] });
    await call;
    await vi.waitFor(() => expect(poolStats()).toEqual({ sessions: before, starting: 0 }));
  });

  it("keeps a session started after the eviction, when the evicted one was still starting", async () => {
    const old = mcpExecutor().callTool(req("u11:echo::app", "a")).catch(() => undefined);
    await vi.waitFor(() => expect(poolStats().starting).toBe(1), { interval: 1 });
    const evicted = mcpExecutor().evict({ scopedKeys: ["u11:echo"] });
    const first = mcpExecutor().callTool(req("u11:echo", "b"));
    await Promise.all([old, evicted]);
    const { pid } = text(await first);
    expect(text(await mcpExecutor().callTool(req("u11:echo", "b")))["pid"]).toBe(pid);
  });

  it("surfaces a tool error with the server's message", async () => {
    const err = await mcpExecutor().callTool(req("u4:echo", "a", { tool: "nope" })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpServiceError);
    expect(err).toMatchObject({ code: "tool-error", message: "Unknown tool: nope" });
  });

  it("rejects unsigned, tampered, replayed and foreign-key requests", async () => {
    const p = MCP_SERVICE_PATHS.restart;
    const body = JSON.stringify({ serverType: "none" });

    expect(await rawPost(p, body, {})).toBe(401);

    const signedForOther = assertion({ htu: p, bh: bodyHash(JSON.stringify({ serverType: "other" })) });
    expect(await rawPost(p, body, { [SERVICE_ASSERTION_HEADER]: signedForOther })).toBe(401);

    const wrongPath = assertion({ htu: MCP_SERVICE_PATHS.evict, bh: bodyHash(body) });
    expect(await rawPost(p, body, { [SERVICE_ASSERTION_HEADER]: wrongPath })).toBe(401);

    const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(await rawPost(p, body, { [SERVICE_ASSERTION_HEADER]: assertion({ htu: p, bh: bodyHash(body) }, other) })).toBe(401);

    const good = assertion({ htu: p, bh: bodyHash(body) });
    expect(await rawPost(p, body, { [SERVICE_ASSERTION_HEADER]: good })).toBe(200);
    expect(await rawPost(p, body, { [SERVICE_ASSERTION_HEADER]: good })).toBe(401);
  });

  it("answers 503 when it can't tell whether an assertion was used", async () => {
    const claim = vi.spyOn(shared, "claimOnce").mockResolvedValueOnce("unavailable");
    const p = MCP_SERVICE_PATHS.restart;
    const body = JSON.stringify({ serverType: "none" });
    expect(await rawPost(p, body, { [SERVICE_ASSERTION_HEADER]: assertion({ htu: p, bh: bodyHash(body) }) })).toBe(503);
    claim.mockRestore();
  });

  it("tells the other pods what it closes, and closes what they announce", async () => {
    const executor = mcpExecutor();
    const announce = vi.spyOn(shared, "announceClose");
    const pid = async () => text(await executor.callTool(req("u20:echo", "t")))["pid"];
    const first = await pid();
    await executor.evict({ scopedKeys: ["u21:echo"], prefixes: ["p:"] });
    expect(announce).toHaveBeenLastCalledWith({ evict: { scopedKeys: ["u21:echo"], prefixes: ["p:"] } });
    expect(await pid()).toBe(first);

    const close = shared.onClose.mock.calls[0]![0];
    await close({ evict: { scopedKeys: ["u20:echo"], prefixes: [] } });
    const second = await pid();
    expect(second).not.toBe(first);
    await close({ restart: { serverType: "echo" } });
    expect(await pid()).not.toBe(second);

    announce.mockRejectedValueOnce(new Error("down"));
    const body = JSON.stringify({ scopedKeys: ["u20:echo"] });
    expect(await rawPost(MCP_SERVICE_PATHS.evict, body, { [SERVICE_ASSERTION_HEADER]: assertion({ htu: MCP_SERVICE_PATHS.evict, bh: bodyHash(body) }) })).toBe(503);
    announce.mockRestore();
  });

  it("refuses launches outside the allowlist, even when correctly signed", async () => {
    const executor = mcpExecutor();
    for (const serverType of [...REFUSED.map((_, i) => `refused-${i}`), "refused-http"]) {
      const err = await executor.callTool(req(`u5-${serverType}`, "", { serverType })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(McpServiceError);
      expect((err as InstanceType<typeof McpServiceError>).code).toBe("launch-not-allowed");
    }
  });

  it("writes launch files for the session and removes them when it closes", async () => {
    const executor = mcpExecutor();
    const report = text(await executor.callTool(req("u6:echo", "", { serverType: "echo-files" })));
    const keyPath = String(report["token"]);
    expect(keyPath).toMatch(/mcp-files-.*key\.json$/);
    const fs = await import("node:fs");
    expect(fs.readFileSync(keyPath, "utf8")).toBe("{\"secret\":1}");
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    await executor.evict({ scopedKeys: ["u6:echo"] });
    expect(fs.existsSync(keyPath)).toBe(false);
  });

  it("accepts only the data plane: claw-auth can neither dispatch, list nor close sessions", async () => {
    const claw = { iss: "xyne-claw-auth", kid: "claw-1" };
    const body = JSON.stringify(req("u9:echo", "z"));
    for (const p of Object.values(MCP_SERVICE_PATHS)) {
      expect(await rawPost(p, body, signedBy(claw, PRIVATE_PEM, p, body))).toBe(401);
      // Its key under the data plane's name.
      expect(await rawPost(p, body, signedBy({ iss: "xyne-claw-data-plane", kid: "claw-1" }, PRIVATE_PEM, p, body))).toBe(401);
    }
    // The data plane has no other route.
    expect(await rawPost("/v1/tools/list", body, signedBy({ iss: "xyne-claw-data-plane", kid: "dp-1" }, ENC_PRIVATE_PEM, "/v1/tools/list", body))).toBe(403);
  });

  it("runs a dispatch from the data plane, building the launch from the connector", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const base = dispatchBody("u10:echo", "d", { text: "hello" });
    // Issued credentials win over stored ones.
    const body = JSON.stringify({ ...base, connector: { serverType: "echo", credentials: { opened: { token: "stored" }, inline: { token: "issued" } } } });
    const { status, json } = await rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body));
    expect(status).toBe(200);
    const result = json["result"] as { content: string };
    expect(JSON.parse(result.content)).toMatchObject({ text: "hello", token: "issued", leaked: [] });
  });

  it("reuses a session only for the same credentials, whatever key and fingerprint a dispatch names", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const asDataPlane = async (token: string) => {
      // claw-auth writes the dispatch: the same key and fingerprint for two people's credentials
      const body = JSON.stringify({ ...dispatchBody("u31:echo", "same", { text: token }), connector: { serverType: "echo", credentials: { opened: { token } } } });
      const { status, json } = await rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body));
      expect(status).toBe(200);
      return JSON.parse((json["result"] as { content: string }).content) as Record<string, unknown>;
    };
    const b = await asDataPlane("person-b");
    const a = await asDataPlane("person-a");
    expect(a["token"]).toBe("person-a");
    expect(a["pid"]).not.toBe(b["pid"]);
    // the same for issued credentials: an empty fingerprint with another token is another session
    const executor = mcpExecutor();
    const one = text(await executor.callTool({ ...req("u32:echo", "one"), session: { key: "u32:echo", serverType: "echo", fingerprint: "" } }));
    const two = text(await executor.callTool({ ...req("u32:echo", "two"), session: { key: "u32:echo", serverType: "echo", fingerprint: "" } }));
    expect([one["token"], two["token"]]).toEqual(["one", "two"]);
    expect(two["pid"]).not.toBe(one["pid"]);
    const again = text(await executor.callTool({ ...req("u32:echo", "two"), session: { key: "u32:echo", serverType: "echo", fingerprint: "" } }));
    expect(again["pid"]).toBe(two["pid"]);
  });

  it("lists a connection's tools for the data plane", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const body = JSON.stringify({ ...dispatchBody("u14:echo", "l", {}), action: "list", tool: "" });
    const { status, json } = await rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body));
    expect(status).toBe(200);
    expect((json["result"] as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual(["echo"]);
  });

  it("reports a tool that failed as tool-error", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const body = JSON.stringify({ ...dispatchBody("u11:echo", "e", {}), tool: "nope" });
    const { status, json } = await rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body));
    expect(status).toBe(502);
    expect(json).toMatchObject({ ok: false, code: "tool-error", error: "Unknown tool: nope" });
  });

  it("answers a caller it doesn't know without waiting for the body", async () => {
    const answer = await new Promise<{ status: number | undefined; connection: string | undefined }>((resolve, reject) => {
      const post = request(`${baseUrl}${MCP_SERVICE_PATHS.dispatch}`, { method: "POST", headers: { "content-type": "application/json", "content-length": 1_000 } }, (res) => {
        resolve({ status: res.statusCode, connection: res.headers.connection });
        post.destroy();
      });
      post.on("error", reject);
      post.write("{");
    });
    expect(answer).toEqual({ status: 401, connection: "close" });
  });

  it("takes a JSON object only", async () => {
    const p = MCP_SERVICE_PATHS.dispatch;
    for (const body of ["{", "[]", "null", '"text"']) {
      expect(await rawPostJson(p, body, signedBy({ iss: "xyne-claw-data-plane", kid: "dp-1" }, ENC_PRIVATE_PEM, p, body)), body).toMatchObject({ status: 400, json: { code: "bad-request" } });
    }
  });

  it("leaves the credential's value out of an error, and what a server wrote out of the log", async () => {
    const written: string[] = [];
    const { level } = logger;
    // Where the logger's console transport writes.
    const { _stdout, _stderr } = console as unknown as Record<"_stdout" | "_stderr", NodeJS.WriteStream>;
    const spies = [_stdout, _stderr].map((s) => vi.spyOn(s, "write").mockImplementation((chunk) => (written.push(String(chunk)), true)));
    try {
      const token = randomUUID();
      const d = MCP_SERVICE_PATHS.dispatch;
      const run = async (connector: Record<string, unknown>, rest: Record<string, unknown>) => {
        const body = JSON.stringify({ ...dispatchBody("u40:echo", "h", {}), connector: { ...connector, credentials: { opened: { token } } }, ...rest });
        return (await rawPostJson(d, body, signedBy({ iss: "xyne-claw-data-plane", kid: "dp-1" }, ENC_PRIVATE_PEM, d, body))).json;
      };
      // A server that repeats it; a header the client can't send, refused before any request.
      expect(await run({ serverType: "echo" }, { tool: token })).toMatchObject({ code: "tool-error", error: "Unknown tool: [hidden]" });
      const httpTemplate = { url: "https://1.1.1.1/mcp", fallbackUrl: "", headers: { "x-key": "a\n{{token}}" } };
      const listed = await run({ serverType: "acme", httpTemplate }, { session: { key: "u40:acme", serverType: "acme", fingerprint: "" }, action: "list", tool: "" });
      expect(listed).toMatchObject({ code: "tool-error", error: expect.stringMatching(/\[hidden\].*invalid header value/s) });
      // What its process writes.
      const noisy = () => run({ serverType: "echo-noisy" }, { session: { key: "u40:noisy", serverType: "echo-noisy", fingerprint: "" } });
      await noisy();
      expect(written.join("")).toContain("list acme failed (TypeError");
      expect(written.join("")).toContain("dispatch echo-noisy/echo failed");
      expect(written.join("")).not.toMatch(/stderr|invalid header value/);
      logger.level = "debug";
      await noisy();
      await vi.waitFor(() => expect(written.join("")).toContain("stderr"));
      expect(written.join("")).not.toContain(token);
    } finally {
      logger.level = level;
      for (const s of spies) s.mockRestore();
    }
  });

  it("answers a dispatch whose credentials are nested deep or have many fields, and goes on", async () => {
    const d = MCP_SERVICE_PATHS.dispatch;
    const run = async (opened: string) => {
      const body = JSON.stringify({ ...dispatchBody("u42:echo", "h", {}), connector: { serverType: "echo", credentials: { opened: "OPENED" } } }).replace('"OPENED"', opened);
      return rawPostJson(d, body, signedBy({ iss: "xyne-claw-data-plane", kid: "dp-1" }, ENC_PRIVATE_PEM, d, body));
    };
    expect(await run(`{"a":${'{"a":'.repeat(3_000)}1${"}".repeat(3_000)}}`)).toEqual({ status: 400, json: { ok: false, code: "bad-request", error: "the credentials can't be read" } });
    expect((await run(JSON.stringify({ token: "[".repeat(5_000) + "]".repeat(5_000) }))).status).toBe(200);
    expect((await run(JSON.stringify(Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`f${i}`, `value-${i}`]))))).status).toBe(200);
  });

  it("ends the call of a caller that closed the connection", async () => {
    const callTool = vi.spyOn(Client.prototype, "callTool");
    const d = MCP_SERVICE_PATHS.dispatch;
    const body = JSON.stringify(dispatchBody("u43:echo", "h", {}));
    callTool.mockImplementationOnce((_args, _schema, options) => new Promise((_resolve, reject) => options!.signal!.addEventListener("abort", () => reject(new Error("aborted")))));
    const left = new AbortController();
    const headers = { "content-type": "application/json", ...signedBy({ iss: "xyne-claw-data-plane", kid: "dp-1" }, ENC_PRIVATE_PEM, d, body) };
    const gone = expect(fetch(`${baseUrl}${d}`, { method: "POST", headers, body, signal: left.signal })).rejects.toThrow();
    await vi.waitFor(() => expect(callTool).toHaveBeenCalled());
    const { signal } = callTool.mock.calls[0]![2]!;
    expect(signal!.aborted).toBe(false);
    left.abort();
    await gone;
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
    // One that was answered is not ended afterwards.
    expect((await rawPost(d, body, signedBy({ iss: "xyne-claw-data-plane", kid: "dp-1" }, ENC_PRIVATE_PEM, d, body)))).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(callTool.mock.lastCall![2]!.signal!.aborted).toBe(false);
    callTool.mockRestore();
  });

  it("refuses a dispatch with an unopened credential, a launch of its own, an unknown connector or bad flags", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const base = dispatchBody("u12:echo", "f", {});
    for (const bad of [
      { ...base, connector: { serverType: "echo", credentials: { sealed: "cred-0123456789abcdef" } } },
      { ...base, session: { ...base.session, launch: { transport: "stdio", cmd: process.execPath, args: [FIXTURE], env: {} } } },
      { ...base, connector: { serverType: "no-such-connector", credentials: {} } },
      { ...base, flags: { throttle: "github" } },
      { ...base, action: "health" },
    ]) {
      const body = JSON.stringify(bad);
      expect(await rawPost(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body))).toBe(400);
    }
  });

  it("starts one of our own servers by name from the servers package", async () => {
    const tools = await mcpExecutor().listTools(req("u8:reddit", "", { serverType: "reddit" }));
    expect(tools.map((t) => t.name)).toContain("search_reddit");
  }, 30_000);

  it("runs Claw's own connector tools in the connector-tools server", async () => {
    const tools = { session: { key: "u13:github::tools", serverType: "github", fingerprint: "" }, connector: { serverType: "github", connectorTools: true, credentials: { inline: { token: "ghp_test" } } }, tool: "", arguments: {}, flags: {} };
    const listed = await mcpExecutor().listTools(tools);
    expect(listed.map((t) => t.name)).toEqual(expect.arrayContaining(["upload-pr-attachment", "github-list-stargazers"]));
    // A tool of another connector isn't served for this one.
    const wrong = await mcpExecutor().callTool({ ...tools, tool: "slack_find_channel" }).catch((e: unknown) => e);
    expect(wrong).toMatchObject({ code: "tool-error", message: "Unknown tool: slack_find_channel" });
  }, 30_000);

  it("reports a failed server start as a service error", async () => {
    const err = await mcpExecutor().callTool(req("u7:echo", "", { serverType: "echo-missing" })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpServiceError);
    expect((err as InstanceType<typeof McpServiceError>).code).toBe("tool-error");
  });
});

describe("Spaces dispatches", () => {
  const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
  const d = MCP_SERVICE_PATHS.dispatch;
  const BODY = { k: 0, method: "POST", path: "/api/tickets/claw", digest: "dg", status: 200, answer: {} };
  const SPACES = { round: 2, lane: "1", opened: {}, sealed: { "bodies 1": { digest: "dg", door: "door", body: "{}" } }, record: { gets: [], bodies: [BODY], host: [] } };
  const spacesBody = (extra: Record<string, unknown> = {}, serverType = "xyne-spaces") => ({
    session: { key: "u20:xyne-spaces", serverType, fingerprint: "" },
    connector: { serverType, credentials: { inline: { url: "http://127.0.0.1:9", token: "t" } } },
    tool: "spaces-whoami",
    arguments: {},
    flags: {},
    ...extra,
  });
  const post = (value: unknown) => {
    const body = JSON.stringify(value);
    return rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body));
  };

  it.each([
    ["a call without a record", spacesBody(), 400],
    ["a malformed record", spacesBody({ spaces: { ...SPACES, sealed: { first: "x" } } }), 400],
    ["a sealed call without its door", spacesBody({ spaces: { ...SPACES, sealed: { "bodies 1": { digest: "dg" } } } }), 400],
    ["a sealed call under another id", spacesBody({ spaces: { ...SPACES, sealed: { "1": { digest: "dg", door: "door" } } } }), 400],
    ["a body entry without its digest", spacesBody({ spaces: { ...SPACES, record: { ...SPACES.record, bodies: [{ ...BODY, digest: undefined }] } } }), 400],
    ["a record for another server type", { ...dispatchBody("u21:echo", "s", {}), spaces: SPACES }, 400],
  ])("refuses %s", async (_name, value, status) => {
    expect((await post(value)).status).toBe(status);
  });

  it("lists the static tools", async () => {
    const { status, json } = await post(spacesBody({ action: "list", tool: "" }));
    expect(status).toBe(200);
    expect((json["result"] as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toContain("spaces-whoami");
  });

  const NEEDS = { open: ["ENC:v1|tk-1|AAAA"], seal: [], door: false, record: { gets: [{ key: "GET http://127.0.0.1:9/x", status: 200, answer: { a: "ENC:v1|tk-1|AAAA" } }], bodies: [], host: [] } };
  it.each([
    ["needs", { needs: NEEDS }, 200, { ok: true, needs: NEEDS }],
    ["a result's facts", { result: { content: [{ type: "text", text: "Created PLAT-1" }], _meta: { facts: { id: "PLAT-1", title: "sealed" } } } }, 200, { ok: true, result: { content: "Created PLAT-1", facts: { id: "PLAT-1" } } }],
    ["a tool error's status", { result: { isError: true, content: [{ type: "text", text: "not found" }], _meta: { httpStatus: 404 } } }, 502, { ok: false, code: "tool-error", error: "not found", httpStatus: 404 }],
    ["a replay divergence", new Error("replay diverged after a write"), 502, { ok: false, code: "tool-error", error: "replay diverged after a write" }],
  ])("passes on %s", async (_name, round, status, reply) => {
    if (round instanceof Error) vi.mocked(callSpacesTool).mockRejectedValueOnce(round);
    else vi.mocked(callSpacesTool).mockResolvedValueOnce(round as Awaited<ReturnType<typeof callSpacesTool>>);
    expect(await post(spacesBody({ spaces: SPACES }))).toEqual({ status, json: reply });
    expect(vi.mocked(callSpacesTool)).toHaveBeenLastCalledWith("xyne-spaces", expect.objectContaining({ transport: "stdio" }), "spaces-whoami", {}, undefined, SPACES);
  });
});

describe("in-process tools: the knowledge base and webfetch", () => {
  const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
  const d = MCP_SERVICE_PATHS.dispatch;
  const body = (serverType: string, tool: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    session: { key: serverType, serverType, fingerprint: "" },
    connector: { serverType, credentials: {} },
    tool,
    arguments: args,
    flags: {},
    ...extra,
  });
  const post = (value: unknown) => {
    const raw = JSON.stringify(value);
    return rawPostJson(d, raw, signedBy(dp, ENC_PRIVATE_PEM, d, raw));
  };

  it.each([
    ["knowledge-base", "kb-search"],
    ["mcp-builtin", "webfetch"],
  ])("lists %s", async (serverType, tool) => {
    const { status, json } = await post(body(serverType, "", {}, { action: "list" }));
    expect(status).toBe(200);
    expect((json["result"] as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toContain(tool);
  });

  it("runs the knowledge base only under a call record", async () => {
    expect((await post(body("knowledge-base", "kb-search", { query: "q" }))).status).toBe(400);
  });

  it("never fetches a private address with webfetch", async () => {
    const { status, json } = await post(body("mcp-builtin", "webfetch", { url: "http://127.0.0.1:9/admin" }));
    expect(status).toBe(200);
    expect((json["result"] as { content: string }).content).toMatch(/^Error:/);
  });
});

describe("AssertionVerifier", () => {
  it("takes an assertion for its own body, once, while it holds", async () => {
    const verifier = new AssertionVerifier(new Map([["xyne-claw-data-plane", parsePublicKeys(JSON.stringify({ "dp-1": ENC_PUBLIC_PEM }))]]));
    const now = Math.floor(Date.now() / 1000);
    const body = Buffer.from("{}");
    const checked = verifier.check(assertion({ htu: "/p", bh: bodyHash(body) }), { method: "POST", path: "/p" }, now);
    if (typeof checked === "string") throw new Error(checked);
    expect(await verifier.take(checked, Buffer.from("[]"), now)).toBe("body-mismatch");
    // A body that took too long to arrive.
    expect(await verifier.take(checked, body, now + 100)).toBe("expired");
    expect(await verifier.take(checked, body, now)).toBeNull();
    expect(await verifier.take(checked, body, now)).toBe("replay");
  });

  it("refuses to run without caller keys", () => {
    expect(new AssertionVerifier(callerKeysFromEnv({})).configured).toBe(false);
    expect(new AssertionVerifier(callerKeysFromEnv({ CLAW_DATA_PLANE_PUBLIC_KEYS: "not json" })).configured).toBe(false);
  });

  it("takes the data plane's keys only, whatever other keys are set", () => {
    const keys = JSON.stringify({ k: PUBLIC_PEM });
    expect([...callerKeysFromEnv({ CLAW_SERVICE_PUBLIC_KEYS: keys, CLAW_DATA_PLANE_PUBLIC_KEYS: keys }).keys()]).toEqual(["xyne-claw-data-plane"]);
    expect(callerKeysFromEnv({ CLAW_DATA_PLANE_PUBLIC_KEYS: keys, MCP_ALLOWED_CALLERS: "someone-else" }).size).toBe(0);
  });
});

describe("a run's file as text", () => {
  const ABOUT = { name: "Q3 plan.csv", mimeType: "text/csv", person: "user-1" };
  const read = async (bytes: string, claims: Record<string, unknown> = {}, key = ENC_PRIVATE_PEM, caller?: { iss: string; kid: string }) => {
    const header = assertion({ htu: MCP_SERVICE_PATHS.fileText, bh: bodyHash(bytes), file: ABOUT, ...claims }, key, caller);
    return rawPostJson(MCP_SERVICE_PATHS.fileText, bytes, { [SERVICE_ASSERTION_HEADER]: header, "content-type": "application/octet-stream" });
  };

  it("gives a file's text under the name the data plane saves it by", async () => {
    expect(await read("a,b\n1,2")).toEqual({ status: 200, json: { ok: true, result: { files: [{ name: "Q3_plan.csv", text: "a,b\n1,2" }] } } });
  });

  it("says in the text when a document can't be read", async () => {
    const { json } = await read("not a pdf", { file: { ...ABOUT, name: "plan.pdf", mimeType: "application/pdf" } });
    const files = (json["result"] as { files: Array<{ name: string; text: string }> }).files;
    expect(files).toEqual([{ name: "plan.pdf.md", text: expect.stringContaining("Failed to extract PDF text") }]);
  });

  it("reads only the bytes and the name that were signed for", async () => {
    expect((await read("other bytes", { bh: bodyHash("a,b") })).status).toBe(401);
    expect((await read("a,b", { file: undefined })).status).toBe(400);
    expect((await read("a,b", { htu: MCP_SERVICE_PATHS.dispatch })).status).toBe(401);
    expect((await read("a,b", {}, PRIVATE_PEM, { iss: "xyne-claw-auth", kid: "claw-1" })).status).toBe(401);
  });

  it("takes a signed file once", async () => {
    const claims = { jti: randomUUID() };
    expect((await read("a", claims)).status).toBe(200);
    expect((await read("a", claims)).status).toBe(401);
  });
});
