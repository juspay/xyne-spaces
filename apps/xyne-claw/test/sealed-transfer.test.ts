import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const dataDir = await mkdtemp(join(tmpdir(), "sealed-transfer-"));
const runtimeKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
process.env["XYNE_CLAW_DATA_DIR"] = dataDir;
process.env["GCS_BUCKET_NAME"] = ""; // no object storage
process.env["CLAW_RUNTIME_PRIVATE_KEY"] = runtimeKey.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
process.env["CLAW_ENCRYPTION_URL"] = "http://xyne-claw-encryption:3010";
process.env["CLAW_DATA_PLANE_URL"] = "http://xyne-claw-data-plane:3011";

const { holdRunScopeToken, releaseRunScopeToken } = await import("../src/run-encryption-scope.js");
const { openSealedSession } = await import("../src/sealed-session.js");
const { forkSession, sessionDir } = await import("../src/session-store.js");
const { forkRefs } = await import("../src/encryption-client.js");
const { runRouter } = await import("../src/routes/run.js");
const { pinRunTask } = await import("../src/run-context.js");

const now = () => Math.floor(Date.now() / 1000);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const decodeB64 = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString()) as Record<string, unknown>;
const scopeToken = (claims: Record<string, unknown>) =>
  `${b64({ typ: "xyne-claw-scope+jwt" })}.${b64({ org: "org-a", agt: "agent-1", exp: now() + 600, ...claims })}.sig`;
const transferToken = (from: Record<string, unknown>, to: Record<string, unknown>) =>
  `${b64({ typ: "xyne-claw-transfer+jwt" })}.${b64({ org: "org-a", ops: ["reseal"], from, to })}.sig`;

/** xyne-claw-encryption stand-in: data opens only under its exact scope. The data plane stand-in
 *  re-seals a fork's chunks per the transfer token, only with the user's device signature. */
let approved: { status: number; body: Record<string, unknown> };
const copyChecks: Array<{ body: unknown; scope: string | undefined; transfer: string | undefined }> = [];
const resealCalls: Array<{ url: string; deviceSignature: unknown }> = [];
const forkCalls: Array<{ refs: string[]; files: boolean; deviceSignature: unknown }> = [];
const seal = (scope: unknown, data: string) => "xce1." + b64({ s: scope, d: data });
const opened = (ct: string) => decodeB64(ct.slice(5)) as { s: unknown; d: string };
const fakeService = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const { items } = JSON.parse(String(init?.body)) as { items: Array<Record<string, unknown>> };
  const op = String(url).split("/v1/")[1];
  if (op === "sessions/check-copy") {
    const headers = init?.headers as Record<string, string>;
    copyChecks.push({ body: JSON.parse(String(init?.body)), scope: headers["x-claw-scope-token"], transfer: headers["x-claw-transfer-token"] });
    return new Response(JSON.stringify(approved.body), { status: approved.status });
  }
  if (op === "encrypt") return new Response(JSON.stringify({ items: items.map((i) => ({ ciphertext: seal(i["scope"], String(i["data"])) })) }));
  if (op === "decrypt") {
    return new Response(
      JSON.stringify({
        items: items.map((i) => {
          const o = opened(String(i["ciphertext"]));
          return JSON.stringify(o.s) === JSON.stringify(i["scope"]) ? { data: o.d } : { error: "auth-failed" };
        }),
      }),
    );
  }
  const body = JSON.parse(String(init?.body)) as { deviceSignature?: unknown; refs?: string[]; files?: boolean };
  resealCalls.push({ url: String(url), deviceSignature: body.deviceSignature });
  if (typeof body.deviceSignature !== "string") return new Response(JSON.stringify({ error: "device-signature-required" }), { status: 403 });
  if (body.refs) {
    forkCalls.push({ refs: body.refs, files: body.files === true, deviceSignature: body.deviceSignature });
    return new Response(JSON.stringify({ items: [], copied: body.refs.filter((r) => r !== "r_gone"), missing: body.refs.filter((r) => r === "r_gone"), failed: [] }));
  }
  const token = decodeB64(String((init?.headers as Record<string, string>)["x-claw-transfer-token"]).split(".")[1]!);
  const owner = (side: Record<string, string>, path: unknown) => ({ org: token["org"], user: side["sub"], agent: side["agt"], conversation: side["conv"], path });
  return new Response(
    JSON.stringify({
      items: items.map((i) => {
        const o = opened(String(i["ciphertext"]));
        const from = owner(token["from"] as Record<string, string>, i["path"]);
        return JSON.stringify(o.s) === JSON.stringify(from)
          ? { ciphertext: seal(owner(token["to"] as Record<string, string>, i["path"]), o.d) }
          : { error: "auth-failed" };
      }),
    }),
  );
});

