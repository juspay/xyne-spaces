import type { CustomObjectsApi } from "@kubernetes/client-node";
import { afterEach, expect, it, vi } from "vitest";
import { Session } from "./session.js";
import type { SandboxCallSigner } from "./types.js";

/** A session, the claims it deleted, and what it does when the process is told to stop. */
function watched(options: { kept?: boolean; idleTimeoutMs?: number; endsAt?: number } = {}) {
  const deleted: string[] = [];
  const before = process.listeners("SIGTERM");
  const s = new Session({
    sandboxId: "box-1", claimName: "claim-1", namespace: "ns-1", routerUrl: "http://router", ...options,
    k8sClient: { deleteNamespacedCustomObject: async ({ name }: { name: string }) => void deleted.push(name) } as unknown as CustomObjectsApi,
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
