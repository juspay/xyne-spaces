import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { CustomObjectsApi } from "@kubernetes/client-node";
import { afterEach, expect, it, vi } from "vitest";
import { Session } from "./session.js";
import type { SandboxCallSigner } from "./types.js";

/** A session, the claims it deleted, and what it does when the process is told to stop. */
function watched(options: { kept?: boolean; idleTimeoutMs?: number; endsAt?: number } = {}, onDelete: () => unknown = () => undefined) {
  const deleted: string[] = [];
  const before = process.listeners("SIGTERM");
  const s = new Session({
    sandboxId: "box-1", claimName: "claim-1", namespace: "ns-1", routerUrl: "http://router", ...options,
    k8sClient: { deleteNamespacedCustomObject: async ({ name }: { name: string }) => {
      const wait = onDelete();
      if (wait) await wait;
      deleted.push(name);
    } } as unknown as CustomObjectsApi,
  });
  const added = process.listeners("SIGTERM").filter((listener) => !before.includes(listener));
  return { s, deleted, stop: () => added.forEach((listener) => listener("SIGTERM")) };
}

const session = (signCall?: SandboxCallSigner) =>
  new Session({ sandboxId: "box-1", claimName: "claim-1", namespace: "ns-1", routerUrl: "http://router", k8sClient: { deleteNamespacedCustomObject: async () => ({}) } as unknown as CustomObjectsApi, ...(signCall && { signCall }) });

afterEach(() => vi.unstubAllGlobals());

it("signs each call for its own sandbox and port", async () => {
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok"));
  vi.stubGlobal("fetch", fetched);
  let n = 0;
  const signCall = vi.fn(() => ({ "X-Sandbox-Token": `t${++n}` }));
  const s = session(signCall);
  await s.request("/a", { method: "GET" });
  await s.request("/b", { method: "GET", headers: { "X-Sandbox-Token": "mine", "X-Other": "kept" } });

  expect(signCall).toHaveBeenCalledWith({ sandboxId: "box-1", namespace: "ns-1", port: 8888 }, 60);
  const sent = fetched.mock.calls.map(([, init]) => new Headers(init.headers));
  expect(sent.map((h) => h.get("X-Sandbox-Token"))).toEqual(["t1", "t2"]);
  expect(sent[1]!.get("X-Sandbox-ID")).toBe("box-1");
  expect(sent[1]!.get("X-Other")).toBe("kept");
});

it("gives headers for another port, good for as long as asked", () => {
  const signCall = vi.fn(() => ({ "X-Sandbox-Token": "t" }));
  expect(session(signCall).sandboxHeaders(9223, 600)).toEqual({
    "X-Sandbox-ID": "box-1", "X-Sandbox-Namespace": "ns-1", "X-Sandbox-Port": "9223", "X-Sandbox-Token": "t",
  });
  expect(signCall).toHaveBeenCalledWith({ sandboxId: "box-1", namespace: "ns-1", port: 9223 }, 600);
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
    // another process used it 4 minutes before this one's 10 are over
    let unusedS = 240;
    vi.stubGlobal("fetch", async () => Response.json({ stdout: `${unusedS}\n` }));
    const { deleted } = watched({ kept: true, idleTimeoutMs: 600_000 });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(deleted).toEqual([]);
    unusedS = 600;
    await vi.advanceTimersByTimeAsync(360_000);
    expect(deleted).toEqual(["claim-1"]);
  } finally {
    vi.useRealTimers();
  }
});

it("notes in a kept sandbox that it is used, once a minute at most", async () => {
  vi.useFakeTimers();
  try {
    const commands: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      if (init.body) commands.push((JSON.parse(String(init.body)) as { command: string }).command);
      return Response.json({});
    });
    const { s } = watched({ kept: true });
    await s.request("/a", { method: "GET" });
    await s.request("/b", { method: "GET" });
    expect(commands).toEqual([expect.stringContaining("touch")]);
    await vi.advanceTimersByTimeAsync(61_000);
    await s.request("/c", { method: "GET" });
    expect(commands).toHaveLength(2);
    await s.destroy();
  } finally {
    vi.useRealTimers();
  }
});

