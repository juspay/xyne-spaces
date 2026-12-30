/** An answer in an agent's output format: stored by the real repositories behind the column rule, read back, opened. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fillRefMarkers } from "xyne-claw-shared/text-refs";

const rows = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock("../db.js", async (original) => {
  const { guardSealedColumns } = await original<typeof import("../db.js")>();
  const table = (model: string) => ({
    create: async (args: { data: Record<string, unknown> }) => {
      guardSealedColumns(model, "create", args);
      const row = { id: `m${rows.list.length}`, createdAt: new Date(), ...args.data };
      rows.list.push(row);
      return row;
    },
    findMany: async () => rows.list,
  });
  return { ...(await original<object>()), guardSealedColumns, prisma: { chatMessage: table("ChatMessage"), scheduledJobRun: table("ScheduledJobRun"), agentRun: table("AgentRun") } };
});

const { storedValueOk, guardSealedColumns } = await import("../db.js");
const { chatMessageRepository } = await import("./chatMessageRepository.js");

const id = (n: number) => `r_${String(n).padStart(24, "0")}`;
const ref = (n: number) => `⟦ref:${id(n)}⟧`;
const ANSWER = JSON.stringify({ title: ref(1), points: 3, done: false, none: null, note: "", steps: [{ note: ref(2) }], tags: [`${ref(1)} ${ref(2)}`] }, null, 2);
const columns = [["AgentRun", "result"], ["ChatMessage", "content"], ["ScheduledJobRun", "result"]] as const;

beforeEach(() => void (rows.list = []));

describe("a stored answer in JSON", () => {
  it("is stored with its message, read back and opened to the same JSON", async () => {
    await chatMessageRepository.create({ conversationId: "c", agentSlug: "a", userId: "u", orgId: "o", role: "assistant", content: ANSWER, status: "completed" });
    const { content } = JSON.parse(JSON.stringify(rows.list[0])) as { content: string };
    const texts = new Map([[id(1), 'The "blue" one\nswims'], [id(2), "Feed it"]]);
    expect(JSON.parse(fillRefMarkers(content, texts))).toEqual({
      title: 'The "blue" one\nswims', points: 3, done: false, none: null, note: "", steps: [{ note: "Feed it" }], tags: ['The "blue" one\nswims Feed it'],
    });
  });

  it.each(columns)("is taken by %s.%s", (model, field) => {
    for (const value of [ANSWER, `[${JSON.stringify(ref(1))}, 2]`, '{"points":3}', ref(1), "", null]) expect(storedValueOk(model, field, value)).toBe(true);
    expect(() => guardSealedColumns(model, "updateMany", { data: { [field]: ANSWER } })).not.toThrow();
  });

  it.each(columns)("with a readable text is refused by %s.%s", (model, field) => {
    for (const value of [`{"title":"Otters","note":"${ref(1)}"}`, `{"a":{"b":["${ref(1)}","see ${ref(1)}"]}}`, `"Otters"`, `{"title":"${ref(1)}"`, `Otters ${ref(1)}`, "3"]) expect(storedValueOk(model, field, value)).toBe(false);
  });

  it("is refused by the columns that hold no answer", () => {
    expect(storedValueOk("AgentRun", "task", ANSWER)).toBe(false);
    expect(storedValueOk("ChatMessage", "reasoning", ANSWER)).toBe(false);
  });
});
