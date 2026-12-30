import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { CustomObjectsApi } from "@kubernetes/client-node";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { AnswerTooLargeError } from "./answers.js";
import { Session } from "./session.js";
import type { LastUse, SandboxCallSigner } from "./types.js";

/** What all processes note, and when each note was made. */
function shared(at: number | null = null) {
  const state = { at, notes: [] as number[] };
  const lastUse: LastUse = {
    note: async (claimName, time) => {
      expect(claimName).toBe("claim-1");
      state.at = time;
      state.notes.push(time);
    },
    read: async () => state.at,
  };
  return { state, lastUse };
}

/** A session, the claims it deleted, and what it does when the process is told to stop. */
function watched(options: { kept?: boolean; idleTimeoutMs?: number; endsAt?: number; lastUse?: LastUse } = {}, onDelete: () => unknown = () => undefined) {
  const deleted: string[] = [];
  const before = process.listeners("SIGTERM");
  const s = new Session({
    sandboxId: "box-1", claimName: "claim-1", namespace: "ns-1", routerUrl: "http://router", signCall: () => ({}), ...options,
    k8sClient: { deleteNamespacedCustomObject: async ({ name }: { name: string }) => {
      const wait = onDelete();
      if (wait) await wait;
      deleted.push(name);
    } } as unknown as CustomObjectsApi,
  });
  const added = process.listeners("SIGTERM").filter((listener) => !before.includes(listener));
  return { s, deleted, stop: () => added.forEach((listener) => listener("SIGTERM")) };
}

const session = (signCall: SandboxCallSigner = () => ({})) =>
  new Session({ sandboxId: "box-1", claimName: "claim-1", namespace: "ns-1", routerUrl: "http://router", k8sClient: { deleteNamespacedCustomObject: async () => ({}) } as unknown as CustomObjectsApi, signCall });

/** A call whose answer is read. */
const call = async (s: Session, path: string) => (await s.request(path, { method: "GET" })).text();

afterEach(() => vi.unstubAllGlobals());

it("signs each call for its own sandbox and port", async () => {
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok"));
  vi.stubGlobal("fetch", fetched);
  let n = 0;
  const signCall = vi.fn(() => ({ "X-Sandbox-Token": `t${++n}` }));
  const s = session(signCall);
  await s.request("/a", { method: "GET" });
  await s.request("/b", { method: "GET", headers: { "X-Sandbox-Token": "mine", "X-Other": "kept" } });

  expect(signCall).toHaveBeenCalledWith({ sandboxId: "box-1", namespace: "ns-1", port: 8888, method: "GET", path: "/a", query: "", body: "" }, 60);
  const sent = fetched.mock.calls.map(([, init]) => new Headers(init.headers));
  expect(sent.map((h) => h.get("X-Sandbox-Token"))).toEqual(["t1", "t2"]);
  expect(sent[1]!.get("X-Sandbox-ID")).toBe("box-1");
  expect(sent[1]!.get("X-Other")).toBe("kept");
});

it("gives headers for a call to another port", () => {
  const signCall = vi.fn(() => ({ "X-Sandbox-Token": "t" }));
  expect(session(signCall).sandboxHeaders("post", "http://router/mcp?a=1", "{}", 8931)).toEqual({
    "X-Sandbox-ID": "box-1", "X-Sandbox-Namespace": "ns-1", "X-Sandbox-Port": "8931", "X-Sandbox-Token": "t",
  });
  expect(signCall).toHaveBeenCalledWith({ sandboxId: "box-1", namespace: "ns-1", port: 8931, method: "POST", path: "/mcp", query: "a=1", body: "{}" }, 60);
});

it("signs a call with the body it sends", async () => {
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
  vi.stubGlobal("fetch", fetched);
  const signCall = vi.fn<SandboxCallSigner>(() => ({}));
  await session(signCall).requestJson("/execute", { method: "POST", body: '{"command":"true"}' });
  expect(signCall.mock.calls[0]![0].body).toBe(fetched.mock.calls[0]![1].body);
  await expect(session(signCall).request("/x", { method: "POST", body: new Uint8Array(1) })).rejects.toThrow("as text");
  expect(fetched).toHaveBeenCalledTimes(1);
});

