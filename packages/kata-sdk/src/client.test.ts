import { describe, it, expect, vi } from "vitest";
import type { CustomObjectsApi } from "@kubernetes/client-node";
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
