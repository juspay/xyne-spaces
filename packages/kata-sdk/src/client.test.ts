import { describe, it, expect, vi } from "vitest";
import type { CustomObjectsApi } from "@kubernetes/client-node";
import { ownedClaims } from "./claims.js";
import { KataClient } from "./client.js";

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

/** What a claim whose sandbox is ready at once needs of the Kubernetes API. */
const ready = {
  getNamespacedCustomObject: async ({ plural }: { plural: string }) =>
    plural === "sandboxclaims" ? { status: { sandbox: { name: "box" } } } : { status: { conditions: [{ type: "Ready", status: "True" }] } },
};
const failure = (code: number) => Object.assign(new Error("no"), { code });

it("spaces the claims of one template over all clients of the process, and waits two minutes at most", async () => {
  vi.useFakeTimers();
  try {
    const madeAt: number[] = [];
    const start = Date.now();
    const create = (template: string) => {
      const k8sClient = {
        ...ready,
        createNamespacedCustomObject: async () => void madeAt.push(Date.now() - start),
        deleteNamespacedCustomObject: async () => ({}),
      } as unknown as CustomObjectsApi;
      return new KataClient({ routerUrl: "http://router.test", namespace: "spaced", template, k8sClient }).createSession();
    };
    const sessions = [...Array.from({ length: 15 }, () => create("a")), create("b")];
    await vi.advanceTimersByTimeAsync(300_000);
    const s = (n: number) => n * 1000;
    expect(madeAt.sort((a, b) => a - b)).toEqual([0, 0, s(10), s(20), s(30), s(40), s(50), s(60), s(70), s(80), s(90), s(100), s(110), s(120), s(120), s(120)]);
    await Promise.all(sessions.map(async (session) => (await session).destroy()));
  } finally {
    vi.useRealTimers();
  }
});

it("a sandbox lives a day at most, and its idle timeout is no longer", async () => {
  const { client, createNamespacedCustomObject } = makeClient(ready);
  const days = 24 * 60 * 60_000;
  const session = await client.createSession({ timeoutMs: 30 * days, idleTimeoutMs: 30 * days, owner: "o" });
  const [{ body }] = createNamespacedCustomObject.mock.calls[0] as [{ body: { metadata: { labels: Record<string, string> }; spec: { lifecycle: { shutdownTime: string } } } }];
  expect(Date.parse(body.spec.lifecycle.shutdownTime)).toBeLessThanOrEqual(Date.now() + days);
  expect(body.metadata.labels["xyne.ai/sandbox-idle-ms"]).toBe(String(days));
  await session.destroy();
});

it("makes no sandbox for a time that isn't one", async () => {
  const { client, createNamespacedCustomObject } = makeClient(ready);
  for (const ms of [NaN, 0, -1]) {
    await expect(client.createSession({ timeoutMs: ms })).rejects.toThrow("timeoutMs must be a positive number");
    await expect(client.createSession({ idleTimeoutMs: ms })).rejects.toThrow("idleTimeoutMs must be a positive number");
  }
  expect(createNamespacedCustomObject).not.toHaveBeenCalled();
});

it("deletes a claim whose create got no answer, and none that was refused", async () => {
  const lost = makeClient({ createNamespacedCustomObject: vi.fn().mockRejectedValue(new Error("socket closed")) });
  await expect(lost.client.createSession()).rejects.toThrow("socket closed");
  expect(lost.deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
  const refused = makeClient({ createNamespacedCustomObject: vi.fn().mockRejectedValue(failure(403)) });
  await expect(refused.client.createSession()).rejects.toThrow("no");
  expect(refused.deleteNamespacedCustomObject).not.toHaveBeenCalled();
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
  } finally {
    logged.mockRestore();
    vi.useRealTimers();
  }
});

it("a one-shot's result isn't lost when its sandbox can't be deleted at once", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async () => Response.json({}));
  try {
    const { client } = makeClient({ ...ready, deleteNamespacedCustomObject: vi.fn().mockRejectedValueOnce(failure(500)).mockResolvedValue({}) });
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
    const { client } = makeClient(ready);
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
