import { Prisma } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ existing: {} as Record<string, unknown>, update: vi.fn() }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: { findUnique: async () => null },
    agentRun: {
      create: async () => { throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "0" }); },
      findUnique: async () => m.existing,
      update: m.update,
    },
  },
}));
const { agentRunRepository } = await import("./agentRunRepository.js");

const start = (restart?: boolean) =>
  agentRunRepository.start({ sessionId: "wf-1", userId: "u1", agentSlug: "helper", orgId: "org-1", triggerSource: "automation", task: "t", ...(restart ? { restart } : {}) });
beforeEach(() => m.update.mockReset());

it("sets a failed row running again for a run that is about to be dispatched", async () => {
  m.existing = { sessionId: "wf-1", status: "failed" };
  await start(true);
  expect(m.update).toHaveBeenCalledExactlyOnceWith({ where: { sessionId: "wf-1" }, data: { status: "running", startedAt: expect.any(Date), completedAt: null, error: null, task: "t" } });
});

it("leaves a running or completed row, and a failed one of a run that isn't, as it is", async () => {
  for (const status of ["running", "completed"]) {
    m.existing = { sessionId: "wf-1", status };
    expect(await start(true)).toEqual({ ...m.existing, alreadyStarted: true });
  }
  m.existing = { sessionId: "wf-1", status: "failed" };
  expect(await start()).toEqual({ ...m.existing, alreadyStarted: true });
  expect(m.update).not.toHaveBeenCalled();
});
