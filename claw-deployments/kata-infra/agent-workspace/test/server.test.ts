import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createServer as createSocket, type AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const p256 = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const [runtime, dataPlane, other] = [p256(), p256(), p256()];
const keys = (kid: string, key: KeyObject) => JSON.stringify({ [kid]: key.export({ type: "spki", format: "pem" }) });

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function jwt(typ: string, key: KeyObject, claims: Record<string, unknown>, kid: string): string {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "ES256", typ, kid })}.${b64({ aud: "xyne-sandbox-router", iat: now, exp: now + 60, sbx: hostname(), ns: "ns-1", ...claims })}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

const free = () => new Promise<number>((resolve) => {
  const socket = createSocket().listen(0, () => {
    const { port } = socket.address() as AddressInfo;
    socket.close(() => resolve(port));
  });
});

const root = mkdtempSync(path.join(tmpdir(), "workspace-"));
const started: ChildProcess[] = [];

/** The server as its image starts it, on ports of its own. */
async function serve(env: Record<string, string>, playwright = 1): Promise<{ port: number; browser: number }> {
  const [port, browser] = [await free(), await free()];
  const child = spawn(process.execPath, ["--import", "tsx/esm", "src/main.ts", ...[port, browser, playwright].map(String)], { env: { ...process.env, WORKSPACE_ROOT: root, ...env }, stdio: "ignore" });
  started.push(child);
  for (let i = 0; i < 200; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).then((r) => r.arrayBuffer(), () => undefined)) return { port, browser };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("The server didn't start.");
}

let port = 0;
let browser = 0;
let open = 0;
const reached: { url: string | undefined; headers: IncomingHttpHeaders; body: string }[] = [];
const playwright = createServer((request, response) => {
  if (request.method === "GET") return void response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
  let body = "";
  request.on("data", (chunk) => { body += chunk; }).on("end", () => {
    reached.push({ url: request.url, headers: request.headers, body });
    response.writeHead(202, { "mcp-session-id": "s1" }).end("event: x\n\n");
  });
});

before(async () => {
  await new Promise<void>((resolve) => playwright.listen(0, "127.0.0.1", resolve));
  ({ port, browser } = await serve({
    WORKSPACE_RUNTIME_PUBLIC_KEYS: keys("runtime-1", runtime.publicKey),
    WORKSPACE_DATA_PLANE_PUBLIC_KEYS: keys("dp-1", dataPlane.publicKey),
  }, (playwright.address() as AddressInfo).port));
  open = (await serve({ WORKSPACE_RUNTIME_PUBLIC_KEYS: "", WORKSPACE_DATA_PLANE_PUBLIC_KEYS: "" })).port;
});
after(() => {
  for (const child of started) child.kill("SIGKILL");
  playwright.close();
});