it("doesn't follow a redirect", async () => {
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok"));
  vi.stubGlobal("fetch", fetched);
  await session().request("/a", { method: "GET", redirect: "follow" });
  expect(fetched.mock.calls[0]![1].redirect).toBe("error");
});

it("says why the sandbox never became ready", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", async () => new Response("Unauthorized", { status: 401 }));
    const ready = expect(session().waitUntilReady(1_500)).rejects.toThrow("Last error: Unauthorized");
    await vi.advanceTimersByTimeAsync(3_000);
    await ready;
  } finally {
    vi.useRealTimers();
  }
});

it("a kept sandbox stays when the process stops, any other is deleted", async () => {
  const [kept, other] = [watched({ kept: true }), watched()];
  kept.stop();
  other.stop();
  expect(kept.deleted).toEqual([]);
  expect(other.deleted).toEqual(["claim-1"]);
  await kept.s.destroy();
});

it("a kept sandbox goes after its idle timeout, counted from its last use by any process", async () => {
  vi.useFakeTimers();
  try {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    // another process used it 4 minutes before this one's 10 are over
    const { lastUse } = shared(Date.now() + 360_000);
    const { deleted } = watched({ kept: true, idleTimeoutMs: 600_000, lastUse });
    await vi.advanceTimersByTimeAsync(959_000);
    expect(deleted).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deleted).toEqual(["claim-1"]);
    // the sandbox itself isn't asked
    expect(fetched).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("a kept sandbox whose use was never noted counts from after its start", async () => {
  vi.useFakeTimers();
  try {
    const { state, lastUse } = shared();
    const { deleted } = watched({ kept: true, idleTimeoutMs: 600_000, lastUse });
    const started = Date.now() + 1_200_000;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.notes).toEqual([started]);
    await vi.advanceTimersByTimeAsync(1_199_000);
    expect(deleted).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deleted).toEqual(["claim-1"]);
  } finally {
    vi.useRealTimers();
  }
});

it("notes that a kept sandbox is used, once a minute at most, and again when that failed", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", async () => Response.json({}));
    const { state, lastUse } = shared();
    const { s } = watched({ kept: true, lastUse });
    await call(s, "/a");
    await call(s, "/b");
    expect(state.notes).toEqual([Date.now()]);
    await vi.advanceTimersByTimeAsync(61_000);
    await call(s, "/c");
    expect(state.notes).toHaveLength(2);
    const note = vi.spyOn(lastUse, "note").mockRejectedValueOnce(new Error("no Redis"));
    await vi.advanceTimersByTimeAsync(61_000);
    await call(s, "/d");
    await call(s, "/e");
    expect(note).toHaveBeenCalledTimes(2);
    expect(state.notes).toHaveLength(3);
    await s.destroy();
  } finally {
    vi.useRealTimers();
  }
});

