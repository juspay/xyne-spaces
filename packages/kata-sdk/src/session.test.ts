import type { CustomObjectsApi } from "@kubernetes/client-node";
import { afterEach, expect, it, vi } from "vitest";
import { Session } from "./session.js";
import type { SandboxCallSigner } from "./types.js";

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