const token = (claims: Record<string, unknown> = {}, key = runtime.privateKey, typ = "xyne-sandbox+jwt", kid = "runtime-1") => jwt(typ, key, { iss: "xyne-claw", port, ...claims }, kid);
const call = (claims: Record<string, unknown> = {}, key = dataPlane.privateKey, typ = "claw-sandbox-call+jwt") => jwt(typ, key, { iss: "xyne-claw-data-plane", jti: randomUUID(), ...claims }, "dp-1");
async function post(route: string, body: unknown, signed: string | undefined = token(), to = port): Promise<{ status: number; body: any }> {
  const response = await fetch(`http://127.0.0.1:${to}${route}`, { method: "POST", headers: { "content-type": "application/json", ...(signed && { "x-sandbox-token": signed }) }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

test("a call the runtime signed for this sandbox and port is answered", async () => {
  const done = { status: 200, body: { stdout: "hi\n", stderr: "", exit_code: 0 } };
  assert.deepEqual(await post("/execute", { command: "echo hi" }), done);
  assert.deepEqual(await post("/execute", { command: "echo hi" }, token({ htm: "POST", htu: "/execute" })), done);
});

test("any other call is refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  const others = {
    none: "",
    "not a token": "a.b.c",
    "another key": token({}, other.privateKey),
    "another key id": token({}, runtime.privateKey, undefined, "runtime-2"),
    "another type": token({}, runtime.privateKey, "xyne-service+jwt"),
    "another issuer": token({ iss: "xyne-claw-auth" }),
    "another audience": token({ aud: "xyne-claw-auth" }),
    "another sandbox": token({ sbx: "box-2" }),
    "another port": token({ port: browser }),
    expired: token({ iat: now - 400, exp: now - 340 }),
    "too long": token({ exp: now + 3600 }),
    "another path": token({ htm: "POST", htu: "/list" }),
    "another method": token({ htm: "GET", htu: "/execute" }),
  };
  for (const [what, signed] of Object.entries(others)) assert.deepEqual(await post("/execute", { command: "true" }, signed), { status: 401, body: { message: "Unauthorized" } }, what);
});

test("a call counts once, for the body and query it was signed with", async () => {
  const bh = (body: string) => createHash("sha256").update(body).digest("base64url");
  const one = (body: string, claims: Record<string, unknown> = {}) => token({ jti: randomUUID(), htm: "POST", htu: "/execute", bh: bh(body), ...claims });
  const file = path.join(mkdtempSync(path.join(tmpdir(), "ran-")), "ran");
  const command = JSON.stringify({ command: `echo x >> ${file}; wc -l < ${file}` });
  const send = async (signed: string, body = command, route = "/execute", headers: Record<string, string> = { "content-type": "application/json" }) =>
    (await fetch(`http://127.0.0.1:${port}${route}`, { method: "POST", headers: { ...headers, "x-sandbox-token": signed }, body })).status;

  const signed = one(command);
  assert.deepEqual((await Promise.all([send(signed), send(signed), send(signed)])).sort(), [200, 401, 401], "at the same time");
  assert.equal(await send(signed), 401, "again");
  const refused = {
    "another body": await send(one("{}")),
    "another body, not as JSON": await send(one(""), command, "/execute", { "content-type": "text/plain" }),
    "no body": await send(one(command), ""),
    "a query it wasn't signed with": await send(one(command), command, "/execute?a=1"),
    "another query": await send(one(command, { htq: "a=2" }), command, "/execute?a=1"),
    "no id": await send(one(command, { jti: undefined })),
    "no hash": await send(one(command, { bh: undefined })),
  };
  for (const [what, status] of Object.entries(refused)) assert.equal(status, 401, what);
  assert.deepEqual((await post("/execute", { command: `wc -l < ${file}` })).body.stdout.trim(), "1", "none of them ran");
  assert.equal(await send(one(command, { htq: "a=1" }), command, "/execute?a=1"), 200);
  const get = () => fetch(`http://127.0.0.1:${port}/services`, { headers: { "x-sandbox-token": token({ jti: randomUUID(), htm: "GET", htu: "/services", bh: bh("") }) } });
  assert.equal((await get()).status, 200);
  // the runtime signed what the router got, not what the router sends
  const work = { tool: "run", args: { command: "true" }, call: call() };
  assert.equal((await post("/tool", work, token({ jti: randomUUID(), htm: "POST", htu: "/sealed/tool", bh: bh("{}") }))).status, 200);
});

test("a sealed call also needs the data plane's signature, and runs once", async () => {
  const work = { tool: "run", args: { command: "echo hi" } };
  const signed = () => token({ htm: "POST", htu: "/sealed/tool" });
  const once = call();
  assert.deepEqual(await post("/tool", { ...work, call: once }, signed()), { status: 200, body: { stdout: "hi\n", stderr: "", exitCode: 0, truncated: false } });
  for (const [what, given] of Object.entries({ again: once, none: undefined, "another key": call({}, other.privateKey), "another sandbox": call({ sbx: "box-2" }), "another type": call({}, dataPlane.privateKey, "x+jwt"), "no id": call({ jti: "" }) })) {
    assert.equal((await post("/tool", { ...work, call: given }, signed())).status, 401, what);
  }
  assert.equal((await post("/file", { path: "x" })).status, 401);
  assert.equal((await post("/file", { path: "x", call: call() })).status, 422, "no such file");
});

test("without keys a call needs no signature", async () => {
  assert.equal((await post("/execute", { command: "true" }, "", open)).status, 200);
  assert.equal((await post("/tool", { tool: "run", args: { command: "true" } }, "", open)).status, 200);
});

test("keys that can't be used stop the start", async () => {
  for (const raw of ["{}", "junk", keys("k", generateKeyPairSync("ec", { namedCurve: "secp384r1" }).publicKey)]) {
    const child = spawn(process.execPath, ["--import", "tsx/esm", "src/main.ts", ...[await free(), await free()].map(String)], { env: { ...process.env, WORKSPACE_ROOT: root, WORKSPACE_RUNTIME_PUBLIC_KEYS: raw }, stdio: "ignore" });
    started.push(child);
    assert.equal(await new Promise((resolve) => child.on("exit", resolve)), 1);
  }
});

test("a browser tool's call goes on to the Playwright MCP server", async () => {
  const send = (signed: string) => fetch(`http://127.0.0.1:${browser}/mcp`, { method: "POST", headers: { "x-sandbox-token": signed }, body: "{}" });
  const answer = await send(token({ port: browser, htm: "POST", htu: "/mcp" }));
  assert.deepEqual([answer.status, answer.headers.get("mcp-session-id"), await answer.text()], [202, "s1", "event: x\n\n"]);
  const [{ url, headers, body }] = reached as [(typeof reached)[number]];
  assert.deepEqual([url, body, headers.host, headers["x-sandbox-token"]], ["/mcp", "{}", `127.0.0.1:${(playwright.address() as AddressInfo).port}`, undefined]);
  assert.equal((await send(token())).status, 401);
  assert.equal(reached.length, 1);
  const named = (body: string) => token({ port: browser, htm: "POST", htu: "/mcp", jti: randomUUID(), bh: createHash("sha256").update(body).digest("base64url") });
  const once = named("{}");
  const statuses = [await send(once), await send(once), await send(named("[]"))].map((a) => a.status);
  assert.deepEqual([statuses, reached.length, reached[1]!.body], [[202, 401, 401], 2, "{}"]);
  const { playwrightMcp } = (await (await fetch(`http://127.0.0.1:${port}/services`, { headers: { "x-sandbox-token": token() } })).json()) as { playwrightMcp: { port: number } };
  assert.equal(playwrightMcp.port, browser);
});

test("a stream's headers come before its first event", async () => {
  const signed = token({ port: browser, htm: "GET", htu: "/mcp" });
  const answer = await fetch(`http://127.0.0.1:${browser}/mcp`, { headers: { "x-sandbox-token": signed }, signal: AbortSignal.timeout(3_000) });
  assert.equal(answer.headers.get("content-type"), "text/event-stream");
  await answer.body!.cancel();
});

test("a path may come in the body or the URL", async () => {
  writeFileSync(path.join(root, "a b.txt"), "text");
  const get = async (route: string) => {
    const response = await fetch(`http://127.0.0.1:${open}${route}`);
    return { status: response.status, body: (await response.json()) as any };
  };
  const file = path.join(root, "a b.txt");
  const content = { status: 200, body: { content: Buffer.from("text").toString("base64"), encoding: "base64" } };
  assert.deepEqual(await post("/read", { path: file }, "", open), content);
  assert.deepEqual(await get(`/read?path=${encodeURIComponent(file)}`), content);
  assert.deepEqual(await post("/exists", { path: "a b.txt" }, "", open), { status: 200, body: { exists: true } });
  assert.deepEqual(await get("/exists/a%20b.txt"), { status: 200, body: { exists: true } });
  assert.deepEqual(await get("/exists/none"), { status: 200, body: { exists: false } });
  assert.deepEqual((await post("/list", { path: "." }, "", open)).body.map((e: any) => [e.name, e.size, e.type]), [["a b.txt", 4, "file"]]);
  assert.deepEqual((await get("/list")).body.length, 1);
  assert.equal((await get("/list/a%20b.txt")).status, 404);
  assert.equal((await post("/read", {}, "", open)).status, 400);
  assert.equal((await post("/read", { path: path.join(root, "none") }, "", open)).status, 404);
  symlinkSync(tmpdir(), path.join(root, "out"));
  assert.equal((await post("/list", { path: "out" }, "", open)).status, 403);
  writeFileSync(path.join(root, "big"), "");
  truncateSync(path.join(root, "big"), 100 * 1024 * 1024 + 1);
  assert.match((await post("/read", { path: path.join(root, "big") }, "", open)).body.message, /over the/);
});

test("a command is stopped after the time its caller gives", async () => {
  const from = Date.now();
  assert.equal((await post("/execute", { command: "sleep 30", timeoutMs: 200 }, "", open)).body.exit_code, 1);
  assert.equal((await post("/tool", { tool: "run", args: { command: "sleep 30" }, timeoutSeconds: 0.2 }, "", open)).body.exitCode, 1);
  assert.ok(Date.now() - from < 10_000);
});

test("a plain call sees no job a sealed one started", async () => {
  const { body: { jobId } } = await post("/tool", { tool: "start", args: { command: "echo hi" } }, "", open);
  assert.equal((await fetch(`http://127.0.0.1:${open}/jobs/${jobId}`)).status, 404);
  assert.equal((await post("/tool", { tool: "job", args: { jobId } }, "", open)).body.error, undefined);
  const plain = await post("/execute/detached", { command: "echo hi" }, "", open);
  assert.equal(plain.status, 202);
  assert.equal((await fetch(`http://127.0.0.1:${open}/jobs/${plain.body.jobId}`)).status, 200);
  assert.equal((await post("/tool", { tool: "job", args: plain.body }, "", open)).body.error, undefined);
});
