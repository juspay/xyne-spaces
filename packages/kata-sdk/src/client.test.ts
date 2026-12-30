import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { CustomObjectsApi, KubeConfig } from "@kubernetes/client-node";
import { readySandbox } from "./__tests__/ready-sandbox.js";
import { deleteClaim, ownedClaims } from "./claims.js";
import { KataClient, TooManySandboxesError } from "./client.js";
import { runOnce } from "./run-once.js";
import type { LastUse } from "./types.js";

type CreateArgs = [{ body: { metadata: { name: string } } }];

function makeClient(overrides: Partial<Record<keyof CustomObjectsApi, unknown>> = {}, lastUse?: LastUse) {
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
    signCall: () => ({}),
    ...(lastUse && { lastUse }),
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
  expect(session.sandboxHeaders("GET", "http://router.test/", undefined)["X-Sandbox-Token"]).toBe("t");
  expect(signCall).toHaveBeenCalledWith({ sandboxId: "box-1", namespace: "ns-1", port: 8888, method: "GET", path: "/", query: "", body: "" }, 60);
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
  // how many seconds ago each was last used, as noted (null: never); the idle timeout is 10 minutes
  const boxes: Record<string, number | null | undefined> = { idle: 601, used: 590, unreadable: undefined, "never-noted": null, starting: null };
  const items = Object.keys(boxes).map((name) => ({
    metadata: { name, creationTimestamp: minutesAgo(name === "starting" ? 5 : 60), labels: { "xyne.ai/sandbox-owner": "o", "xyne.ai/sandbox-idle-ms": "600000" } },
    spec: { sandboxTemplateRef: { name: "t" }, lifecycle: { shutdownTime: minutesAgo(-60) } },
    status: { sandbox: { name } },
  }));
  const note = vi.fn(async () => undefined);
  const read = async (name: string) => {
    const secondsAgo = boxes[name];
    if (secondsAgo === undefined) throw new Error("no Redis");
    return secondsAgo === null ? null : Date.now() - secondsAgo * 1000;
  };
  const fetched = vi.fn();
  vi.stubGlobal("fetch", fetched);
  const { client, deleteNamespacedCustomObject } = makeClient({ listNamespacedCustomObject: async () => ({ items }) }, { note, read });
  try {
    expect(await client.removeIdleSessions()).toEqual(["idle"]);
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
    // the idle time of one never noted counts from now, or from after its start
    const notes = Object.fromEntries(note.mock.calls as unknown as [string, number][]);
    expect(Object.keys(notes).sort()).toEqual(["never-noted", "starting"]);
    expect((notes["never-noted"]! - Date.now()) / 60_000).toBeCloseTo(0, 1);
    expect((notes["starting"]! - Date.now()) / 60_000).toBeCloseTo(15, 1);
    // no sandbox is asked when it was used
    expect(fetched).not.toHaveBeenCalled();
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
      return new KataClient({ routerUrl: "http://router.test", namespace: "spaced", template, k8sClient, signCall: () => ({}) }).createSession();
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

describe("claims of one template with a list to sign", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  /** Claims in a namespace of their own, each named by its list, and when they were sent, in s. */
  function starts(namespace: string, answerMs = 0) {
    const start = Date.now();
    const sent: [string, number][] = [];
    const k8sClient = {
      ...readySandbox,
      createNamespacedCustomObject: async ({ body }: { body: { metadata: { annotations: Record<string, string> } } }) => {
        sent.push([Object.values(body.metadata.annotations)[0]!, (Date.now() - start) / 1000]);
        if (answerMs) await new Promise((resolve) => setTimeout(resolve, answerMs));
      },
      deleteNamespacedCustomObject: async () => ({}),
    } as unknown as CustomObjectsApi;
    const create = (name: string, sign: () => Promise<string>) =>
      new KataClient({ routerUrl: "http://router.test", namespace, template: "t", k8sClient, signCall: () => ({}) }).createSession({ gitScope: sign })
        .then((session) => session.destroy(), (err: Error) => `${name}: ${err.message.replace(/kata-claim-\w+/, "x")}`);
    const signed = (name: string, ms: number) => create(name, () => new Promise((resolve) => (ms ? setTimeout(() => resolve(name), ms) : resolve(name))));
    return { sent, create, signed };
  }

  it("are sent in order and spaced, however long each list takes", async () => {
    const { sent, signed } = starts("signed", 2_000);
    const all = [signed("a", 12_000), signed("b", 1_000), signed("c", 0)];
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all(all);
    // each 10 s after the answer to the one before
    expect(sent).toEqual([["a", 12], ["b", 25], ["c", 37]]);
  });

  it("go on without one that has no list", async () => {
    const { sent, create, signed } = starts("unsigned");
    const all = [create("a", async () => { throw new Error("no list"); }), create("b", () => new Promise(() => undefined)), signed("c", 0)];
    await vi.advanceTimersByTimeAsync(70_000);
    expect(await Promise.all(all)).toEqual(["a: no list", "b: Signing the list of SandboxClaim x took too long.", undefined]);
    // no place was used up
    expect(sent).toEqual([["c", 60]]);
  });

  // with the 10 s between two, a turn comes every 50 or 55 s
  it.each([[40_000, 13], [45_000, 11]])("wait ten minutes at most, though each list takes %i ms", async (ms, made) => {
    const { sent, signed } = starts(`slow-${ms}`);
    const refused: unknown[] = [];
    const all = Array.from({ length: 20 }, (_, n) => signed(String(n), ms).then((said) => { if (said) refused.push(said); }));
    await vi.advanceTimersByTimeAsync(600_000);
    // those without a turn by now are told now
    expect(refused).toHaveLength(20 - made);
    expect(String(refused[0])).toContain("Too many sandboxes are starting");
    await vi.advanceTimersByTimeAsync(100_000);
    await Promise.all(all);
    expect(sent.map(([, at]) => at)).toEqual(Array.from({ length: made }, (_, n) => (ms + n * (ms + 10_000)) / 1000));
  });
});

it("says in one line why the API refused a claim", async () => {
  const body = JSON.stringify({ message: `sandboxclaims is forbidden: exceeded quota: "q"`, details: "long" });
  const refuse = (err: unknown) => makeClient({ createNamespacedCustomObject: vi.fn().mockRejectedValue(err) }).client.createSession({ owner: "o" }).catch((e: Error) => e.message.replace(/kata-claim-\w+/, "x"));
  const answer = Object.assign(new Error(`HTTP-Code: 403\nBody: ${body}\nHeaders: {"audit-id":"1"}`), { code: 403, body });
  expect(await refuse(answer)).toBe("Making SandboxClaim x failed: 403 Forbidden (sandboxclaims is forbidden: exceeded quota: …)");
  expect(await refuse(Object.assign(new Error("n"), { code: 404, body: { message: "gone" } }))).toBe("Making SandboxClaim x failed: 404 Not Found (gone)");
  expect(await refuse(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }))).toBe("Making SandboxClaim x failed: ECONNREFUSED");
  expect(await refuse(new Error("request to https://10.0.0.1/apis failed, reason: socket hang up"))).toBe("Making SandboxClaim x failed: socket hang up");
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
    await expect(refused.client.createSession({ owner: "o" })).rejects.toThrow("403 Forbidden");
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
    await expect(refused.client.createSession()).rejects.toThrow("403 Forbidden");
  } finally {
    vi.useRealTimers();
  }
});

