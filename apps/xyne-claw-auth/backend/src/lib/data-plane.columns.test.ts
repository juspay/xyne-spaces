/** Reading a text column names only fields its model has, checked against the Prisma schema. */
import { Prisma } from "@prisma/client";
import { beforeEach, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => [] as Array<{ model: string; where: object; select?: object; data?: object }>);
const VALUE = "Written before texts were stored.";
vi.mock("../db.js", async (original) => {
  const prisma = new Proxy({} as Record<string, unknown>, {
    get: (_t, model) =>
      typeof model !== "string" || model === "then" ? undefined
        : model === "$transaction" ? (run: (tx: unknown) => unknown) => run(prisma)
          : {
              findFirst: async (q: { where: object; select: object }) => (asked.push({ model, ...q }), Object.fromEntries(Object.keys(q.select).map((k) => [k, VALUE]))),
              updateMany: async (q: { where: object; data: object }) => (asked.push({ model, ...q }), { count: 1 }),
            },
  });
  return { ...(await original<object>()), prisma };
});

const { loadColumn, COLUMNS } = await import("./data-plane.js");
beforeEach(() => void (asked.length = 0));

const models = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name[0]!.toLowerCase() + model.name.slice(1), model]));
function check(modelName: string, named: object): void {
  const model = models.get(modelName);
  expect(model, modelName).toBeDefined();
  for (const [name, value] of Object.entries(named)) {
    const field = model!.fields.find((f) => f.name === name);
    expect(field, `${modelName}.${name}`).toBeDefined();
    if (field!.kind === "object") check(field!.type[0]!.toLowerCase() + field!.type.slice(1), value as object);
  }
}

const row = { orgId: "o", agentId: "a", subagentId: "s", skillId: "k", relativePath: "a.md", userId: "u", agentSlug: "helper", projectId: "p", ownerUserId: "u", name: "notes", requestId: "r", jobId: "j", runId: "n", designSystemId: "d", serverId: "m", callerAgentId: "a", calleeAgentId: "b" };

it.each(Object.keys(COLUMNS) as Array<keyof typeof COLUMNS>)("%s", async (kind) => {
  const theirs = kind === "delegation-reason" ? { orgId: "o", callerAgentId: "a", calleeAgentId: "b" } : row;
  const loaded = await loadColumn(kind, theirs as never);
  if ("store" in loaded) await loaded.store(await import("../db.js").then((d) => d.prisma as never), [`t_${"a".repeat(24)}`]);
  expect(asked).toHaveLength(2);
  for (const q of asked) for (const named of [q.where, q.select ?? {}, q.data ?? {}]) check(q.model, named);
});
