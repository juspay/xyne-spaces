import { describe, it, expect, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { CustomObjectsApi, KubeConfig } from "@kubernetes/client-node";
import { readySandbox } from "./__tests__/ready-sandbox.js";
import { deleteClaim, ownedClaims } from "./claims.js";
import { KataClient } from "./client.js";
import { runOnce } from "./run-once.js";

type CreateArgs = [{ body: { metadata: { name: string } } }];

function makeClient(overrides: Partial<Record<keyof CustomObjectsApi, unknown>> = {}) {
  const createNamespacedCustomObject = vi.fn().mockResolvedValue({});
  const getNamespacedCustomObject = vi.fn().mockResolvedValue({});
  const deleteNamespacedCustomObject = vi.fn().mockResolvedValue({});
  const k8sClient = {
    createNamespacedCustomObject,
    getNamespacedCustomObject,
    deleteNamespacedCustomObject,
    ...overrides,
  } as unknown as CustomObjectsApi;
  const client = new KataClient({
    routerUrl: "http://router.test",
    minCreateSpacingMs: 0,
    k8sClient,
  });
  return { client, createNamespacedCustomObject, deleteNamespacedCustomObject };
}

function createdClaimName(createFn: ReturnType<typeof vi.fn>): string {
  const args = createFn.mock.calls[0] as CreateArgs;
  return args[0].body.metadata.name;
}

describe("KataClient.createSession claim cleanup", () => {
  it("deletes the claim it created when the ready-wait times out, and propagates the original error", async () => {
    const { client, createNamespacedCustomObject, deleteNamespacedCustomObject } = makeClient();

    await expect(client.createSession({ readyTimeoutMs: 0 })).rejects.toThrow(
      /Timed out waiting for SandboxClaim .* to bind to a sandbox\./,
    );

    const claimName = createdClaimName(createNamespacedCustomObject);
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
    const [deleteParams] = deleteNamespacedCustomObject.mock.calls[0]!;
    expect(deleteParams.name).toBe(claimName);
  });

  it("does not mask the original error when the cleanup delete itself fails", async () => {
    const deleteNamespacedCustomObject = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("boom"), { code: 500 }));
    const { client } = makeClient({ deleteNamespacedCustomObject });

    await expect(client.createSession({ readyTimeoutMs: 0 })).rejects.toThrow(
      /Timed out waiting for SandboxClaim .* to bind to a sandbox\./,
    );
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
  });

  it("treats a 404 on cleanup delete as success and still propagates the original error", async () => {
    const deleteNamespacedCustomObject = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("not found"), { code: 404 }));
    const { client } = makeClient({ deleteNamespacedCustomObject });

    await expect(client.createSession({ readyTimeoutMs: 0 })).rejects.toThrow(
      /Timed out waiting for SandboxClaim/,
    );
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
  });
});

it("hands its signer to the sessions it creates", async () => {
  const k8sClient = {
    createNamespacedCustomObject: async () => ({}),
    deleteNamespacedCustomObject: async () => ({}),
    getNamespacedCustomObject: async ({ plural }: { plural: string }) =>
      plural === "sandboxclaims"
        ? { status: { sandbox: { name: "box-1" } } }
        : { status: { phase: "Running", conditions: [{ type: "Ready", status: "True" }] } },
  } as unknown as CustomObjectsApi;
  const signCall = vi.fn(() => ({ "X-Sandbox-Token": "t" }));
  const client = new KataClient({ routerUrl: "http://router.test", minCreateSpacingMs: 0, k8sClient, signCall });
  const session = await client.createSession({ namespace: "ns-1" });
  expect(session.sandboxHeaders()["X-Sandbox-Token"]).toBe("t");
  expect(signCall).toHaveBeenCalledWith({ sandboxId: "box-1", namespace: "ns-1", port: 8888 }, 60);
  await session.destroy();
});

