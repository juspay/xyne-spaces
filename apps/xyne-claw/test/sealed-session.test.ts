import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";

const runtimeKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
process.env["CLAW_RUNTIME_PRIVATE_KEY"] = runtimeKey.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
process.env["CLAW_ENCRYPTION_URL"] = "http://xyne-claw-encryption:3010";

const { holdRunScopeToken, releaseRunScopeToken } = await import("../src/run-encryption-scope.js");
const { begunBefore, markRunBegun } = await import("../src/handover.js");
const { branchSealedSession, openSealedSession, readPreviousAgentReplySealed } = await import("../src/sealed-session.js");
const { SealedForOtherScopeError } = await import("../src/encryption-client.js");

const now = () => Math.floor(Date.now() / 1000);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (claims: Record<string, unknown> = {}) =>
  `${b64({ typ: "xyne-claw-scope+jwt" })}.${b64({ sid: "run-1", sub: "user-1", org: "org-a", agt: "agent-1", conv: "conv-1", exp: now() + 600, ...claims })}.sig`;

/** xyne-claw-encryption stand-in: binds each item to its exact scope; counts calls. */
let calls = 0;
const fakeService = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  calls++;
  const { items } = JSON.parse(String(init?.body)) as { items: Array<Record<string, unknown>> };
  if (String(url).endsWith("/v1/encrypt")) {
    return new Response(JSON.stringify({ items: items.map((i) => ({ ciphertext: "xce1." + b64({ s: i["scope"], d: i["data"] }) })) }));
  }
  return new Response(
    JSON.stringify({
      items: items.map((i) => {
        const sealed = JSON.parse(Buffer.from(String(i["ciphertext"]).slice(5), "base64url").toString()) as { s: unknown; d: string };
        return JSON.stringify(sealed.s) === JSON.stringify(i["scope"]) ? { data: sealed.d } : { error: "auth-failed" };
      }),
    }),
  );
});

const user = (text: string) => ({ role: "user", content: text, timestamp: Date.now() }) as never;
const assistant = (text: string) =>
  ({
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-completions",
    provider: "litellm",
    model: "m",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  }) as never;
const texts = (sm: SessionManager) =>
  sm.buildSessionContext().messages.map((m) => {
    const c = (m as { content: unknown }).content;
    return typeof c === "string" ? c : (c as Array<{ text?: string }>).map((p) => p.text ?? "").join("");
  });

let dir: string;
beforeAll(() => vi.stubGlobal("fetch", fakeService));
afterAll(() => vi.unstubAllGlobals());
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "sealed-session-"));
  calls = 0;
  holdRunScopeToken("run-1", "user-1", token());
});
afterEach(async () => {
  releaseRunScopeToken("run-1");
  releaseRunScopeToken("run-2");
  await rm(dir, { recursive: true, force: true });
});

async function conversation(): Promise<string> {
  const { sessionManager: sm, transcript } = await openSealedSession(dir, dir, false, "run-1");
  sm.appendMessage(user("What did ACME pay in March?"));
  sm.appendMessage(assistant("ACME paid 4111 dollars."));
  sm.appendMessage(user("And Globex?"));
  sm.appendMessage(assistant("Globex paid 5500 dollars."));
  await transcript.flush();
  return transcript.absPath;
}

describe("sealed transcripts", () => {
  it("writes only sealed entries, with the conversation's shape and no text in the clear", async () => {
    const path = await conversation();
    expect(path.endsWith(".jsonl.enc")).toBe(true);
    expect((await readdir(dir)).filter((n) => n.endsWith(".jsonl"))).toEqual([]);
    const raw = await readFile(path, "utf8");
    for (const secret of ["ACME", "4111", "Globex", "5500"]) expect(raw).not.toContain(secret);
    const metas = raw.trim().split("\n").map((l) => JSON.parse(l.slice(0, l.indexOf("\t"))) as Record<string, string>);
    expect(metas.map((m) => [m["t"], m["r"]])).toEqual([
      ["session", undefined],
      ["message", "user"],
      ["message", "assistant"],
      ["message", "user"],
      ["message", "assistant"],
    ]);
  });

  it("resumes a later run in the same scope and keeps appending", async () => {
    await conversation();
    releaseRunScopeToken("run-1");
    holdRunScopeToken("run-2", "user-1", token({ sid: "run-2" }));
    const second = await openSealedSession(dir, dir, true, "run-2");
    expect(texts(second.sessionManager)).toEqual(["What did ACME pay in March?", "ACME paid 4111 dollars.", "And Globex?", "Globex paid 5500 dollars."]);
    markRunBegun(second.sessionManager, { run: "turn-2", start: "a" });
    second.sessionManager.appendMessage(user("Thanks"));
    await second.transcript.flush();

    const third = await openSealedSession(dir, dir, true, "run-2");
    expect(begunBefore(third.sessionManager.getEntries(), { run: "turn-2", start: "b" })).toBe(true);
    expect(texts(third.sessionManager).at(-1)).toBe("Thanks");
    expect((await readdir(dir)).filter((n) => n.endsWith(".jsonl.enc"))).toHaveLength(1);
  });

  it("batches entries into few service calls", async () => {
    const { sessionManager: sm, transcript } = await openSealedSession(dir, dir, false, "run-1");
    for (let i = 0; i < 50; i++) sm.appendMessage(user(`message ${i}`));
    await transcript.flush();
    calls = 0;
    await openSealedSession(dir, dir, true, "run-1");
    expect(calls).toBe(1);
  });

  it("refuses to open for another user, and never starts a new file over it", async () => {
    await conversation();
    holdRunScopeToken("run-2", "user-2", token({ sid: "run-2", sub: "user-2" }));
    await expect(openSealedSession(dir, dir, true, "run-2")).rejects.toBeInstanceOf(SealedForOtherScopeError);
    expect((await readdir(dir)).filter((n) => n.endsWith(".jsonl.enc"))).toHaveLength(1);
  });

  it("never loads a plaintext transcript: one in the session dir was put there, not written by a run", async () => {
    const plain = SessionManager.create(dir, dir);
    plain.appendMessage(user("planted question about ACME"));
    plain.appendMessage(assistant("planted answer"));
    expect((await readdir(dir)).some((n) => n.endsWith(".jsonl"))).toBe(true);

    const { sessionManager: sm, transcript } = await openSealedSession(dir, dir, true, "run-1");
    expect(texts(sm)).toEqual([]);
    sm.appendMessage(user("a real question"));
    await transcript.flush();
    const sealed = (await readdir(dir)).find((n) => n.endsWith(".jsonl.enc"))!;
    expect(await readFile(join(dir, sealed), "utf8")).not.toContain("ACME");
  });
});

