/** How many stdio servers one process holds, and which calls they finish, with real ones (__fixtures__/slow-server.mjs). */
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { logger } from "xyne-claw-shared";
import { bodyHash, MCP_SERVICE_PATHS } from "xyne-claw-shared/mcp/protocol";
import { STATIC_ADAPTERS } from "xyne-claw-shared/mcp/connectors/static-adapters";

vi.mock("./child-sandbox.js", () => ({ sandboxed: (command: string, args: string[]) => ({ command, args }) }));
vi.setConfig({ testTimeout: 30_000 });
vi.stubEnv("MCP_MAX_SESSIONS", "2");
vi.stubEnv("MCP_ALLOWED_HTTP_HOSTS", "127.0.0.1");
const { poolCallTool, poolCloseAll, poolEvict, poolRestart, poolStats } = await import("./pool.js");

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "slow-server.mjs");
const dir = mkdtempSync(path.join(tmpdir(), "pool-limit-"));

/** Calls the server of `key`; the answer is its pid. */
const call = async (key: string, fingerprint = "f", until?: string, size?: number) => {
  const launch = { transport: "stdio" as const, cmd: process.execPath, args: [FIXTURE], env: {} };
  const result = await poolCallTool({ key, serverType: "slow", fingerprint, launch, hide: (text) => text }, "data-plane", "wait", { until, size });
  return Number((result.content as Array<{ text: string }>)[0]!.text);
};
/** A call that runs until `finish`. */
const running = (key: string, fingerprint?: string) => {
  const until = path.join(dir, randomUUID());
  return { answer: call(key, fingerprint, until), finish: () => writeFileSync(until, "") };
};
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

afterEach(() => poolCloseAll());
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true });
});

it("closes the longest idle server for a new one, once its process is gone", async () => {
  const a = await call("a");
  const b = await call("b");
  expect(await call("a")).toBe(a);
  const c = await call("c");
  expect([alive(a), alive(b), alive(c)]).toEqual([true, false, true]);
  expect(await call("a")).toBe(a);
});

it("keeps a server from the moment a call looks it up or joins its start", async () => {
  const a = await call("a");
  await call("b");
  // `a` is the longest idle; its call has not gone out yet when `c` asks for a place.
  expect((await Promise.all([call("a"), call("c")]))[0]).toBe(a);
  const both = await Promise.all([call("d"), call("d"), call("a")]);
  expect(both[0]).toBe(both[1]);
});

it("starts a waiting server when a call ends", async () => {
  const [a, b] = [running("a"), running("b")];
  const c = call("c");
  await vi.waitFor(() => expect(poolStats()).toEqual({ sessions: 2, starting: 1 }));
  a.finish();
  const pid = await a.answer;
  expect(await c).not.toBe(pid);
  expect(alive(pid)).toBe(false);
  b.finish();
  await b.answer;
});