it("a one-shot sandbox lasts through its ready wait and its command", async () => {
  const { client, createNamespacedCustomObject } = makeClient();
  const start = Date.now();
  await expect(client.withSession({ timeoutMs: 290_000, readyTimeoutMs: 1 }, async () => undefined)).rejects.toThrow();
  const [{ body }] = createNamespacedCustomObject.mock.calls[0] as [{ body: { spec: { lifecycle: { shutdownTime: string } } } }];
  expect(Date.parse(body.spec.lifecycle.shutdownTime) - start).toBeGreaterThan(290_000);
});

it("removes other processes' sandboxes that nobody used for their idle timeout, and no others", async () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  // what each says of its last use, and how long ago it was made; the idle timeout is 10 minutes
  const boxes: Record<string, [said: string | undefined, madeMinutesAgo: number]> = {
    idle: ["601", 60],
    used: ["599", 60],
    unreachable: [undefined, 60],
    garbled: ["", 60],
    starting: ["unused", 20],
    "never-used": ["unused", 40],
  };
  const items = Object.entries(boxes).map(([name, [, made]]) => ({
    metadata: { name, creationTimestamp: minutesAgo(made), labels: { "xyne.ai/sandbox-owner": "o", "xyne.ai/sandbox-idle-ms": "600000" } },
    spec: { sandboxTemplateRef: { name: "t" }, lifecycle: { shutdownTime: minutesAgo(-60) } },
    status: { sandbox: { name } },
  }));
  const { client, deleteNamespacedCustomObject } = makeClient({ listNamespacedCustomObject: async () => ({ items }) });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const said = boxes[new Headers(init.headers).get("X-Sandbox-ID")!]![0];
    return said === undefined ? new Response("bad gateway", { status: 502 }) : Response.json({ stdout: `${said}\n` });
  });
  try {
    expect(await client.removeIdleSessions()).toEqual(["idle", "never-used"]);
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(2);
    // one this process uses is looked after by its own timer
    const mine = await client.findSessions("o");
    expect(await client.removeIdleSessions()).toEqual([]);
    await Promise.all(mine.map(({ session }) => session.destroy()));
  } finally {
    vi.unstubAllGlobals();
  }
});

const failure = (code: number) => Object.assign(new Error("no"), { code });

