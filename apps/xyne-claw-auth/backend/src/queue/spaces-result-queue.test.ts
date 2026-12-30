import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn(), seal: vi.fn(), jobs: new Map<string, { sealed: string }>(), as: [] as unknown[] }));

vi.mock("bullmq", () => ({
  // Like BullMQ, one job per id.
  Queue: class {
    add = async (_name: string, data: { sealed: string }, { jobId }: { jobId: string }) => void (mocks.jobs.has(jobId) || mocks.jobs.set(jobId, data));
  },
  Worker: class {},
  UnrecoverableError: class extends Error {},
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../config.js", async () => ({ CONFIG: { spacesTransitLane: "lane", sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../acl/identity.js", () => ({ agentPrincipal: (orgId: string, agentSlug: string) => ({ kind: "run", orgId, agentSlug }) }));
vi.mock("../db.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  return {
    prisma: {
      agentRun: { findUnique: async () => ({ agentSlug: "helper", orgId: "org-1" }) },
      agent: { findFirst: async () => (mocks.as.push(currentPrincipal()), { id: "agent-1", orgId: "org-1" }) },
    },
  };
});
vi.mock("../surfaces/spaces/client.js", () => ({ withClawManifest: (send: (manifest: string) => unknown) => send("manifest") }));
vi.mock("../surfaces/external-api/delivery.js", () => ({ isInternalCallbackOrigin: (url: string) => url.startsWith("https://spaces.test/") }));
vi.mock("../lib/mention-lookups.js", () => ({ idsOfNames: async (names: Array<{ name: string }>) => names.filter((n) => n.name === "Asha Rao").map((n) => ({ ...n, id: "user-1234" })) }));
vi.mock("../lib/safe-fetch.js", () => ({ callbackFetch: mocks.post }));
vi.mock("../lib/internal-service-auth.js", () => ({ internalServiceHeaders: () => ({}) }));
vi.mock("../lib/data-plane.js", () => {
  class DataPlaneError extends Error {
    constructor(readonly status: number, message: string, readonly reason?: string) {
      super(message);
    }
  }
  return { DataPlaneError, sealSpacesResult: mocks.seal, dataPlaneRunFor: async () => "run-1" };
});

import { DataPlaneError } from "../lib/data-plane.js";
import { spacesResultRoute } from "../lib/spaces-result.js";
import { openJob } from "./sealed-job.js";
import { deliverSpacesResult, processDelivery } from "./spaces-result-queue.js";

const target = spacesResultRoute("https://spaces.test/api/internal/automations/claw-callback/exec-1/step_0?runId=r-1&workspaceId=ws-1")!;
const answer = { sessionId: "s-1", status: "completed", result: "an answer", files: 0 };
const said = (status: number) => new Response(null, { status });
type Delivery = Parameters<typeof processDelivery>[1];
const queued = (id: string) => openJob<Delivery>("spaces-results-sealed", { id, data: mocks.jobs.get(id)! });
/** One try of the job `id`, after `attemptsMade` others. */
const run = (id = "result-r-1", attemptsMade = 0) => processDelivery({ id, attemptsMade }, queued(id)!);

beforeEach(async () => {
  mocks.jobs.clear();
  mocks.as.length = 0;
  mocks.post.mockReset();
  mocks.seal.mockReset().mockResolvedValue({ body: "{}", ticket: "ticket", names: [] });
  await deliverSpacesResult(target, answer);
});

describe("a result for a waiting step", () => {
  it("is a stored job, one per run of Spaces, sent as the run's agent", async () => {
    await deliverSpacesResult(target, { ...answer, status: "failed", result: "" }, { slug: "other", orgId: "org-2" });
    expect([...mocks.jobs.keys()]).toEqual(["result-r-1"]);
    expect(mocks.jobs.get("result-r-1")!.sealed).not.toContain("an answer");
    mocks.post.mockResolvedValue(said(200));
    await run();
    expect(mocks.as).toEqual([{ kind: "run", orgId: "org-1", agentSlug: "helper" }]);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("gets a mention for each @name that is one person", async () => {
    mocks.post.mockResolvedValue(said(200));
    const names = [{ kind: "name", name: "Asha Rao" }, { kind: "name", name: "Nobody Here" }];
    mocks.seal.mockResolvedValueOnce({ body: "plain", ticket: "t", names }).mockResolvedValueOnce({ body: "mentions", ticket: "t", names });
    await run();
    expect(mocks.seal.mock.calls.map(([input]) => input.mentions)).toEqual([[], [{ kind: "name", name: "Asha Rao", id: "user-1234" }]]);
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ body: "mentions" }), expect.anything());
  });

  it("is tried again after an error that may pass", async () => {
    mocks.post.mockRejectedValueOnce(new Error("no connection")).mockResolvedValueOnce(said(502)).mockResolvedValueOnce(said(404));
    await expect(run()).rejects.toThrow("no connection");
    await expect(run()).rejects.toThrow("http_502");
    await expect(run()).rejects.toThrow("http_404");
    for (const err of [new DataPlaneError(503, "down"), new DataPlaneError(409, "old manifest", "stale-manifest"), new DataPlaneError(404, "no route", "not found")]) {
      mocks.seal.mockRejectedValueOnce(err);
      await expect(run()).rejects.toThrow(err.message);
    }
    expect([...mocks.jobs.keys()]).toEqual(["result-r-1"]);
  });

  it.each([[404, { error: "execution not found" }], [410, {}]])("is done when nothing waits for it (%i)", async (status, body) => {
    mocks.post.mockResolvedValue(new Response(JSON.stringify(body), { status }));
    await run();
    expect(mocks.jobs.size).toBe(1);
  });

  it.each([["refused", 400, 0], ["still not taken at the last try", 503, 8]])("tells the step that the run failed when it is %s", async (_name, status, tries) => {
    mocks.post.mockResolvedValue(said(status));
    await run("result-r-1", tries);
    expect(queued("result-r-1-failed")!.result).toEqual({ sessionId: "s-1", status: "failed", result: "", error: "The agent's answer could not be delivered.", files: 0 });
    // The notice itself isn't followed by another.
    await run("result-r-1-failed", tries);
    expect(mocks.jobs.size).toBe(2);
  });
});