it("answers a caller 429 when every server stays busy", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { AssertionVerifier, SERVICE_ASSERTION_HEADER } = await import("./auth.js");
  const { createMcpServiceApp } = await import("./app.js");
  (STATIC_ADAPTERS as Record<string, unknown>)["slow"] = { transport: "stdio", type: "slow", credentialFields: [], healthCheck: { name: "wait", params: {} }, buildCommand: () => ({ cmd: process.execPath, args: [FIXTURE], env: {} }) };
  const server = createMcpServiceApp(new AssertionVerifier(new Map([["xyne-claw-data-plane", new Map([["dp-1", publicKey]])]])), undefined, () => null).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const busy = [running("a"), running("b")];
  try {
    const htu = MCP_SERVICE_PATHS.dispatch;
    const body = JSON.stringify({ session: { key: "c", serverType: "slow", fingerprint: "f" }, connector: { serverType: "slow", credentials: { opened: {} } }, tool: "wait", arguments: {}, flags: {} });
    const iat = Math.floor(Date.now() / 1000);
    const claims = { iss: "xyne-claw-data-plane", aud: "xyne-claw-mcp", iat, exp: iat + 60, jti: randomUUID(), htm: "POST", htu, bh: bodyHash(body) };
    const input = [{ alg: "ES256", typ: "xyne-service+jwt", kid: "dp-1" }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
    const signature = sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${htu}`, { method: "POST", headers: { "content-type": "application/json", [SERVICE_ASSERTION_HEADER]: `${input}.${signature}` }, body });
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 429, body: { ok: false, code: "unavailable", error: "Too many connector calls are running at the moment. Try again shortly." } });
  } finally {
    for (const { finish } of busy) finish();
    server.close();
  }
  await Promise.all(busy.map(({ answer }) => answer));
  expect(await call("c")).toBeGreaterThan(0);
});

it("finishes a call on the old server after new credentials, and gives new calls a new one", async () => {
  const old = running("a", "old");
  const next = await call("a", "new");
  expect(poolStats().sessions).toBe(2);
  old.finish();
  const pid = await old.answer;
  expect(next).not.toBe(pid);
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
  expect(await call("a", "new")).toBe(next);
});

it("ends a call at once when its server crashes or its session is closed, a replaced one's too", async () => {
  const a = await call("a");
  const crashed = running("a").answer;
  process.kill(a, "SIGKILL");
  await expect(crashed).rejects.toThrow(/closed/i);

  const old = running("b", "old").answer;
  await call("b", "new");
  const closed = expect(old).rejects.toThrow(/closed/i);
  expect(await poolEvict({ scopedKeys: ["b"] })).toBe(2);
  await closed;
});

it("keeps the place of a closed server until its process is gone", async () => {
  const a = await call("a");
  await call("b");
  // Its close comes back while the process still runs.
  const close = vi.spyOn(StdioClientTransport.prototype, "close").mockResolvedValueOnce(undefined);
  const c = call("c");
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect([alive(a), poolStats()]).toEqual([true, { sessions: 1, starting: 1 }]);
  process.kill(a, "SIGKILL");
  expect(await c).toBeGreaterThan(0);
  close.mockRestore();
});

it("frees a place at once when no process was started", async () => {
  const missing = (key: string, cmd: string) => poolCallTool({ key, serverType: "slow", fingerprint: "f", launch: { transport: "stdio", cmd, args: ["-y", "not-installed@1.0.0"], env: {} }, hide: (text) => text }, "data-plane", "wait", {});
  await expect(missing("x", path.join(dir, "no-such-command"))).rejects.toThrow("ENOENT");
  for (const key of ["y", "z"]) await expect(missing(key, "npx")).rejects.toThrow("not installed");
  const start = vi.spyOn(StdioClientTransport.prototype, "start");
  const a = call("a");
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  start.mockRestore();
  expect(await a).toBeGreaterThan(0);
});

it("closes a server that is still starting, and a later call gets one of its own", async () => {
  for (const close of [() => poolEvict({ scopedKeys: ["a"] }), () => poolRestart("slow"), () => poolCloseAll()]) {
    const cut = expect(call("a")).rejects.toThrow("closed while its server was starting");
    await vi.waitFor(() => expect(poolStats()).toEqual({ sessions: 0, starting: 1 }));
    const closed = close();
    expect(await call("a")).toBeGreaterThan(0);
    await Promise.all([cut, closed]);
    expect(poolStats()).toEqual({ sessions: 1, starting: 0 });
    await poolCloseAll();
  }
});

it("says that a reply is too large, and the next call gets a new server", async () => {
  const a = await call("a");
  const other = expect(running("a").answer).rejects.toThrow(/larger than 20 MB.*check whether it was done/);
  expect(await call("a", "f", undefined, 12 * 1024 * 1024)).toBe(a);
  await expect(call("a", "f", undefined, 21 * 1024 * 1024)).rejects.toThrow(/larger than 20 MB/);
  expect(await call("a")).not.toBe(a);
  await other;
});

it("starts a new HTTP session after the server no longer knows the old one", async () => {
  const known = new Set<string>();
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      const { id, method } = JSON.parse(body || "{}") as { id?: number; method?: string };
      const session = String(req.headers["mcp-session-id"] ?? "");
      if (method === "initialize") {
        const next = randomUUID();
        known.add(next);
        const result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "h", version: "1" } };
        return res.writeHead(200, { "content-type": "application/json", "mcp-session-id": next }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
      }
      if (!known.has(session)) return res.writeHead(404).end();
      if (method !== "tools/call") return res.writeHead(req.method === "GET" ? 405 : 202).end();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: session }] } }));
    });
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const ask = () => poolCallTool({ key: "h", serverType: "http", fingerprint: "f", launch: { transport: "http", url, headers: {} }, hide: (text) => text }, "data-plane", "wait", {});
  try {
    const first = await ask();
    expect(await ask()).toEqual(first);
    known.clear();
    await expect(ask()).rejects.toThrow();
    expect(await ask()).not.toEqual(first);
  } finally {
    await poolCloseAll();
    server.closeAllConnections();
    server.close();
  }
});

it("says that an HTTP server's reply is too large, as JSON and as a stream, and keeps a long stream of small events", async () => {
  const MB = 1024 * 1024;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += String(chunk)));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body || "{}") as { id?: number; method?: string; params?: { arguments: { stream: boolean; events: number; size: number; split?: boolean } } };
      const result = (value: unknown) => JSON.stringify({ jsonrpc: "2.0", id, result: value });
      if (method === "initialize") return res.writeHead(200, { "content-type": "application/json" }).end(result({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "h", version: "1" } }));
      if (method !== "tools/call") return res.writeHead(req.method === "GET" ? 405 : 202).end();
      const { stream, events, size, split } = params!.arguments;
      const answer = result({ content: [{ type: "text", text: "x".repeat(size * MB) }] });
      if (!stream) return res.writeHead(200, { "content-type": "application/json" }).end(answer);
      res.writeHead(200, { "content-type": "text/event-stream" });
      // Two events that are over the limit only together, their ends split over two chunks.
      if (split) {
        const half = `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "x".repeat(12 * MB) } })}\n`;
        res.write(half);
        return setTimeout(() => {
          res.write(`\n${half}`);
          setTimeout(() => res.end(`\ndata: ${answer}\n\n`), 100);
        }, 100);
      }
      const note = JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "x".repeat(4 * MB) } });
      for (let i = 0; i < events; i++) res.write(`data: ${note}\n\n`);
      res.end(`data: ${answer}\n\n`);
    });
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const ask = (args: Record<string, unknown>) => poolCallTool({ key: "h", serverType: "http", fingerprint: "f", launch: { transport: "http", url, headers: {} }, hide: (text) => text }, "data-plane", "wait", args);
  try {
    for (const stream of [false, true]) await expect(ask({ stream, events: 0, size: 21 }), String(stream)).rejects.toThrow(/larger than 20 MB/);
    expect(poolStats().sessions).toBe(0);
    expect((await ask({ stream: true, events: 8, size: 1 })).content).toHaveLength(1);
    expect((await ask({ stream: true, events: 0, size: 1, split: true })).content).toHaveLength(1);
    await expect(ask({ stream: true, events: 0, size: 20 })).rejects.toThrow(/larger than 20 MB/);
  } finally {
    await poolCloseAll();
    server.closeAllConnections();
    server.close();
  }
});

it("gives back the places of callers that left, while they waited, joined a start or had a call running", async () => {
  const left = new AbortController();
  const leaving = (key: string, until?: string) =>
    poolCallTool({ key, serverType: "slow", fingerprint: "f", launch: { transport: "stdio", cmd: process.execPath, args: [FIXTURE], env: {} }, hide: (text) => text }, "data-plane", "wait", { until }, undefined, left.signal);
  const [a, b] = [await call("a"), await call("b")];
  const never = path.join(dir, "never");
  const gone = Promise.allSettled([leaving("a", never), leaving("b", never), leaving("c")]);
  await vi.waitFor(() => expect(poolStats()).toEqual({ sessions: 2, starting: 1 }));
  left.abort();
  expect((await gone).map(({ status }) => status)).toEqual(["rejected", "rejected", "rejected"]);
  expect(poolStats()).toEqual({ sessions: 2, starting: 0 });
  expect(await call("d")).toBeGreaterThan(0);
  expect([a, b].filter(alive)).toHaveLength(1);
  // A start goes on for the caller that stays.
  const other = new AbortController();
  const target = { key: "e", serverType: "slow", fingerprint: "f", launch: { transport: "stdio" as const, cmd: process.execPath, args: [FIXTURE], env: {} }, hide: (text: string) => text };
  const quits = expect(poolCallTool(target, "data-plane", "wait", {}, undefined, other.signal)).rejects.toThrow();
  const stays = call("e");
  await vi.waitFor(() => expect(poolStats().starting).toBe(1));
  other.abort();
  await quits;
  expect(await stays).toBeGreaterThan(0);
});

it("gives back the place of a caller that left while its task waits for the next poll", async () => {
  const left = new AbortController();
  const work = vi.spyOn(Client.prototype, "callTool").mockReturnValueOnce(new Promise(() => {}));
  const target = { key: "a", serverType: "slow", fingerprint: "f", launch: { transport: "stdio" as const, cmd: process.execPath, args: [FIXTURE], env: {} }, hide: (text: string) => text };
  const quits = expect(poolCallTool(target, "data-plane", "wait", {}, undefined, left.signal)).rejects.toThrow();
  await vi.waitFor(() => expect(work).toHaveBeenCalled());
  left.abort();
  await quits;
  work.mockRestore();
  expect(await Promise.all([call("b"), call("c")])).toHaveLength(2);
});

it("frees the place of a server that doesn't start", async () => {
  const missing = { key: "x", serverType: "slow", fingerprint: "f", launch: { transport: "stdio" as const, cmd: process.execPath, args: [`${FIXTURE}.missing`], env: {} }, hide: (text: string) => text };
  for (let i = 0; i < 3; i++) await expect(poolCallTool(missing, "data-plane", "wait", {})).rejects.toThrow();
  expect(await Promise.all([call("a"), call("b")])).toHaveLength(2);
});

it("logs what a server writes without its credentials, a line too long to keep whole too", async () => {
  const { hideValues } = await import("./hide-values.js");
  const token = randomUUID();
  const written: string[] = [];
  const { _stdout } = console as unknown as { _stdout: NodeJS.WriteStream };
  const spy = vi.spyOn(_stdout, "write").mockImplementation((chunk) => (written.push(String(chunk)), true));
  const { level } = logger;
  logger.level = "debug";
  try {
    const launch = { transport: "stdio" as const, cmd: process.execPath, args: ["-e", `process.stderr.write("start " + "${token}".repeat(120)); setTimeout(() => process.stderr.write(" end\\n"), 200)`], env: {} };
    await expect(poolCallTool({ key: "long", serverType: "slow", fingerprint: "f", launch, hide: hideValues({ token }) }, "data-plane", "wait", {})).rejects.toThrow();
    await vi.waitFor(() => expect(written.join("")).toContain("stderr"));
  } finally {
    logger.level = level;
    spy.mockRestore();
  }
  const line = written.find((text) => text.includes("stderr"))!;
  expect(line).toContain("start [hidden]");
  expect(line.replaceAll("[hidden]", "")).not.toContain(token.slice(0, 4));
});

it("takes 32 when MCP_MAX_SESSIONS is empty, and only a positive whole number", async () => {
  for (const [value, max] of [["", 32], [" 8 ", 8], ["0", 0], ["-1", 0], ["1.5", 0], ["many", 0]] as const) {
    vi.stubEnv("MCP_MAX_SESSIONS", value);
    vi.resetModules();
    const pool = import("./pool.js");
    if (max) expect((await pool).MAX_STDIO_SESSIONS, value).toBe(max);
    else await expect(pool, value).rejects.toThrow(`MCP_MAX_SESSIONS must be a positive whole number, not "${value}"`);
  }
});