it("a kept sandbox whose last use can't be read stays, until its claim's end", async () => {
  vi.useFakeTimers();
  try {
    const lastUse: LastUse = { note: () => Promise.reject(new Error("no Redis")), read: () => Promise.reject(new Error("no Redis")) };
    const { deleted } = watched({ kept: true, idleTimeoutMs: 600_000, endsAt: Date.now() + 3_600_000, lastUse });
    await vi.advanceTimersByTimeAsync(3_500_000);
    expect(deleted).toEqual([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(deleted).toEqual(["claim-1"]);
  } finally {
    vi.useRealTimers();
  }
});

/** A deletion that fails while `failing`, and how often it was tried. */
function flaky() {
  const state = { failing: true, tries: 0 };
  return { state, onDelete: () => {
    state.tries += 1;
    if (state.failing) throw Object.assign(new Error("not now"), { code: 503 });
  } };
}

describe("a deletion that fails", () => {
  let logged: MockInstance;
  beforeEach(() => {
    vi.useFakeTimers();
    logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    logged.mockRestore();
    vi.useRealTimers();
  });

  it("is tried again until it works, and then no more", async () => {
    const { state, onDelete } = flaky();
    const listeners = process.listenerCount("SIGTERM");
    const { s, deleted } = watched({}, onDelete);
    await expect(s.destroy()).rejects.toThrow("Deleting SandboxClaim claim-1 failed: 503 Service Unavailable");
    expect(String(logged.mock.calls[0])).toBe("Failed to delete SandboxClaim claim-1 in ns-1: 503");
    await vi.advanceTimersByTimeAsync(160_000);
    expect(state.tries).toBe(4);
    state.failing = false;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(deleted).toEqual(["claim-1"]);
    // cleaned up as by a deletion that worked at once: no listener, no timer
    expect(process.listenerCount("SIGTERM")).toBe(listeners);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(state.tries).toBe(5);
  });

  it("is tried for a day at most", async () => {
    const { state, onDelete } = flaky();
    const { s } = watched({ idleTimeoutMs: 7 * 86_400_000 }, onDelete);
    await expect(s.destroy()).rejects.toThrow("Deleting SandboxClaim claim-1 failed: 503 Service Unavailable");
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    expect(state.tries).toBe(301);
    state.failing = false;
    await s.destroy();
  });

  it("is tried at once when it is asked for again, and then no more", async () => {
    const { state, onDelete } = flaky();
    const { s } = watched({}, onDelete);
    await expect(s.destroy()).rejects.toThrow("Deleting SandboxClaim claim-1 failed: 503 Service Unavailable");
    state.failing = false;
    await s.destroy();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(state.tries).toBe(2);
  });

  it("fails when the API never answers, and is tried again", async () => {
    let first = true;
    const { s, deleted } = watched({}, () => (first ? ((first = false), new Promise(() => undefined)) : undefined));
    const failed = expect(s.destroy()).rejects.toThrow("took too long");
    await vi.advanceTimersByTimeAsync(30_000);
    await failed;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(deleted).toEqual(["claim-1"]);
  });

  it("of a kept sandbox waits until nobody uses it", async () => {
    const { state: use, lastUse } = shared();
    const { state, onDelete } = flaky();
    const { s, deleted } = watched({ kept: true, idleTimeoutMs: 600_000, lastUse }, onDelete);
    await expect(s.destroy()).rejects.toThrow("Deleting SandboxClaim claim-1 failed: 503 Service Unavailable");
    state.failing = false;
    // another process took it up
    const inUse = setInterval(() => { use.at = Date.now(); }, 60_000);
    await vi.advanceTimersByTimeAsync(3_600_000);
    clearInterval(inUse);
    expect(state.tries).toBe(1);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(deleted).toEqual(["claim-1"]);
  });

  it.each([true, false])("for being unused is put off by the next use (kept: %s)", async (kept) => {
    vi.stubGlobal("fetch", async () => Response.json({}));
    const { lastUse } = shared(Date.now());
    const { state, onDelete } = flaky();
    const { s, deleted } = watched({ kept, idleTimeoutMs: 600_000, lastUse }, onDelete);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.tries).toBe(1);
    state.failing = false;
    await vi.advanceTimersByTimeAsync(200_000);
    await call(s, "/a");
    await vi.advanceTimersByTimeAsync(599_000);
    expect(state.tries).toBe(1);
    await vi.advanceTimersByTimeAsync(601_000);
    expect(deleted).toEqual(["claim-1"]);
  });

  it("for being unused leaves the timer of a call made meanwhile", async () => {
    vi.stubGlobal("fetch", async () => new Response("ok"));
    let refuse = (_: Error) => {};
    let tries = 0;
    const { s } = watched({ idleTimeoutMs: 1_200_000 }, () => (tries++ ? undefined : new Promise((_, reject) => (refuse = reject))));
    await vi.advanceTimersByTimeAsync(1_200_000);
    await call(s, "/a");
    refuse(new Error("not now"));
    await vi.advanceTimersByTimeAsync(1_199_000);
    expect(tries).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tries).toBe(2);
  });

  it("for being unused is tried again when nobody uses it", async () => {
    const { state, onDelete } = flaky();
    const { deleted } = watched({ idleTimeoutMs: 600_000 }, onDelete);
    await vi.advanceTimersByTimeAsync(600_000);
    state.failing = false;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(deleted).toEqual(["claim-1"]);
  });
});

