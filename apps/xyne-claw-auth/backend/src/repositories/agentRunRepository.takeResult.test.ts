import { beforeEach, describe, expect, it, vi } from "vitest";

/** One run row, and a database that applies the condition of an update to it. */
type Row = { sessionId: string; status: string; resultStatus: string | null; resultTakenAt: Date | null };
const db = vi.hoisted(() => ({ row: undefined as Record<string, unknown> | undefined }));

function matches(row: Record<string, any>, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (key === "OR") return (want as Array<Record<string, any>>).some((w) => matches(row, w));
    if (want && typeof want === "object" && "not" in want) return row[key] !== want.not;
    if (want && typeof want === "object" && "lt" in want) return row[key] !== null && row[key] < want.lt;
    return row[key] === want;
  });
}

vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        if (!db.row || !matches(db.row, where)) return { count: 0 };
        Object.assign(db.row, data);
        return { count: 1 };
      },
      findUnique: async () => db.row ?? null,
    },
  },
}));
vi.mock("@prisma/client", () => ({
  Prisma: { sql: () => ({}), empty: {}, defineExtension: (e: unknown) => e, PrismaClientKnownRequestError: class extends Error {} },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { agentRunRepository } = await import("./agentRunRepository.js");
const row = (over: Partial<Row> = {}) => (db.row = { sessionId: "s1", status: "running", resultStatus: null, resultTakenAt: null, ...over });
const take = (status: "completed" | "failed" | "cancelled") => agentRunRepository.takeResult("s1", status);

describe("agentRunRepository.takeResult", () => {
  beforeEach(() => void row());

  it("takes one of two copies", async () => {
    expect((await Promise.all([take("completed"), take("completed")])).sort()).toEqual([false, true]);
  });

  it("takes a completed result after a failed one, and nothing after a completed or cancelled one", async () => {
    expect([await take("failed"), await take("failed"), await take("completed"), await take("failed")]).toEqual([true, false, true, false]);
    row({ status: "cancelled", resultStatus: "cancelled", resultTakenAt: new Date() });
    expect(await take("completed")).toBe(false);
  });

  it("takes it again only when the run was left running", async () => {
    const old = new Date(Date.now() - 11 * 60_000);
    row({ resultStatus: "completed", resultTakenAt: old });
    expect(await take("completed")).toBe(true);
    row({ resultStatus: "completed", resultTakenAt: new Date() });
    expect(await take("completed")).toBe(false);
    row({ status: "completed", resultStatus: "completed", resultTakenAt: old });
    expect(await take("completed")).toBe(false);
  });

  it("does not take a copy of what a pod of the previous version completed", async () => {
    row({ status: "completed" });
    expect([await take("completed"), await take("failed")]).toEqual([false, false]);
  });

  it("takes the result of a run that was started again under its session", async () => {
    row({ status: "failed", resultStatus: "failed", resultTakenAt: new Date() });
    expect(await take("failed")).toBe(false);
    expect(await agentRunRepository.reopen("s1")).toBe(true);
    expect(await agentRunRepository.reopen("s1")).toBe(false);
    expect([await take("failed"), await take("failed")]).toEqual([true, false]);
  });

  it("ends only a run that is still running", async () => {
    await agentRunRepository.endIfRunning("s1", "completed", "hi");
    await agentRunRepository.endIfRunning("s1", "cancelled");
    expect(db.row).toMatchObject({ status: "completed", result: "hi" });
  });

  it("takes the result of a run without a row", async () => {
    db.row = undefined;
    expect(await take("completed")).toBe(true);
  });
});