describe("a line's left part", () => {
  /** Change the left part of line `n` of a conversation's transcript. */
  async function change(n: number, fields: Record<string, unknown>): Promise<string> {
    const path = await conversation();
    const lines = (await readFile(path, "utf8")).trim().split("\n");
    const tab = lines[n]!.indexOf("\t");
    lines[n] = JSON.stringify({ ...(JSON.parse(lines[n]!.slice(0, tab)) as object), ...fields }) + lines[n]!.slice(tab);
    await writeFile(path, lines.join("\n") + "\n");
    return path;
  }

  it.each([
    ["role", { r: "user" }],
    ["type", { t: "custom" }],
    ["parent", { p: "elsewhere" }],
    ["parent (null)", { p: null }],
    ["parent (left out)", { p: undefined }],
  ])("must have its entry's %s, or the transcript doesn't open and stays as it is", async (_name, fields) => {
    const path = await change(4, fields);
    const before = await readFile(path, "utf8");
    await expect(openSealedSession(dir, dir, true, "run-1")).rejects.toThrow("doesn't match its entry");
    expect(await readFile(path, "utf8")).toBe(before);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it("must have its entry's id", async () => {
    const path = await conversation();
    const lines = (await readFile(path, "utf8")).trim().split("\n");
    const tab = lines[4]!.indexOf("\t");
    const sealed = JSON.parse(Buffer.from(lines[4]!.slice(tab + 1).slice(5), "base64url").toString()) as { d: string };
    const entry = JSON.parse(Buffer.from(sealed.d, "base64").toString()) as object;
    sealed.d = Buffer.from(JSON.stringify({ ...entry, id: "another" })).toString("base64");
    lines[4] = `${lines[4]!.slice(0, tab)}\txce1.${b64(sealed)}`;
    await writeFile(path, lines.join("\n") + "\n");
    await expect(openSealedSession(dir, dir, true, "run-1")).rejects.toThrow("doesn't match its entry");
  });

  it("is never missing for the header: no new session starts in the file", async () => {
    const path = await conversation();
    const rest = (await readFile(path, "utf8")).split("\n").slice(1).join("\n");
    await writeFile(path, rest);
    await expect(openSealedSession(dir, dir, true, "run-1")).rejects.toThrow("no session header");
    expect(await readFile(path, "utf8")).toBe(rest);
  });

  it("changed to a label is still copied to a branch, which then doesn't open", async () => {
    await change(2, { t: "label" });
    const target = join(dir, "branch");
    await branchSealedSession(dir, target, "lastUser");
    await expect(openSealedSession(target, target, true, "run-1")).rejects.toThrow("doesn't match its entry");
  });

  it.each(["lastUser", "beforeLastUser"] as const)("must have its parent in the file to branch at %s", async (mode) => {
    await change(2, { t: "session" });
    await expect(branchSealedSession(dir, join(dir, "branch"), mode)).rejects.toThrow("is missing");
  });

  it("is checked for the previous reply too", async () => {
    await change(3, { r: "assistant" });
    const path = join(dir, (await readdir(dir))[0]!);
    await writeFile(path, (await readFile(path, "utf8")).trim().split("\n").slice(0, 4).join("\n") + "\n");
    await expect(readPreviousAgentReplySealed(dir, "run-1")).rejects.toThrow("doesn't match its entry");
  });

  it("may list other references than this version finds", async () => {
    await change(4, { f: ["r_other"] });
    expect(texts((await openSealedSession(dir, dir, true, "run-1")).sessionManager)).toHaveLength(4);
  });
});

describe("branching sealed transcripts", () => {
  it.each([
    ["lastUser", ["What did ACME pay in March?", "ACME paid 4111 dollars.", "And Globex?"]],
    ["beforeLastUser", ["What did ACME pay in March?", "ACME paid 4111 dollars."]],
  ] as const)("branches at %s without opening anything", async (mode, expected) => {
    await conversation();
    const target = join(dir, "branch");
    calls = 0;
    const branched = await branchSealedSession(dir, target, mode);
    expect(branched).toBeTruthy();
    expect(calls).toBe(0);
    const { sessionManager } = await openSealedSession(target, target, true, "run-1");
    expect(texts(sessionManager)).toEqual(expected);
  });
});

describe("readPreviousAgentReplySealed", () => {
  it("opens only the last assistant entry", async () => {
    await conversation();
    calls = 0;
    const content = (await readPreviousAgentReplySealed(dir, "run-1")) as Array<{ text: string }>;
    expect(content[0]!.text).toBe("Globex paid 5500 dollars.");
    expect(calls).toBe(1);
  });
});
