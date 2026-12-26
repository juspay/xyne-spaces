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
const { branchSession, sessionDir } = await import("../src/session-store.js");
const { forkRefs } = await import("../src/encryption-client.js");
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
const resealCalls: Array<{ url: string; deviceSignature: unknown }> = [];
const forkCalls: Array<{ refs: string[]; files: boolean; deviceSignature: unknown }> = [];
const seal = (scope: unknown, data: string) => "xce1." + b64({ s: scope, d: data });
const opened = (ct: string) => decodeB64(ct.slice(5)) as { s: unknown; d: string };
const fakeService = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const { items } = JSON.parse(String(init?.body)) as { items: Array<Record<string, unknown>> };
  const op = String(url).split("/v1/")[1];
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

describe("full clone of a sealed session into another conversation", () => {
  it("re-seals the transcript through the data plane, with the user's signature, so the target opens it", async () => {
    expect(await branchSession(srcKey, dstKey, "full", transferToken(SOURCE, TARGET), SIGNED)).toBe("created");
    expect(await branchSession(srcKey, dstKey, "full", transferToken(SOURCE, TARGET), SIGNED)).toBe("existed");
    expect(resealCalls.length).toBeGreaterThan(0);
    for (const c of resealCalls) expect(c).toEqual({ url: "http://xyne-claw-data-plane:3011/v1/sessions/fork", deviceSignature: SIGNED });
    const texts = await asTarget(async (sid) => {
      const { sessionManager } = await openSealedSession(dataDir, sessionDir(dstKey), true, sid);
      return sessionManager.buildSessionContext().messages.map((m) => (m as { content: string }).content);
    });
    expect(texts).toEqual(["Alert: payments 5xx spike, card 4111"]);
    expect((await readdir(join(dataDir, "sessions"))).filter((d) => d.includes("resealing"))).toEqual([]);
  });

  it("makes nothing when its references can't be copied, and leaves an earlier branch", async () => {
    const refuse = async () => {
      throw new Error("socket hang up");
    };
    expect(await branchSession(srcKey, dstKey, "full", transferToken(SOURCE, TARGET), SIGNED, refuse)).toBe(false);
    expect(await branchSession(srcKey, dstKey, "lastUser", undefined, undefined, refuse)).toBe(false);
    expect((await readdir(join(dataDir, "sessions"))).filter((d) => d.startsWith(dstKey))).toEqual([]);
    expect(await branchSession(srcKey, dstKey, "lastUser")).toBe("created");
    const before = await readdir(sessionDir(dstKey));
    expect(await branchSession(srcKey, dstKey, "lastUser", undefined, undefined, refuse)).toBe(false);
    expect(await readdir(sessionDir(dstKey))).toEqual(before);
  });

  it("names the target's transcript as new", async () => {
    await new Promise((r) => setTimeout(r, 5));
    const started = new Date().toISOString().replace(/[:.]/g, "-");
    expect(await branchSession(srcKey, dstKey, "full", transferToken(SOURCE, TARGET), SIGNED)).toBe("created");
    const [source, target] = [await readdir(sessionDir(srcKey)), await readdir(sessionDir(dstKey))];
    expect(target).toHaveLength(source.length);
    const createdAt = (name: string) => name.split("_")[0]!;
    expect(createdAt(target[0]!) >= started).toBe(true);
    expect(createdAt(source[0]!) < started).toBe(true);
  });

  it("does not copy a sealed session without a transfer token, or without the user's signature", async () => {
    expect(await branchSession(srcKey, dstKey, "full")).toBe(false);
    expect(await branchSession(srcKey, dstKey, "full", transferToken(SOURCE, TARGET))).toBe(false);
    expect(resealCalls).toEqual([]);
    expect(existsSync(sessionDir(dstKey))).toBe(false);
  });

  it("leaves nothing behind when the token doesn't match the source", async () => {
    const wrong = transferToken({ ...SOURCE, sub: "someone-else" }, TARGET);
    expect(await branchSession(srcKey, dstKey, "full", wrong, SIGNED)).toBe(false);
    expect(existsSync(sessionDir(dstKey))).toBe(false);
    expect((await readdir(join(dataDir, "sessions"))).filter((d) => d.includes("resealing"))).toEqual([]);
  });
});

describe("branching a session with no sealed transcript", () => {
  it("fails, and never branches a plaintext file left in its dir", async () => {
    await mkdir(sessionDir("conv-plain-only"), { recursive: true });
    await writeFile(join(sessionDir("conv-plain-only"), "planted.jsonl"), '{"type":"session","id":"s1"}\n');
    expect(await branchSession("conv-plain-only", "conv-plain-branch", "lastUser")).toBe(false);
    expect(existsSync(sessionDir("conv-plain-branch"))).toBe(false);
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