const user = (text: string) => ({ role: "user", content: text, timestamp: Date.now() }) as never;
const SOURCE = { sub: "alice", agt: "agent-1", conv: "thread-1" };
const TARGET = { sub: "alice", agt: "agent-1", conv: "thread-2" };
const SIGNED = "dev.payload.sig";
const noRefs = async () => {};

beforeAll(() => vi.stubGlobal("fetch", fakeService));
afterAll(async () => {
  vi.unstubAllGlobals();
  await rm(dataDir, { recursive: true, force: true });
});

let n = 0;
let srcKey: string;
let dstKey: string;
beforeEach(async () => {
  n++;
  srcKey = `src_${n}`;
  dstKey = `dst_${n}`;
  resealCalls.length = 0;
  // The source thread's run: its transcript, sealed for its conversation. (Saved tool results
  // are kept by name at the data plane, which copies them on a fork: its tests/plane.rs.)
  holdRunScopeToken(`run-src-${n}`, "alice", scopeToken({ sid: `run-src-${n}`, sub: "alice", conv: SOURCE.conv }));
  pinRunTask("thread", `run-src-${n}`);
  const { sessionManager, transcript } = await openSealedSession(dataDir, sessionDir(srcKey), false, `run-src-${n}`);
  sessionManager.appendMessage(user("Alert: payments 5xx spike, card 4111"));
  await transcript.flush();
  releaseRunScopeToken(`run-src-${n}`);
});

async function asTarget<T>(fn: (sid: string) => Promise<T>): Promise<T> {
  const sid = `run-dst-${n}`;
  holdRunScopeToken(sid, "alice", scopeToken({ sid, sub: "alice", conv: TARGET.conv }));
  pinRunTask("fork", sid);
  try {
    return await fn(sid);
  } finally {
    releaseRunScopeToken(sid);
  }
}

const sessions = async () => (await readdir(join(dataDir, "sessions"))).sort();

