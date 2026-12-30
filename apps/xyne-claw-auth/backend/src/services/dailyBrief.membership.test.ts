import { expect, it, vi } from "vitest";

/** The scheduled brief is written for people who are in their org. */
const m = vi.hoisted(() => ({ client: {} as object, run: vi.fn(async () => { throw new Error("run started"); }) }));
vi.mock("../db.js", () => ({ prisma: new Proxy({}, { get: (_t, key) => (m.client as Record<PropertyKey, unknown>)[key] }) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: async (id: string) => [id] }));
vi.mock("../repositories/index.js", () => ({ userAgentInstructionRepository: new Proxy({}, { get: () => m.run }) }));
vi.mock("../repositories/agentRunRepository.js", () => ({ clawMetricsFields: () => ({}) }));
vi.mock("../lib/run-control.js", () => ({ consumeRunStream: m.run }));
vi.mock("../lib/reveal-answer.js", () => ({ revealForDelivery: vi.fn() }));
vi.mock("../lib/data-plane.js", () => ({ heldOwnerOfRun: vi.fn(), sealHeld: vi.fn() }));

const { memoryDb } = await import("../acl/memory-db.testkit.js");
const { generateDailyBrief } = await import("./dailyBrief.js");

const inOrg = (leftAt: Date | null) => {
  m.client = memoryDb({
    Organization: [{ id: "org-1", status: "ACTIVE", dailyBriefAgentSlug: "ask-ai" }],
    User: [{ id: "u1", orgId: "org-1" }],
    OrgMember: [{ id: "m1", userId: "u1", orgId: "org-1", leftAt }],
  }).client;
};

it("starts for a member, and is skipped for a person who left", async () => {
  inOrg(null);
  await generateDailyBrief("u1").catch(() => undefined);
  expect(m.run).toHaveBeenCalled();
  m.run.mockClear();
  inOrg(new Date());
  expect(await generateDailyBrief("u1")).toBeNull();
  expect(m.run).not.toHaveBeenCalled();
});