it("a kept sandbox whose last use can't be read stays, until its claim's end", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("fetch", async () => new Response("bad gateway", { status: 502 }));
    const { deleted } = watched({ kept: true, idleTimeoutMs: 600_000, endsAt: Date.now() + 3_600_000 });
    await vi.advanceTimersByTimeAsync(3_500_000);
    expect(deleted).toEqual([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(deleted).toEqual(["claim-1"]);
  } finally {
    vi.useRealTimers();
  }
});

it("tries a deletion that failed again, and at once when it is asked again", async () => {
  vi.useFakeTimers();
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let fails = 5;
    const { s, deleted } = watched({}, () => {
      if (fails-- > 0) throw Object.assign(new Error("not now"), { code: 503 });
    });
    await expect(s.destroy()).rejects.toThrow("not now");
    await expect(s.destroy()).rejects.toThrow("not now");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fails).toBe(3);
    // after 5 s, 30 s, 2 min and 5 min
    await vi.advanceTimersByTimeAsync(460_000);
    expect(deleted).toEqual(["claim-1"]);
    expect(String(logged.mock.calls[0])).toBe("Failed to delete SandboxClaim claim-1 in ns-1: 503");
  } finally {
    logged.mockRestore();
    vi.useRealTimers();
  }
});

it("a deletion the API never answers fails, and is tried again", async () => {
  vi.useFakeTimers();
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let first = true;
    const { s, deleted } = watched({}, () => (first ? ((first = false), new Promise(() => undefined)) : undefined));
    const failed = expect(s.destroy()).rejects.toThrow("took too long");
    await vi.advanceTimersByTimeAsync(40_000);
    await failed;
    expect(deleted).toEqual(["claim-1"]);
  } finally {
    logged.mockRestore();
    vi.useRealTimers();
  }
});

it("an unused kept sandbox that can't be deleted is asked again before the next try", async () => {
  vi.useFakeTimers();
  try {
    let unusedS = 600;
    let fails = true;
    vi.stubGlobal("fetch", async () => Response.json({ stdout: `${unusedS}\n` }));
    const { deleted } = watched({ kept: true, idleTimeoutMs: 600_000 }, () => {
      if (fails) throw new Error("not now");
    });
    await vi.advanceTimersByTimeAsync(600_000);
    fails = false;
    // another process took it up
    unusedS = 0;
    await vi.advanceTimersByTimeAsync(500_000);
    expect(deleted).toEqual([]);
    unusedS = 600;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(deleted).toEqual(["claim-1"]);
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
  await expect(session().requestJson("/a", { method: "GET" }, 10_000)).rejects.toThrow("over the limit of 10000 bytes");
  expect(seen.bytes).toBeLessThan(20_000);
  expect(seen.cancelled).toBe(true);
});

it("reads no answer that says it is larger than any the tools need", async () => {
  const { seen, body } = long("x");
  vi.stubGlobal("fetch", async () => new Response(body, { headers: { "Content-Length": String(200 * 1024 * 1024) } }));
  const s = session();
  await expect(s.commands.run("true")).rejects.toThrow("over the limit");
  await expect(s.commands.pollJob("j")).rejects.toThrow();
  await expect(s.files.read("/f")).rejects.toThrow();
  expect(seen.bytes).toBeLessThan(10);
});

it("reads a file up to the limit asked for", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ content: Buffer.alloc(1001).toString("base64"), encoding: "base64" }));
  const { files } = session();
  expect((await files.read("/f", 1001)).byteLength).toBe(1001);
  await expect(files.read("/f", 1000)).rejects.toThrow("over the limit of 1000 bytes");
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
    sandboxId: "box-1", claimName: "claim-1", namespace: "ns-1", routerUrl: `http://127.0.0.1:${(stalls.address() as AddressInfo).port}`, k8sClient: {} as CustomObjectsApi,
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