it.each<[string, string, (k8sClient: CustomObjectsApi) => Promise<unknown>]>([
  ["delete", "DELETE", (k8sClient) => deleteClaim({ k8sClient, namespace: "ns", name: "c" })],
  ["create", "POST", (k8sClient) => new KataClient({ routerUrl: "http://r", signCall: () => ({}), k8sClient, minCreateSpacingMs: 0 }).createSession({ owner: "o" })],
  ["list", "GET", (k8sClient) => new KataClient({ routerUrl: "http://r", signCall: () => ({}), k8sClient }).findSessions("o")],
  ["read", "GET", (k8sClient) => new KataClient({ routerUrl: "http://r", signCall: () => ({}), k8sClient, minCreateSpacingMs: 0 }).createSession({ readyTimeoutMs: 10_000 })],
])("ends a request to the API that takes too long (%s)", async (what, method, call) => {
  let arrived = () => {};
  let ended = () => {};
  const [request, end] = [new Promise<void>((r) => (arrived = r)), new Promise<void>((r) => (ended = r))];
  const silent = createServer((req, res) => {
    if (req.method !== method) return void res.writeHead(200, { "content-type": "application/json" }).end("{}");
    res.once("close", () => ended());
    arrived();
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const kube = new KubeConfig();
  kube.loadFromClusterAndUser({ name: "c", server: `http://127.0.0.1:${(silent.address() as AddressInfo).port}`, skipTLSVerify: true }, { name: "u" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  try {
    const failed = expect(call(kube.makeApiClient(CustomObjectsApi))).rejects.toThrow(what === "read" ? "Timed out waiting" : "took too long");
    await request;
    vi.advanceTimersByTime(31_000);
    await end;
    // a read is asked again after a second, until the deadline
    await vi.advanceTimersByTimeAsync(2_000);
    await failed;
  } finally {
    vi.useRealTimers();
    silent.closeAllConnections();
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
  }, { note: async () => undefined, read: async () => Date.now() - 3_600_000 });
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
  const { client } = makeClient({ listNamespacedCustomObject: async () => ({ items }) }, { note: async () => undefined, read: async () => Date.now() - 25 * hours });
  try {
    expect(await client.removeIdleSessions()).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("a group's limit", () => {
  type Made = [{ body: { metadata: { name: string; labels: Record<string, string> } } }];
  const open = (name: string, more: object = {}, end = 60_000) => ({
    metadata: { name, ...more }, spec: { lifecycle: { shutdownTime: new Date(Date.now() + end).toISOString() } },
  });
  const group = { id: "org", max: 2 };

  it("counts the open sandboxes of the group, not those that ended", async () => {
    let items: unknown[] = [open("a"), open("over", {}, -1), open("going", { deletionTimestamp: new Date().toISOString() })];
    const listNamespacedCustomObject = vi.fn(async () => ({ items }));
    const { client, createNamespacedCustomObject } = makeClient({ ...readySandbox, listNamespacedCustomObject });
    await client.createSession({ group });
    expect(listNamespacedCustomObject).toHaveBeenCalledWith(expect.objectContaining({ labelSelector: "xyne.ai/sandbox-group=org" }), expect.anything());
    expect((createNamespacedCustomObject.mock.calls[0] as Made)[0].body.metadata.labels).toEqual({ "xyne.ai/sandbox-group": "org" });
    items = [open("a"), open("b")];
    await expect(client.createSession({ group })).rejects.toThrow(TooManySandboxesError);
    expect(createNamespacedCustomObject).toHaveBeenCalledTimes(1);
  });

  it("holds for sandboxes asked for at the same moment", async () => {
    const { client, createNamespacedCustomObject } = makeClient({ ...readySandbox, listNamespacedCustomObject: async () => ({ items: [] }) });
    const all = await Promise.allSettled(Array.from({ length: 5 }, () => client.createSession({ group })));
    expect(all.filter((one) => one.status === "fulfilled")).toHaveLength(2);
    expect(createNamespacedCustomObject).toHaveBeenCalledTimes(2);
  });

  it("makes none when they can't be counted, and gives a failed one's place back", async () => {
    const { client, createNamespacedCustomObject } = makeClient({ ...readySandbox, listNamespacedCustomObject: async () => ({}) });
    await expect(client.createSession({ group })).rejects.toThrow("couldn't be counted");
    expect(createNamespacedCustomObject).not.toHaveBeenCalled();
    const failing = makeClient({ ...readySandbox, listNamespacedCustomObject: async () => ({ items: [] }), createNamespacedCustomObject: vi.fn().mockRejectedValue(new Error("no")) });
    for (let i = 0; i < 4; i++) await expect(failing.client.createSession({ group })).rejects.not.toThrow(TooManySandboxesError);
  });
});
