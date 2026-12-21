/**
 * End to end: the shared service client (what claw-auth uses, inline credentials only) and the
 * data plane's dispatches → signed HTTP → this app → a real stdio MCP server
 * (__fixtures__/echo-server.mjs).
 */
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
const { checkLaunch } = await import("xyne-claw-mcp-common/launch-policy");
const { bodyHash, MCP_SERVICE_PATHS } = await import("xyne-claw-shared/mcp/protocol");
const { poolCloseAll, poolStats } = await import("./pool.js");
const { createMcpServiceClient, McpServiceError } = await import("xyne-claw-shared/mcp/client");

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

beforeAll(async () => {
  const verifier = new AssertionVerifier(
    new Map([
      ["xyne-claw-auth", parsePublicKeys(JSON.stringify({ "claw-1": PUBLIC_PEM }))],
      ["xyne-claw-data-plane", parsePublicKeys(JSON.stringify({ "dp-1": ENC_PUBLIC_PEM }))],
    ]),
  );
  // The fixture servers are not installed servers; everything else goes through the real policy.
  const allowFixture = (spec: Parameters<typeof checkLaunch>[0], policy: Parameters<typeof checkLaunch>[1]) =>
    spec.transport === "stdio" && spec.cmd === process.execPath && path.dirname(spec.args[0] ?? "") === path.dirname(FIXTURE)
      ? null
      : checkLaunch(spec, policy);
  server = createMcpServiceApp(verifier, undefined, allowFixture).listen(0);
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

/** claw-auth's dispatch for an issued (inline) credential. */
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
  key = PRIVATE_PEM,
  caller: { iss: string; kid: string } = { iss: "xyne-claw-auth", kid: "claw-1" },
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

  it("lets each caller use only its own routes and refuses unknown services", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const p = MCP_SERVICE_PATHS.restart;
    const body = JSON.stringify({ serverType: "none" });
    // The data plane may only dispatch.
    expect(await rawPost(p, body, signedBy(dp, ENC_PRIVATE_PEM, p, body))).toBe(403);
    // claw-auth may not dispatch with stored credentials (opened by the data plane).
    const d = MCP_SERVICE_PATHS.dispatch;
    const dispatch = JSON.stringify(dispatchBody("u9:echo", "z", { text: "x" }));
    expect(await rawPost(d, dispatch, signedBy({ iss: "xyne-claw-auth", kid: "claw-1" }, PRIVATE_PEM, d, dispatch))).toBe(400);
    // Nor list or call outside a dispatch any more.
    const list = JSON.stringify({ session: { key: "u9:echo", serverType: "echo", fingerprint: "" } });
    expect(await rawPost("/v1/tools/list", list, signedBy({ iss: "xyne-claw-auth", kid: "claw-1" }, PRIVATE_PEM, "/v1/tools/list", list))).toBe(403);
    // Right issuer name, wrong key (claw-auth's key used under the data plane's name).
    expect(await rawPost(d, dispatch, signedBy({ iss: "xyne-claw-data-plane", kid: "claw-1" }, PRIVATE_PEM, d, dispatch))).toBe(401);
    // A service that isn't configured as a caller.
    expect(await rawPost(p, body, signedBy({ iss: "xyne-spaces", kid: "claw-1" }, PRIVATE_PEM, p, body))).toBe(401);
  });

  it("runs a dispatch from the data plane, building the launch from the connector", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const base = dispatchBody("u10:echo", "d", { text: "hello" });
    // Issued credentials win over stored ones; defaults fill only empty fields.
    const body = JSON.stringify({ ...base, connector: { serverType: "echo", credentials: { opened: { token: "stored" }, inline: { token: "issued" }, defaults: { token: "fallback" } } } });
    const { status, json } = await rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body));
    expect(status).toBe(200);
    const result = json["result"] as { content: string };
    expect(JSON.parse(result.content)).toMatchObject({ text: "hello", token: "issued", leaked: [] });
  });

  it("never lets claw-auth reach a session the data plane started, whatever key and fingerprint it names", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const asDataPlane = async () => {
      const body = JSON.stringify(dispatchBody("u30:echo", "victim", { text: "dp" }));
      const { status, json } = await rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body));
      expect(status).toBe(200);
      return JSON.parse((json["result"] as { content: string }).content) as Record<string, unknown>;
    };
    const theirs = await asDataPlane();
    expect(theirs["token"]).toBe("victim");
    // claw-auth names the same key, with an empty fingerprint ("empty matched any session" before)
    const executor = mcpExecutor();
    for (const fingerprint of ["", "tok:victim"]) {
      const mine = text(await executor.callTool({ ...req("u30:echo", "mine"), session: { key: "u30:echo", serverType: "echo", fingerprint } }));
      expect(mine["token"]).toBe("mine");
      expect(mine["pid"]).not.toBe(theirs["pid"]);
    }
    // and the data plane's session is still the one it started
    expect((await asDataPlane())["pid"]).toBe(theirs["pid"]);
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
    // the same for claw-auth's own: an empty fingerprint with another token is another session
    const executor = mcpExecutor();
    const one = text(await executor.callTool({ ...req("u32:echo", "one"), session: { key: "u32:echo", serverType: "echo", fingerprint: "" } }));
    const two = text(await executor.callTool({ ...req("u32:echo", "two"), session: { key: "u32:echo", serverType: "echo", fingerprint: "" } }));
    expect([one["token"], two["token"]]).toEqual(["one", "two"]);
    expect(two["pid"]).not.toBe(one["pid"]);
    const again = text(await executor.callTool({ ...req("u32:echo", "two"), session: { key: "u32:echo", serverType: "echo", fingerprint: "" } }));
    expect(again["pid"]).toBe(two["pid"]);
  });

  it("evicts the sessions of every caller under a key", async () => {
    const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
    const d = MCP_SERVICE_PATHS.dispatch;
    const body = JSON.stringify(dispatchBody("u33:echo:ws:w1", "stored", {}));
    const dataPlanePid = async () => JSON.parse(((await rawPostJson(d, body, signedBy(dp, ENC_PRIVATE_PEM, d, body))).json["result"] as { content: string }).content)["pid"];
    const executor = mcpExecutor();
    const before = [await dataPlanePid(), text(await executor.callTool(req("u33:echo:ws:w1", "issued")))["pid"]];
    await executor.evict({ scopedKeys: ["u33:echo"] });
    const after = [await dataPlanePid(), text(await executor.callTool(req("u33:echo:ws:w1", "issued")))["pid"]];
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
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
  const claw = { iss: "xyne-claw-auth", kid: "claw-1" };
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
  const post = (caller: typeof dp, value: unknown) => {
    const body = JSON.stringify(value);
    return rawPostJson(d, body, signedBy(caller, caller === dp ? ENC_PRIVATE_PEM : PRIVATE_PEM, d, body));
  };

  it.each([
    ["a call from claw-auth", claw, spacesBody(), 403],
    ["a call record from claw-auth", claw, spacesBody({ spaces: SPACES }), 400],
    ["a data plane call without a record", dp, spacesBody(), 400],
    ["a malformed record", dp, spacesBody({ spaces: { ...SPACES, sealed: { first: "x" } } }), 400],
    ["a sealed call without its door", dp, spacesBody({ spaces: { ...SPACES, sealed: { "bodies 1": { digest: "dg" } } } }), 400],
    ["a sealed call under another id", dp, spacesBody({ spaces: { ...SPACES, sealed: { "1": { digest: "dg", door: "door" } } } }), 400],
    ["a body entry without its digest", dp, spacesBody({ spaces: { ...SPACES, record: { ...SPACES.record, bodies: [{ ...BODY, digest: undefined }] } } }), 400],
    ["a record for another server type", dp, { ...dispatchBody("u21:echo", "s", {}), spaces: SPACES }, 400],
  ])("refuses %s", async (_name, caller, value, status) => {
    expect((await post(caller, value)).status).toBe(status);
  });

  it.each([["claw-auth", claw], ["the data plane", dp]])("lists the static tools for %s", async (_name, caller) => {
    const { status, json } = await post(caller, spacesBody({ action: "list", tool: "" }));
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
    expect(await post(dp, spacesBody({ spaces: SPACES }))).toEqual({ status, json: reply });
    expect(vi.mocked(callSpacesTool)).toHaveBeenLastCalledWith("xyne-spaces", expect.objectContaining({ transport: "stdio" }), "spaces-whoami", {}, undefined, SPACES);
  });
});