describe("while a call is open", () => {
  let use: ReturnType<typeof shared>;
  let bodies: ReadableStreamDefaultController<Uint8Array>[];
  beforeEach(() => {
    vi.useFakeTimers();
    use = shared();
    bodies = [];
    // a call is answered when its body is ended
    vi.stubGlobal("fetch", async () => new Response(new ReadableStream<Uint8Array>({ start: (body) => void bodies.push(body) })));
  });
  afterEach(() => vi.useRealTimers());
  const marks = () => use.state.notes.length;

  it.each([true, false])("a sandbox stays, and its idle time counts from the end of the last call (kept: %s)", async (kept) => {
    const { s, deleted } = watched({ kept, idleTimeoutMs: 600_000, lastUse: use.lastUse });
    const [one, two] = [call(s, "/a"), call(s, "/b")];
    await vi.advanceTimersByTimeAsync(3_000_000);
    expect(deleted).toEqual([]);
    // so another process sees it is used
    expect(marks()).toBe(kept ? 51 : 0);
    bodies[0]!.close();
    await one;
    await vi.advanceTimersByTimeAsync(1_020_000);
    expect(deleted).toEqual([]);
    expect(marks()).toBe(kept ? 68 : 0);
    bodies[1]!.close();
    await two;
    const marked = marks();
    await vi.advanceTimersByTimeAsync(599_000);
    expect(deleted).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deleted).toEqual(["claim-1"]);
    expect(marks()).toBe(marked);
  });

  it.each([true, false])("a sandbox goes at its end all the same (kept: %s)", async (kept) => {
    const { s, deleted } = watched({ kept, idleTimeoutMs: 600_000, endsAt: Date.now() + 1_500_000, lastUse: use.lastUse });
    void call(s, "/a").catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1_499_000);
    expect(deleted).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deleted).toEqual(["claim-1"]);
    const marked = marks();
    await vi.advanceTimersByTimeAsync(600_000);
    bodies[0]!.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(marks()).toBe(marked);
  });

  it("a call that fails, is refused, is too long or is cancelled has ended", async () => {
    const { s, deleted } = watched({ idleTimeoutMs: 600_000 });
    const failed = expect(call(s, "/a")).rejects.toThrow("gone");
    await vi.advanceTimersByTimeAsync(0);
    bodies[0]!.error(new Error("gone"));
    await failed;
    const open = await s.request("/b", { method: "GET" });
    await open.body!.cancel();
    const long = expect(s.request("/c", { method: "GET" }, 2).then((response) => response.text())).rejects.toThrow("over 2 bytes");
    await vi.advanceTimersByTimeAsync(0);
    bodies[2]!.enqueue(new Uint8Array(3));
    await long;
    for (const answer of [() => Promise.reject(new Error("no answer")), async () => new Response("no", { status: 500 }), async () => new Response(null, { status: 204 })]) {
      vi.stubGlobal("fetch", answer);
      await call(s, "/d").catch(() => undefined);
    }
    await vi.advanceTimersByTimeAsync(600_000);
    expect(deleted).toEqual(["claim-1"]);
  });
});

