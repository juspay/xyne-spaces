/** Writing one agent's config: on the state it was read at, again when that changed. */
import { isDeepStrictEqual } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Json = Record<string, unknown>;
const m = vi.hoisted(() => ({ row: null as null | { config: Record<string, unknown>; updatedAt: Date }, clashes: 0, sameTime: false, writes: [] as Array<Record<string, unknown>> }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: async () => m.row,
      updateMany: async ({ where, data }: { where: { updatedAt: Date; config?: { equals: unknown } }; data: Json }) => {
        if (m.clashes > 0) {
          m.clashes -= 1;
          m.row = { config: { ...m.row!.config, [`other${m.clashes}`]: true }, updatedAt: m.sameTime ? m.row!.updatedAt : new Date() };
        }
        if (where.updatedAt !== m.row!.updatedAt || (where.config && !isDeepStrictEqual(where.config.equals, m.row!.config))) return { count: 0 };
        m.writes.push(data);
        return { count: 1 };
      },
    },
  },
}));

const { assertRevision, editAgentConfig, sameSettings } = await import("./agent-config.js");
const edit = (stored: Json) => ({ ...stored, planMode: true });

beforeEach(() => Object.assign(m, { row: { config: { revision: "r1", provider: "claude" }, updatedAt: new Date(0) }, clashes: 0, sameTime: false, writes: [] }));

describe("editAgentConfig", () => {
  it("reads again when the row changed before its write, and keeps that change", async () => {
    m.clashes = 2;
    const saved = await editAgentConfig("agent-1", edit, { modelId: "m" });
    expect(saved).toEqual({ provider: "claude", other0: true, other1: true, planMode: true, revision: expect.any(String) });
    expect(saved!["revision"]).not.toBe("r1");
    expect(m.writes).toEqual([{ modelId: "m", config: saved }]);
  });

  it.each([{ revision: "r1" }, {}])("sees a change made within the same millisecond, on %j", async (config) => {
    Object.assign(m, { row: { config, updatedAt: new Date(0) }, clashes: 1, sameTime: true });
    expect(await editAgentConfig("agent-1", edit)).toEqual({ other0: true, planMode: true, revision: expect.any(String) });
  });

  it("gives up with a conflict, and finds no agent that isn't there", async () => {
    m.clashes = 100;
    await expect(editAgentConfig("agent-1", edit)).rejects.toMatchObject({ status: 409, code: "text-changed" });
    m.row = null;
    expect(await editAgentConfig("agent-1", edit)).toBeNull();
  });
});

it("tells the settings of two configs apart, and their revisions", () => {
  expect(sameSettings({ a: 1, b: 2, revision: "r1" }, { b: 2, a: 1 })).toBe(true);
  expect(sameSettings({ a: 1 }, { a: 2 })).toBe(false);
  expect(() => assertRevision({ revision: "r1" }, { revision: "r1" })).not.toThrow();
  for (const [sent, stored] of [[{}, { revision: "r1" }], [{ revision: "r1" }, { revision: "r2" }]]) expect(() => assertRevision(sent, stored)).toThrow(/Reload the page/);
});
