import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const dataDir = await mkdtemp(join(tmpdir(), "sealed-transfer-"));
const runtimeKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
process.env["XYNE_CLAW_DATA_DIR"] = dataDir;
process.env["CLAW_RUNTIME_PRIVATE_KEY"] = runtimeKey.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
process.env["CLAW_ENCRYPTION_URL"] = "http://xyne-claw-encryption:3010";

const { holdRunScopeToken, releaseRunScopeToken } = await import("../src/run-encryption-scope.js");
const { openSealedSession } = await import("../src/sealed-session.js");
const { branchSession, sessionDir } = await import("../src/session-store.js");
const { pinRunTask } = await import("../src/run-context.js");

const now = () => Math.floor(Date.now() / 1000);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const decodeB64 = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString()) as Record<string, unknown>;
const scopeToken = (claims: Record<string, unknown>) =>
  `${b64({ typ: "xyne-claw-scope+jwt" })}.${b64({ org: "org-a", agt: "agent-1", exp: now() + 600, ...claims })}.sig`;
const transferToken = (from: Record<string, unknown>, to: Record<string, unknown>) =>
  `${b64({ typ: "xyne-claw-transfer+jwt" })}.${b64({ org: "org-a", ops: ["reseal"], from, to })}.sig`;

/** xyne-claw-encryption stand-in: data opens only under its exact scope; reseal moves it per the transfer token. */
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
const SOURCE = { sub: "svc-user", agt: "agent-1", conv: "pipeline-1" };
const TARGET = { sub: "alice", agt: "agent-1", conv: "pipeline-1__u__alice" };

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
  // The pipeline run: its transcript, sealed for the service user. (Saved tool results are
  // kept by name at the data plane, which copies them on a fork: its tests/plane.rs.)
  holdRunScopeToken(`run-src-${n}`, "svc-user", scopeToken({ sid: `run-src-${n}`, sub: "svc-user", conv: "pipeline-1" }));
  pinRunTask("pipeline", `run-src-${n}`);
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

describe("full clone of a sealed session into another owner", () => {
  it("re-seals the transcript so the target owner can open it", async () => {
    expect(await branchSession(srcKey, dstKey, "full", transferToken(SOURCE, TARGET))).toBe(true);
    const texts = await asTarget(async (sid) => {
      const { sessionManager } = await openSealedSession(dataDir, sessionDir(dstKey), true, sid);
      return sessionManager.buildSessionContext().messages.map((m) => (m as { content: string }).content);
    });
    expect(texts).toEqual(["Alert: payments 5xx spike, card 4111"]);
    expect((await readdir(join(dataDir, "sessions"))).filter((d) => d.includes("resealing"))).toEqual([]);
  });

  it("does not copy a sealed session without a transfer token", async () => {
    expect(await branchSession(srcKey, dstKey, "full")).toBe(false);
    expect(existsSync(sessionDir(dstKey))).toBe(false);
  });

  it("leaves nothing behind when the token doesn't match the source", async () => {
    const wrong = transferToken({ ...SOURCE, sub: "someone-else" }, TARGET);
    expect(await branchSession(srcKey, dstKey, "full", wrong)).toBe(false);
    expect(existsSync(sessionDir(dstKey))).toBe(false);
    expect((await readdir(join(dataDir, "sessions"))).filter((d) => d.includes("resealing"))).toEqual([]);
  });
});
