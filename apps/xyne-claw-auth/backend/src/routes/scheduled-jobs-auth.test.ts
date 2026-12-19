import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request } from "express";

// Mock the ACL middleware so the auth decision can be tested in isolation
// without a database. getRequesterId reads the x-user-id header; isAgentAdmin
// treats a fixed set of ids as admins of org-1 only.
const ADMIN_IDS = new Set(["admin-1"]);
vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: (req: Request): string | undefined => {
    const v = (req.headers?.["x-user-id"] as string | undefined) ?? undefined;
    return v && v.length > 0 ? v : undefined;
  },
  isAgentAdmin: async (userId: string, orgId: string): Promise<boolean> =>
    ADMIN_IDS.has(userId) && orgId === "org-1",
}));

import { assertCanControlScheduledJob } from "./scheduled-jobs-auth.js";

type BodyShape = {
  userId?: string;
  agentSlug?: string;
  currentScheduledJobId?: string;
};

function makeReq(opts: {
  headers?: Record<string, string>;
  body?: BodyShape;
  /** A running agent's tool: what requireAgentRun sets from its run token. */
  run?: { userId: string; agentSlug?: string };
}): Request {
  return {
    headers: opts.run ? { "x-user-id": opts.run.userId } : opts.headers ?? {},
    body: opts.body ?? {},
    ...(opts.run ? { session: { sessionId: "sess-1", ...opts.run } } : {}),
  } as unknown as Request;
}

const ROW = { id: "job-1", userId: "user-1", agentSlug: "doctor-agent", orgId: "org-1" };

describe("assertCanControlScheduledJob", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("browser session", () => {
    it("allows the owner", async () => {
      const req = makeReq({ headers: { "x-user-id": "user-1" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: true, actorUserId: "user-1" });
    });

    it("blocks a non-owner, non-admin with 404 (no existence leak)", async () => {
      const req = makeReq({ headers: { "x-user-id": "user-2" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: false, status: 404, error: "Not found" });
    });

    it("allows an admin of the job's org even if not the owner", async () => {
      const req = makeReq({ headers: { "x-user-id": "admin-1" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: true, actorUserId: "admin-1" });
    });

    it("treats a job in another org as not found for an admin", async () => {
      const req = makeReq({ headers: { "x-user-id": "admin-1" } });
      const res = await assertCanControlScheduledJob(req, { ...ROW, orgId: "org-2" });
      expect(res).toEqual({ ok: false, status: 404, error: "Not found" });
    });

    it("ownerOnly: blocks an agent admin who is not the owner", async () => {
      const req = makeReq({ headers: { "x-user-id": "admin-1" } });
      const res = await assertCanControlScheduledJob(req, ROW, { ownerOnly: true });
      expect(res).toEqual({ ok: false, status: 404, error: "Not found" });
    });

    it("ownerOnly: still allows the owner", async () => {
      const req = makeReq({ headers: { "x-user-id": "user-1" } });
      const res = await assertCanControlScheduledJob(req, ROW, { ownerOnly: true });
      expect(res).toEqual({ ok: true, actorUserId: "user-1" });
    });
  });

  describe("a running agent's tool (run token)", () => {
    it("rejects with 401 when the call names a user only in its body", async () => {
      const req = makeReq({ body: { userId: "user-1", agentSlug: "doctor-agent" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: false, status: 401, error: "Authentication required" });
    });

    it("allows its own user's job of its own agent (no currentScheduledJobId)", async () => {
      const req = makeReq({ run: { userId: "user-1", agentSlug: "doctor-agent" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: true, actorUserId: "user-1" });
    });

    it("blocks another user's job with 404, even for a run of an agent admin", async () => {
      for (const userId of ["attacker", "admin-1"]) {
        const req = makeReq({ run: { userId, agentSlug: "doctor-agent" } });
        const res = await assertCanControlScheduledJob(req, ROW);
        expect(res).toEqual({ ok: false, status: 404, error: "Not found" });
      }
    });

    it("blocks a run whose token names no agent with 404", async () => {
      const req = makeReq({ run: { userId: "user-1" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: false, status: 404, error: "Not found" });
    });

    it("blocks control by a different agent with 404 (agent mismatch)", async () => {
      const req = makeReq({ run: { userId: "user-1", agentSlug: "other-agent" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: false, status: 404, error: "Not found" });
    });

    it("allows when currentScheduledJobId matches the controlled job (jobId='current')", async () => {
      const req = makeReq({ run: { userId: "user-1", agentSlug: "doctor-agent" }, body: { currentScheduledJobId: "job-1" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: true, actorUserId: "user-1" });
    });

    it("blocks a scheduled run from controlling a sibling job with 403", async () => {
      // Same owner+agent, but the run belongs to job-2 and is trying to act on
      // job-1 via an arbitrary :id — must be rejected.
      const req = makeReq({ run: { userId: "user-1", agentSlug: "doctor-agent" }, body: { currentScheduledJobId: "job-2" } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: false, status: 403, error: "A scheduled run may only control its own job" });
    });

    it("ignores an empty currentScheduledJobId string and falls back to owner+agent", async () => {
      const req = makeReq({ run: { userId: "user-1", agentSlug: "doctor-agent" }, body: { currentScheduledJobId: "   " } });
      const res = await assertCanControlScheduledJob(req, ROW);
      expect(res).toEqual({ ok: true, actorUserId: "user-1" });
    });
  });
});
