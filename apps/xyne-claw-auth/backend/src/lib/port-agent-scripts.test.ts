/** The scripts that carry an agent to another org or environment stop at one that holds stored texts. */
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const MARKER = "⟦text:t_aaaaaaaaaaaaaaaaaaaaaaaa⟧";
const db = vi.hoisted(() => ({ write: vi.fn(), agent: {} as Record<string, unknown> }));
vi.mock("@prisma/client", async (original) => ({
  ...(await original<object>()),
  PrismaClient: class {
    $disconnect = async () => undefined;
    $transaction = db.write;
    organization = { findUnique: async ({ where }: { where: { name: string } }) => ({ id: where.name, name: where.name }) };
    agent = { findUnique: async () => db.agent, create: db.write, update: db.write, upsert: db.write };
    skill = { findMany: async () => [] };
    subagentDefinition = { findMany: async () => [] };
  },
}));

const argv = process.argv;
const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
beforeEach(() => {
  vi.resetModules();
  db.agent = { id: "agent-1", slug: "helper", systemPrompt: "", config: { planModePrompt: MARKER }, tools: [], skills: [] };
});
afterEach(() => {
  process.argv = argv;
  Object.defineProperty(process, "stdin", stdin);
  vi.restoreAllMocks();
});

it.each([
  ["port-agent-across-envs", ["export", "--slug", "helper", "--from-org", "one"]],
  ["port-agent-across-envs", ["import", "--to-org", "two"]],
  ["port-agent-to-org", ["--slug", "helper", "--from-org", "one", "--to-org", "two"]],
])("%s %j", async (script, args) => {
  const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const out = vi.spyOn(process.stdout, "write");
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  process.argv = ["node", script, ...args];
  Object.defineProperty(process, "stdin", { configurable: true, value: Readable.from([Buffer.from(JSON.stringify({ agent: db.agent, skills: [], subagents: [] }))]) });
  const path = `../../scripts/${script}.ts`;
  await import(path);
  await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  expect(error).toHaveBeenCalledWith(expect.stringContaining("porting them is not supported"));
  expect(db.write).not.toHaveBeenCalled();
  expect(out.mock.calls.flat().join("")).not.toContain(MARKER);
});