it("waits out an idle timeout longer than a timer can be", async () => {
  vi.useFakeTimers();
  try {
    const looked = vi.fn(async () => Response.json({ stdout: "0" }));
    vi.stubGlobal("fetch", looked);
    const { s } = watched({ kept: true, idleTimeoutMs: 2 ** 32 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(looked).not.toHaveBeenCalled();
    await s.destroy();
  } finally {
    vi.useRealTimers();
  }
});

/** An answer much longer than anything reads of it: a megabyte, `chunk` after `chunk`. */
function long(chunk: string) {
  const seen = { bytes: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(to) {
      if (seen.bytes >= 1_000_000) return to.close();
      seen.bytes += chunk.length;
      to.enqueue(new TextEncoder().encode(chunk));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { seen, body };
}

it("stops reading an answer at its limit", async () => {
  const { seen, body } = long("x".repeat(1000));
  vi.stubGlobal("fetch", async () => new Response(body));
  await expect(session().requestJson("/a", { method: "GET" }, 10_000)).rejects.toThrow("over 10000 bytes");
  expect(seen.bytes).toBeLessThan(20_000);
  expect(seen.cancelled).toBe(true);
});

const MiB = 1024 * 1024;
it.each<[string, number, (s: Session) => Promise<unknown>]>([
  ["a command's output", 256, (s) => s.commands.run("true")],
  ["a job's output", 256, (s) => s.commands.pollJob("j")],
  ["a job's start", 1, (s) => s.commands.runDetached("true")],
  ["a folder's entries", 8, (s) => s.files.list("/d")],
])("reads %s up to its own limit, and no more", async (_what, limit, call) => {
  const answer = (bytes: number) => vi.stubGlobal("fetch", async () => new Response("x", { headers: { "Content-Length": String(bytes) } }));
  answer(limit * MiB + 1);
  await expect(call(session())).rejects.toThrow(`The sandbox's answer is over ${limit} MiB.`);
  // within it, the answer is read, and found not to be JSON
  answer(limit * MiB);
  await expect(call(session())).rejects.toThrow("isn't the JSON it should be");
});

it("reads a file up to the limit asked for, and 100 MiB at most", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ content: Buffer.alloc(1001).toString("base64"), encoding: "base64" }));
  const { files } = session();
  expect((await files.read("/f", 1001)).byteLength).toBe(1001);
  await expect(files.read("/f", 1000)).rejects.toThrow("The file is over 1000 bytes. Cut out the part you need");
  await expect(files.read("/f", NaN)).rejects.toThrow("maxBytes must be a number");
  vi.stubGlobal("fetch", async () => new Response("x", { headers: { "Content-Length": String(150 * MiB) } }));
  const failed = await files.read("/f", 1024 * MiB).catch((err: unknown) => err);
  expect(failed).toBeInstanceOf(AnswerTooLargeError);
  expect((failed as Error).message).toMatch(/^The file is over 100 MiB\./);
});

it.each([{ length: 5 }, 5, ["AAAA"], null, undefined])("takes a file's content as text only (%j)", async (content) => {
  vi.stubGlobal("fetch", async () => Response.json({ content }));
  await expect(session().files.read("/f")).rejects.toThrow("invalid file");
});

it.each(["null", "5", `"text"`, "not json at all"])("takes only a JSON object or list as an answer (%s)", async (body) => {
  vi.stubGlobal("fetch", async () => new Response(body));
  await expect(session().commands.run("true")).rejects.toThrow(new Error("The sandbox's answer isn't the JSON it should be."));
});

it("says why a file could not be written, without its name", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ stdout: "", stderr: "/bin/bash: line 1: /workspace/a file: No space left on device\n", exit_code: 1 }));
  await expect(session().files.writeStream("/workspace/a file", (async function* () { yield Buffer.from("x"); })())).rejects.toThrow(new Error("No space left on device"));
});

it("ends a call without a limit of its own after five minutes, and leaves a caller's limit as it is", async () => {
  const limits = vi.spyOn(AbortSignal, "timeout");
  try {
    const signals: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      signals.push(init.signal);
      return Response.json({ jobId: "j" });
    });
    const s = session();
    await s.commands.runDetached("true");
    await s.commands.pollJob("j");
    await s.files.write("/f", "x");
    expect(limits.mock.calls).toEqual([[300_000], [300_000], [300_000]]);
    const mine = new AbortController().signal;
    await s.request("/a", { method: "GET", signal: mine });
    expect(signals[0]).toBe(limits.mock.results[0]!.value);
    expect(signals[3]).toBe(mine);
  } finally {
    limits.mockRestore();
  }
});