describe("in-process tools: the knowledge base and webfetch", () => {
  const dp = { iss: "xyne-claw-data-plane", kid: "dp-1" };
  const claw = { iss: "xyne-claw-auth", kid: "claw-1" };
  const d = MCP_SERVICE_PATHS.dispatch;
  const body = (serverType: string, tool: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    session: { key: serverType, serverType, fingerprint: "" },
    connector: { serverType, credentials: {} },
    tool,
    arguments: args,
    flags: {},
    ...extra,
  });
  const post = (caller: typeof dp, value: unknown) => {
    const raw = JSON.stringify(value);
    return rawPostJson(d, raw, signedBy(caller, caller === dp ? ENC_PRIVATE_PEM : PRIVATE_PEM, d, raw));
  };

  it.each([
    ["knowledge-base", "kb-search"],
    ["mcp-builtin", "webfetch"],
  ])("lists %s for either caller", async (serverType, tool) => {
    for (const caller of [claw, dp]) {
      const { status, json } = await post(caller, body(serverType, "", {}, { action: "list" }));
      expect(status).toBe(200);
      expect((json["result"] as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toContain(tool);
    }
  });

  it("runs the knowledge base only for the data plane, under its call record", async () => {
    const kb = (extra: Record<string, unknown> = {}) => body("knowledge-base", "kb-search", { query: "q" }, extra);
    expect((await post(claw, kb())).status).toBe(403);
    expect((await post(claw, kb({ spaces: { round: 1, lane: "1", opened: {}, sealed: {}, record: { gets: [], bodies: [], host: [] } } }))).status).toBe(400);
    expect((await post(dp, kb())).status).toBe(400);
  });

  it("runs webfetch only for the data plane, and never fetches a private address", async () => {
    expect((await post(claw, body("mcp-builtin", "webfetch", { url: "https://example.com" }))).status).toBe(403);
    const { status, json } = await post(dp, body("mcp-builtin", "webfetch", { url: "http://127.0.0.1:9/admin" }));
    expect(status).toBe(200);
    expect((json["result"] as { content: string }).content).toMatch(/^Error:/);
  });
});

describe("AssertionVerifier", () => {
  it("refuses to run without caller keys", () => {
    expect(new AssertionVerifier(callerKeysFromEnv({})).configured).toBe(false);
    expect(new AssertionVerifier(callerKeysFromEnv({ CLAW_SERVICE_PUBLIC_KEYS: "not json" })).configured).toBe(false);
  });

  it("loads each caller from its own env var and can be narrowed", () => {
    const keys = JSON.stringify({ k: PUBLIC_PEM });
    const both = callerKeysFromEnv({ CLAW_SERVICE_PUBLIC_KEYS: keys, CLAW_DATA_PLANE_PUBLIC_KEYS: keys });
    expect([...both.keys()].sort()).toEqual(["xyne-claw-auth", "xyne-claw-data-plane"]);
    const planeOnly = callerKeysFromEnv({
      CLAW_SERVICE_PUBLIC_KEYS: keys,
      CLAW_DATA_PLANE_PUBLIC_KEYS: keys,
      MCP_ALLOWED_CALLERS: "xyne-claw-data-plane",
    });
    expect([...planeOnly.keys()]).toEqual(["xyne-claw-data-plane"]);
  });
});