it("spaces the claims of one template over all clients of the process, in order, and refuses one that would wait over ten minutes", async () => {
  vi.useFakeTimers();
  try {
    const madeAt: Record<string, number[]> = { a: [], b: [] };
    const start = Date.now();
    const create = (template: string) => {
      const k8sClient = {
        ...readySandbox,
        createNamespacedCustomObject: async () => void madeAt[template]!.push(Date.now() - start),
        deleteNamespacedCustomObject: async () => ({}),
      } as unknown as CustomObjectsApi;
      return new KataClient({ routerUrl: "http://router.test", namespace: "spaced", template, k8sClient }).createSession();
    };
    const sessions = [...Array.from({ length: 61 }, () => create("a")), create("b")];
    await expect(create("a")).rejects.toThrow("Too many sandboxes are starting right now");
    await vi.advanceTimersByTimeAsync(601_000);
    expect(madeAt).toEqual({ a: Array.from({ length: 61 }, (_, n) => n * 10_000), b: [0] });
    // the refused one took no turn
    sessions.push(create("a"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(madeAt["a"]!.at(-1)).toBe(610_000);
    await Promise.all(sessions.map(async (session) => (await session).destroy()));
  } finally {
    vi.useRealTimers();
  }
});

it("a sandbox lives a day at most, and its idle timeout is no longer", async () => {
  const { client, createNamespacedCustomObject } = makeClient(readySandbox);
  const days = 24 * 60 * 60_000;
  const session = await client.createSession({ timeoutMs: 30 * days, idleTimeoutMs: 30 * days, owner: "o" });
  const [{ body }] = createNamespacedCustomObject.mock.calls[0] as [{ body: { metadata: { labels: Record<string, string> }; spec: { lifecycle: { shutdownTime: string } } } }];
  expect(Date.parse(body.spec.lifecycle.shutdownTime)).toBeLessThanOrEqual(Date.now() + days);
  expect(body.metadata.labels["xyne.ai/sandbox-idle-ms"]).toBe(String(days));
  await session.destroy();
});

it("makes no sandbox for a time that isn't one", async () => {
  const { client, createNamespacedCustomObject } = makeClient(readySandbox);
  for (const ms of [NaN, 0, -1]) {
    await expect(client.createSession({ timeoutMs: ms })).rejects.toThrow("timeoutMs must be a positive number");
    await expect(client.createSession({ idleTimeoutMs: ms })).rejects.toThrow("idleTimeoutMs must be a positive number");
    // not hidden by the start-up time added to it
    await expect(client.withSession({ timeoutMs: ms }, async () => undefined)).rejects.toThrow("timeoutMs must be a positive number");
    await expect(runOnce(client, { command: "true", timeoutMs: ms })).rejects.toThrow("timeoutMs must be a positive number");
  }
  for (const ms of [NaN, -1]) {
    await expect(client.createSession({ readyTimeoutMs: ms })).rejects.toThrow("readyTimeoutMs must be");
    await expect(runOnce(client, { command: "true", readyTimeoutMs: ms })).rejects.toThrow("readyTimeoutMs must be");
    await expect(runOnce(client, { command: "true", maxOutputFileBytes: ms })).rejects.toThrow("limits on output files");
  }
  expect(createNamespacedCustomObject).not.toHaveBeenCalled();
});

it("deletes a claim whose create got no answer, and again in case the create came later; none that was refused", async () => {
  vi.useFakeTimers();
  try {
    const lost = makeClient({ createNamespacedCustomObject: vi.fn().mockRejectedValue(new Error("socket closed")) });
    await expect(lost.client.createSession()).rejects.toThrow("socket closed");
    expect(lost.deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(lost.deleteNamespacedCustomObject).toHaveBeenCalledTimes(2);
    const refused = makeClient({ createNamespacedCustomObject: vi.fn().mockRejectedValue(failure(403)) });
    const owned = ownedClaims.size;
    await expect(refused.client.createSession({ owner: "o" })).rejects.toThrow("no");
    expect(ownedClaims.size).toBe(owned);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(refused.deleteNamespacedCustomObject).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("a create the API never answers fails", async () => {
  vi.useFakeTimers();
  try {
    const { client } = makeClient({ createNamespacedCustomObject: () => new Promise(() => undefined) });
    const failed = expect(client.createSession()).rejects.toThrow(/Making SandboxClaim .* took too long/);
    await vi.advanceTimersByTimeAsync(31_000);
    await failed;
  } finally {
    vi.useRealTimers();
  }
});

it("keeps asking for a sandbox's state when one answer fails, and stops at a refusal", async () => {
  vi.useFakeTimers();
  try {
    const answers: (() => unknown)[] = [
      () => Promise.reject(failure(503)),
      () => Promise.reject(failure(429)),
      () => new Promise(() => undefined),
      () => ({ status: { sandbox: { name: "box" } } }),
      () => Promise.reject(new Error("socket hang up")),
      () => ({ status: { conditions: [{ type: "Ready", status: "True" }] } }),
    ];
    const { client } = makeClient({ getNamespacedCustomObject: async () => answers.shift()!() });
    const started = client.createSession();
    await vi.advanceTimersByTimeAsync(60_000);
    const session = await started;
    expect(session.id).toBe("box");
    await session.destroy();
    const refused = makeClient({ getNamespacedCustomObject: vi.fn().mockRejectedValue(failure(403)) });
    await expect(refused.client.createSession()).rejects.toThrow("no");
  } finally {
    vi.useRealTimers();
  }
});

it("ends a request to the API that takes too long", async () => {
  let arrived = () => {};
  let ended = () => {};
  const [request, end] = [new Promise<void>((r) => (arrived = r)), new Promise<void>((r) => (ended = r))];
  const silent = createServer((req) => {
    req.socket.once("close", () => ended());
    arrived();
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const kube = new KubeConfig();
  kube.loadFromClusterAndUser({ name: "c", server: `http://127.0.0.1:${(silent.address() as AddressInfo).port}`, skipTLSVerify: true }, { name: "u" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const failed = expect(deleteClaim({ k8sClient: kube.makeApiClient(CustomObjectsApi), namespace: "ns", name: "c" })).rejects.toThrow("took too long");
    await request;
    vi.advanceTimersByTime(31_000);
    await failed;
    await end;
  } finally {
    vi.useRealTimers();
    silent.close();
  }
});

it("deletes the claim of a sandbox that didn't start again when that fails", async () => {
  vi.useFakeTimers();
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const deleteNamespacedCustomObject = vi.fn().mockRejectedValueOnce(failure(500)).mockResolvedValue({});
    const { client } = makeClient({ deleteNamespacedCustomObject });
    await expect(client.createSession({ readyTimeoutMs: 0 })).rejects.toThrow("Timed out waiting for SandboxClaim");
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(2);
    // one with an owner may be taken up: that is left to removeIdleSessions
    const kept = makeClient({ deleteNamespacedCustomObject: vi.fn().mockRejectedValue(failure(500)) });
    const owned = ownedClaims.size;
    await expect(kept.client.createSession({ readyTimeoutMs: 0, owner: "o" })).rejects.toThrow("Timed out");
    expect(ownedClaims.size).toBe(owned);
  } finally {
    logged.mockRestore();
    vi.useRealTimers();
  }
});

it("a one-shot's result isn't lost when its sandbox can't be deleted at once", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async () => Response.json({}));
  try {
    const { client } = makeClient({ ...readySandbox, deleteNamespacedCustomObject: vi.fn().mockRejectedValueOnce(failure(500)).mockResolvedValue({}) });
    expect(await client.withSession({}, async () => "done")).toBe("done");
  } finally {
    logged.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("goes on with the other unused sandboxes when one can't be deleted, and takes that one the next time", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const items = ["stuck", "other"].map((name) => ({
    metadata: { name, creationTimestamp: hourAgo, labels: { "xyne.ai/sandbox-owner": "o", "xyne.ai/sandbox-idle-ms": "600000" } },
    spec: { lifecycle: { shutdownTime: new Date(Date.now() + 3_600_000).toISOString() } },
    status: { sandbox: { name } },
  }));
  const { client } = makeClient({
    listNamespacedCustomObject: async () => ({ items }),
    deleteNamespacedCustomObject: vi.fn().mockRejectedValueOnce(failure(500)).mockResolvedValue({}),
  });
  vi.stubGlobal("fetch", async () => Response.json({ stdout: "3600\n" }));
  try {
    expect(await client.removeIdleSessions()).toEqual(["other"]);
    expect(await client.removeIdleSessions()).toContain("stuck");
  } finally {
    logged.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("forgets a claim a while after it was deleted", async () => {
  vi.useFakeTimers();
  try {
    const { client } = makeClient(readySandbox);
    const session = await client.createSession({ owner: "o" });
    expect(ownedClaims.has(session.claimName)).toBe(true);
    await session.destroy();
    expect(ownedClaims.has(session.claimName)).toBe(true);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ownedClaims.has(session.claimName)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("a sandbox made with a longer idle timeout keeps it", async () => {
  const hours = 3_600_000;
  const items = [{
    metadata: { name: "older", creationTimestamp: new Date(Date.now() - 30 * hours).toISOString(), labels: { "xyne.ai/sandbox-owner": "o", "xyne.ai/sandbox-idle-ms": String(48 * hours) } },
    spec: { lifecycle: { shutdownTime: new Date(Date.now() + 40 * hours).toISOString() } },
    status: { sandbox: { name: "older" } },
  }];
  const { client } = makeClient({ listNamespacedCustomObject: async () => ({ items }) });
  vi.stubGlobal("fetch", async () => Response.json({ stdout: String(25 * 3600) }));
  try {
    expect(await client.removeIdleSessions()).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});
