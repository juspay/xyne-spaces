import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn(), seal: vi.fn(), waits: [] as number[] }));

vi.mock("node:timers/promises", () => ({ setTimeout: async (ms: number) => void mocks.waits.push(ms) }));
vi.mock("../config.js", () => ({ CONFIG: { spacesTransitLane: "lane" } }));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: { findUnique: async () => ({ agentSlug: "helper", orgId: "org-1" }) },
    agent: { findFirst: async () => ({ id: "agent-1", orgId: "org-1" }) },
  },
}));
vi.mock("../surfaces/spaces/client.js", () => ({ withClawManifest: (send: (manifest: string) => unknown) => send("manifest") }));
vi.mock("../surfaces/external-api/delivery.js", () => ({ isInternalCallbackOrigin: (url: string) => url.startsWith("https://spaces.test/") }));
vi.mock("./safe-fetch.js", () => ({ callbackFetch: mocks.post }));
vi.mock("./internal-service-auth.js", () => ({ internalServiceHeaders: () => ({}) }));
vi.mock("./data-plane.js", async () => {
  class DataPlaneError extends Error {
    constructor(readonly status: number, message: string, readonly reason?: string) {
      super(message);
    }
  }
  return { DataPlaneError, sealSpacesResult: mocks.seal, dataPlaneRunFor: async () => "run-1" };
});

import { DataPlaneError } from "./data-plane.js";
import { deliverSpacesResult, spacesResultRoute } from "./spaces-result.js";

const target = spacesResultRoute("https://spaces.test/api/internal/automations/claw-callback/exec-1/step_0?runId=r-1&workspaceId=ws-1")!;
const answer = { sessionId: "s-1", status: "completed", result: "an answer", files: 0 };
const deliver = () => deliverSpacesResult(target, answer);
const said = (status: number) => new Response(null, { status });
/** What the data plane was given to encrypt, in order. */
const sent = () => mocks.seal.mock.calls.map(([call]) => (call as { body: Record<string, unknown> }).body);

beforeEach(() => {
  mocks.waits.length = 0;
  mocks.post.mockReset();
  mocks.seal.mockReset().mockResolvedValue({ body: "{}", ticket: "ticket" });
});

describe("deliverSpacesResult", () => {
  it("delivers once when Spaces takes the result", async () => {
    mocks.post.mockResolvedValue(said(200));
    expect(await deliver()).toBeUndefined();
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("tries again after an error that may pass", async () => {
    mocks.seal.mockRejectedValueOnce(new DataPlaneError(503, "down"));
    mocks.post.mockRejectedValueOnce(new Error("no connection")).mockResolvedValueOnce(said(502)).mockResolvedValueOnce(said(200));
    expect(await deliver()).toBeUndefined();
    expect(mocks.waits).toEqual([2_000, 10_000, 30_000]);
  });

  it("reads 410 after a try without an answer as taken", async () => {
    mocks.post.mockRejectedValueOnce(new Error("timed out")).mockResolvedValueOnce(said(410));
    expect(await deliver()).toBeUndefined();
  });

  it("stops at once when nothing waits for the result", async () => {
    mocks.post.mockResolvedValue(said(410));
    expect(await deliver()).toBe("http_410");
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });

  it("tells the step that the run failed when the result can't be delivered", async () => {
    mocks.post.mockResolvedValueOnce(said(400)).mockResolvedValueOnce(said(200));
    expect(await deliver()).toContain("the step was told");
    expect(sent()).toEqual([
      { sessionId: "s-1", status: "completed", result: "an answer" },
      { sessionId: "s-1", status: "failed", result: "", error: "The agent's answer could not be delivered." },
    ]);
  });

  it("says so when the step couldn't be told either", async () => {
    mocks.post.mockImplementation(async () => said(500));
    expect(await deliver()).toContain("its failure wasn't either");
    expect(mocks.post).toHaveBeenCalledTimes(8);
  });
});