describe("forkSession", () => {
  it("re-seals the transcript through the data plane, with the user's signature, so the target opens it", async () => {
    expect(await forkSession(srcKey, dstKey, transferToken(SOURCE, TARGET), SIGNED, noRefs)).toBe("copied");
    expect(resealCalls.length).toBeGreaterThan(0);
    for (const c of resealCalls) expect(c).toEqual({ url: "http://xyne-claw-data-plane:3011/v1/sessions/fork", deviceSignature: SIGNED });
    const texts = await asTarget(async (sid) => {
      const { sessionManager } = await openSealedSession(dataDir, sessionDir(dstKey), true, sid);
      return sessionManager.buildSessionContext().messages.map((m) => (m as { content: string }).content);
    });
    expect(texts).toEqual(["Alert: payments 5xx spike, card 4111"]);
    expect((await sessions()).filter((d) => d.includes("resealing"))).toEqual([]);
  });

  it("makes nothing when its references can't be copied", async () => {
    const refuse = async () => {
      throw new Error("socket hang up");
    };
    expect(await forkSession(srcKey, dstKey, transferToken(SOURCE, TARGET), SIGNED, refuse)).toBe("failed");
    expect((await sessions()).filter((d) => d.startsWith(dstKey))).toEqual([]);
  });

  it("names the target's transcript as new", async () => {
    await new Promise((r) => setTimeout(r, 5));
    const started = new Date().toISOString().replace(/[:.]/g, "-");
    expect(await forkSession(srcKey, dstKey, transferToken(SOURCE, TARGET), SIGNED, noRefs)).toBe("copied");
    const [source, target] = [await readdir(sessionDir(srcKey)), await readdir(sessionDir(dstKey))];
    expect(target).toHaveLength(source.length);
    const createdAt = (name: string) => name.split("_")[0]!;
    expect(createdAt(target[0]!) >= started).toBe(true);
    expect(createdAt(source[0]!) < started).toBe(true);
  });

  it("copies a subagent's current transcript, named as new too", async () => {
    const folder = join("subagents", "researcher", "handle-1");
    const sid = `run-sub-${n}`;
    holdRunScopeToken(sid, "alice", scopeToken({ sid, sub: "alice", conv: SOURCE.conv }));
    pinRunTask("thread", sid);
    for (const text of ["an earlier one", "the current one"]) {
      const { sessionManager, transcript } = await openSealedSession(dataDir, join(sessionDir(srcKey), folder), false, sid);
      sessionManager.appendMessage(user(text));
      await transcript.flush();
      await new Promise((r) => setTimeout(r, 5));
    }
    releaseRunScopeToken(sid);
    expect(await forkSession(srcKey, dstKey, transferToken(SOURCE, TARGET), SIGNED, noRefs)).toBe("copied");
    const [before, after] = [await readdir(join(sessionDir(srcKey), folder)), await readdir(join(sessionDir(dstKey), folder))];
    expect([before.length, after.length]).toEqual([2, 1]);
    expect(before.every((name) => name < after[0]!)).toBe(true);
    const texts = await asTarget(async (run) => {
      const { sessionManager } = await openSealedSession(dataDir, join(sessionDir(dstKey), folder), true, run);
      return sessionManager.buildSessionContext().messages.map((m) => (m as { content: string }).content);
    });
    expect(texts).toEqual(["the current one"]);
  });

  it("leaves out a subagent's transcript another person's run sealed", async () => {
    const folder = join("subagents", "researcher", "handle-1");
    const sid = `run-other-${n}`;
    holdRunScopeToken(sid, "bob", scopeToken({ sid, sub: "bob", conv: SOURCE.conv }));
    pinRunTask("thread", sid);
    const { sessionManager, transcript } = await openSealedSession(dataDir, join(sessionDir(srcKey), folder), false, sid);
    sessionManager.appendMessage(user("Bob's question"));
    await transcript.flush();
    releaseRunScopeToken(sid);
    expect(await forkSession(srcKey, dstKey, transferToken(SOURCE, TARGET), SIGNED, noRefs)).toBe("copied");
    expect(await readdir(join(sessionDir(dstKey), folder))).toEqual([]);
    expect((await readdir(sessionDir(dstKey))).filter((name) => name.endsWith(".jsonl.enc"))).toHaveLength(1);
  });

  it("leaves nothing behind when the token doesn't match the source", async () => {
    const wrong = transferToken({ ...SOURCE, sub: "someone-else" }, TARGET);
    expect(await forkSession(srcKey, dstKey, wrong, SIGNED, noRefs)).toBe("failed");
    expect(existsSync(sessionDir(dstKey))).toBe(false);
    expect((await sessions()).filter((d) => d.includes("resealing"))).toEqual([]);
  });
});