it("a call whose answer stalls ends with the reason of its limit", async () => {
  const stalls = createServer((_req, res) => void res.writeHead(200).write("{"));
  await new Promise<void>((resolve) => stalls.listen(0, "127.0.0.1", resolve));
  const s = new Session({
    sandboxId: "box-1", claimName: "claim-1", namespace: "ns-1", routerUrl: `http://127.0.0.1:${(stalls.address() as AddressInfo).port}`, k8sClient: {} as CustomObjectsApi, signCall: () => ({}),
  });
  await expect(s.commands.run("true", 200)).rejects.toThrow(/aborted due to timeout/);
  stalls.closeAllConnections();
  stalls.close();
});

it.each([
  [`{"detail":"Could not connect to the backend sandbox: box-1"}`, "Could not connect to the backend sandbox: box-1"],
  [`{"message":"Path not found."}`, "Path not found."],
  [`{"message":"EACCES: permission denied, open '/workspace/a file.txt'"}`, "EACCES: permission denied, open …"],
  [`{"detail":"An internal error occurred in the proxy: ReadError: at http://box-1/read?path=a"}`, "An internal error occurred in the proxy: ReadError: at …"],
  [JSON.stringify({ message: "ENOENT: no such file, open '/w/it's a\nfile.txt'" }), "ENOENT: no such file, open …"],
  [`{"message":"Not found: my folder/a file.txt"}`, "Not found: …"],
  [`{"message":"/workspace/a file.txt"}`, "Sandbox router request failed with status 502."],
  ["one line\nand another", "one line"],
  ["y".repeat(5000), "y".repeat(200)],
  ["<html><body>502 Bad Gateway</body></html>", "Sandbox router request failed with status 502."],
  [`{"other":"text"}`, "Sandbox router request failed with status 502."],
  ["", "Sandbox router request failed with status 502."],
])("says in one short line, without paths, why a call failed (%#)", async (body, message) => {
  vi.stubGlobal("fetch", async () => new Response(body, { status: 502 }));
  await expect(session().request("/a", { method: "GET" })).rejects.toThrow(new Error(message));
});

it("reads only the start of a failed call's answer", async () => {
  const { seen, body } = long("z".repeat(10_000));
  vi.stubGlobal("fetch", async () => new Response(body, { status: 500 }));
  await expect(session().request("/a", { method: "GET" })).rejects.toThrow("zzz");
  expect(seen.bytes).toBeLessThan(200_000);
  expect(seen.cancelled).toBe(true);
});

it("names a path in the body, and in the URL for an older sandbox", async () => {
  const asked: string[] = [];
  const sandboxOf = (older: boolean) => vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = url.slice("http://router".length);
    asked.push(`${init.method} ${path} ${init.body as string | undefined ?? ""}`.trim());
    if (older && init.method === "POST") return new Response(`<pre>Cannot POST ${path}</pre>`, { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
    return Response.json(path.startsWith("/read") ? { content: "aGk=" } : path.startsWith("/list") ? [] : { exists: true });
  });
  for (const older of [false, true]) {
    sandboxOf(older);
    const { files } = session();
    expect((await files.read("/a b")).toString()).toBe("hi");
    expect(await files.list(".")).toEqual([]);
    expect(await files.list("d/e")).toEqual([]);
    expect(await files.exists("a")).toBe(true);
  }
  expect(asked).toEqual([
    'POST /read {"path":"/a b"}', 'POST /list {"path":"."}', 'POST /list {"path":"d/e"}', 'POST /exists {"path":"a"}',
    'POST /read {"path":"/a b"}', "GET /read?path=%2Fa%20b", "GET /list", "GET /list/d%2Fe", "GET /exists/a",
  ]);
});

it("asks no second time for a file that isn't there", async () => {
  const fetched = vi.fn(async () => Response.json({ message: "Path not found." }, { status: 404 }));
  vi.stubGlobal("fetch", fetched);
  await expect(session().files.read("/none")).rejects.toThrow("Path not found.");
  expect(fetched).toHaveBeenCalledTimes(1);
});

it("tells the sandbox how long a command may take", async () => {
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ stdout: "", stderr: "", exit_code: 0 }));
  vi.stubGlobal("fetch", fetched);
  await session().commands.run("true", 1234);
  expect(JSON.parse(fetched.mock.calls[0]![1].body as string)).toEqual({ command: "true", timeoutMs: 1234 });
});