describe("POST /clone-session", () => {
  let conv: string;
  const signed = { scopeToken: "scope", deviceSignature: SIGNED };
  const key = (id: string) => `${id}_helper`;
  const answer = (over: Record<string, unknown> = {}) => ({ status: 200, body: { user: "alice", agent: "helper", from: conv, to: conv, ...over } });

  /** A chat of three turns kept at `key(conv)`, sealed for the conversation. */
  beforeEach(async () => {
    conv = `chat-${n}`;
    approved = answer();
    copyChecks.length = 0;
    await inChat(async (sid) => {
      const { sessionManager, transcript } = await openSealedSession(dataDir, sessionDir(key(conv)), false, sid);
      for (const text of ["one", "two", "three"]) sessionManager.appendMessage(user(text));
      await transcript.flush();
    });
  });

  async function inChat<T>(fn: (sid: string) => Promise<T>): Promise<T> {
    const sid = `run-chat-${n}`;
    holdRunScopeToken(sid, "alice", scopeToken({ sid, sub: "alice", conv }));
    pinRunTask("chat", sid);
    try {
      return await fn(sid);
    } finally {
      releaseRunScopeToken(sid);
    }
  }
  const texts = (k: string) =>
    inChat(async (sid) => {
      const { sessionManager } = await openSealedSession(dataDir, sessionDir(k), true, sid);
      return sessionManager.buildSessionContext().messages.map((m) => (m as { content: string }).content);
    });

  async function clone(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const layers = (runRouter as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> }).stack;
    const reply = { status: 200, body: undefined as unknown };
    const res = { status: (code: number) => ((reply.status = code), res), json: (b: unknown) => ((reply.body = b), res) };
    await layers.find((l) => l.route?.path === "/clone-session")!.route!.stack.at(-1)!.handle({ body }, res);
    return reply;
  }
  const branch = (from: string, to: string) => ({ sourceConversationId: key(from), targetConversationId: key(to), branchMode: "beforeLastUser", signed });

  it("starts a branch up to the last user message, and a branch of that branch", async () => {
    expect(await clone(branch(conv, `${conv}__branch__m1`))).toEqual({ status: 200, body: { success: true } });
    expect(copyChecks).toEqual([{ body: { deviceSignature: SIGNED, branch: key(`${conv}__branch__m1`) }, scope: "scope", transfer: undefined }]);
    expect(await texts(key(`${conv}__branch__m1`))).toEqual(["one", "two"]);
    expect(await clone(branch(`${conv}__branch__m1`, `${conv}__branch__m2`))).toEqual({ status: 200, body: { success: true } });
    expect(await texts(key(`${conv}__branch__m2`))).toEqual(["one"]);
  });

  it("copies nothing the data plane refuses, can't check or wasn't asked about", async () => {
    const before = await sessions();
    const body = branch(conv, `${conv}__branch__m1`);
    approved = { status: 403, body: { error: "signature-replayed" } };
    expect(await clone(body)).toEqual({ status: 403, body: { success: false, error: "signature-replayed" } });
    approved = { status: 503, body: { error: "vault unavailable" } };
    expect((await clone(body)).status).toBe(502);
    copyChecks.length = 0;
    expect((await clone({ ...body, signed: undefined })).status).toBe(403);
    // A whole session, with or without sealed files, goes with a transfer token and a signature.
    await mkdir(sessionDir(key(`${conv}-plain`)), { recursive: true });
    for (const source of [conv, `${conv}-plain`]) {
      const fork = { sourceConversationId: key(source), targetConversationId: dstKey, branchMode: "full", encryptionTransferToken: "t" };
      expect(await clone(fork)).toEqual({ status: 403, body: { success: false, error: "device-signature-required" } });
      expect((await clone({ ...fork, signed, encryptionTransferToken: undefined })).status).toBe(403);
    }
    expect(copyChecks).toEqual([]);
    expect(await sessions()).toEqual([...before, key(`${conv}-plain`)].sort());
  });

  it("copies only between sessions of the conversation, person and agent the data plane answers with", async () => {
    const before = await sessions();
    const ok = branch(conv, `${conv}__branch__m1`);
    for (const [over, body] of [
      [{ from: "chat-other", to: "chat-other" }, ok],
      [{ agent: "else" }, ok],
      [{ agent: "digital-twin" }, { ...ok, sourceConversationId: `${conv}_digital-twin`, targetConversationId: `${conv}__branch__m1_digital-twin` }],
      [{}, { ...ok, sourceConversationId: key("chat-other") }],
      [{}, { ...ok, targetConversationId: key("chat-other__branch__m1") }],
      [{}, { ...ok, targetConversationId: key(`${conv}__branch__m1__branch__m2`) }],
      [{}, { ...ok, targetConversationId: key(`${conv}__build__m1`) }],
      [{}, { ...ok, targetConversationId: key(conv) }],
      // A fork goes to the conversation's own session, never into a branch.
      [{ to: dstKey }, { ...ok, branchMode: "full", encryptionTransferToken: "t" }],
      [{ to: "chat-new" }, { ...ok, branchMode: "full", encryptionTransferToken: "t", targetConversationId: key("chat-else") }],
    ] as const) {
      approved = answer(over);
      expect(await clone(body), JSON.stringify([over, body])).toEqual({ status: 400, body: { success: false, error: "not the sessions signed for" } });
    }
    expect(await sessions()).toEqual(before);
  });

  it("never writes into a branch that is there", async () => {
    await clone(branch(conv, `${conv}__branch__m1`));
    expect((await clone(branch(conv, `${conv}__branch__m1`))).status).toBe(409);
    expect(await texts(key(`${conv}__branch__m1`))).toEqual(["one", "two"]);
  });

  it("forks the whole session with its references on the fork's signature, and keeps one already there", async () => {
    forkCalls.length = 0;
    const to = `${conv}-fork`;
    const transfer = transferToken({ ...SOURCE, conv }, { ...TARGET, conv: to });
    const fork = { sourceConversationId: key(conv), targetConversationId: key(to), branchMode: "full", signed, encryptionTransferToken: transfer, refs: ["r_kept"] };
    approved = answer({ to });
    expect(await clone(fork)).toEqual({ status: 200, body: { success: true } });
    expect(copyChecks).toEqual([{ body: { deviceSignature: SIGNED }, scope: "scope", transfer }]);
    expect(forkCalls).toEqual([{ refs: ["r_kept"], files: true, deviceSignature: SIGNED }]);
    expect(existsSync(sessionDir(key(to)))).toBe(true);
    expect(await clone(fork)).toEqual({ status: 200, body: { success: true, targetExisted: true } });
    expect(forkCalls).toHaveLength(1);
  });

  it("branches no session without a sealed transcript", async () => {
    await mkdir(sessionDir(key(`${conv}__branch__plain`)), { recursive: true });
    await writeFile(join(sessionDir(key(`${conv}__branch__plain`)), "planted.jsonl"), '{"type":"session","id":"s1"}\n');
    expect(await clone(branch(`${conv}__branch__plain`, `${conv}__branch__m1`))).toEqual({ status: 200, body: { success: false } });
    expect(existsSync(sessionDir(key(`${conv}__branch__m1`)))).toBe(false);
  });
});

describe("the references of a forked session", () => {
  it("are copied through the data plane with the signature, saved results on the first batch, in batches", async () => {
    forkCalls.length = 0;
    const refs = [...Array.from({ length: 600 }, (_, i) => `r_${i}`), "r_gone"];
    expect(await forkRefs(transferToken(SOURCE, TARGET), SIGNED, refs)).toEqual({ copied: 600, missing: 1 });
    expect(forkCalls.map((c) => [c.refs.length, c.files, c.deviceSignature])).toEqual([
      [500, true, SIGNED],
      [101, false, SIGNED],
    ]);
    // A fork with no references still copies the saved results.
    forkCalls.length = 0;
    await forkRefs(transferToken(SOURCE, TARGET), SIGNED, []);
    expect(forkCalls).toEqual([{ refs: [], files: true, deviceSignature: SIGNED }]);
  });
});
