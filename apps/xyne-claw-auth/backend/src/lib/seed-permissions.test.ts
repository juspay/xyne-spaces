/** What the seed (prisma/seed.ts) writes over agents that already exist. Its database is a stand-in. */
import { expect, it, vi } from "vitest";
import { seededConfig, seededPermission } from "./seed-permissions.js";

type Row = Record<string, any>;
const db = vi.hoisted(() => ({ agents: [] as Row[], tools: [] as Row[], done: false }));

vi.mock("@prisma/client", async (original) => {
  const stored = { toolPermissions: { "xyne-spaces__spaces-create-ticket": "deny", "github__merge": "ask" } };
  const model = (name: string) =>
    new Proxy({}, {
      get: (_t, op: string) => async (args: Row) => {
        if (op === "upsert" && name === "agent") db.agents.push(args);
        if (op === "upsert" && name === "agentTool") db.tools.push(args);
        if (op === "findMany") return [];
        const slug = args["where"]?.slug ?? args["where"]?.orgId_slug?.slug ?? name;
        return { id: slug, slug, orgId: "org-1", config: stored };
      },
    });
  class PrismaClient {
    constructor() {
      return new Proxy(this, { get: (_t, name: string) => (name === "then" ? undefined : name === "$disconnect" ? async () => void (db.done = true) : model(name)) });
    }
  }
  return { ...(await original<object>()), PrismaClient };
});
vi.mock("./data-plane.js", () => ({ TEXT_AGENT: "agent", storeText: async () => ({ changed: false, marker: "m" }) }));
vi.mock("../repositories/index.js", () => ({ agentRepository: {} }));
vi.mock("./sdlc-agent-sync.js", () => ({
  sdlcAgentDesiredState: () => ({ name: "SDLC", description: "", systemPrompt: "", scope: "global", color: "", config: { tools: {}, toolPermissions: { a__read: "allow" } }, agentToolAllows: ["visualize"] }),
}));

it.each([
  ["allow", "allow", "allow"],
  ["allow", "ask", "ask"],
  ["allow", "deny", "deny"],
  ["ask", "allow", "ask"],
  ["ask", "ask", "ask"],
  ["ask", "deny", "deny"],
  ["deny", "allow", "deny"],
  ["deny", "ask", "deny"],
  ["deny", "deny", "deny"],
  ["ask", undefined, "ask"],
  ["allow", "other", "allow"],
])("code %s over stored %s gives %s", (code, stored, wins) => {
  expect(seededPermission(code, stored)).toBe(wins);
});

it("takes everything else from the code", () => {
  const stored = { tools: ["old"], toolPermissions: { a: "deny", b: "allow", c: "ask", d: "allow" } };
  expect(seededConfig({ tools: ["new"], toolPermissions: { a: "ask", b: "ask", e: "ask" } }, stored)).toEqual({
    tools: ["new"],
    toolPermissions: { a: "deny", b: "ask", c: "ask", e: "ask" },
  });
  expect(seededConfig({ tools: ["new"] }, null)).toEqual({ tools: ["new"] });
});

it("keeps the stricter permissions of every seeded agent and its tools", async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  await import(new URL("../../prisma/seed.ts", import.meta.url).href);
  await vi.waitFor(() => expect(db.done).toBe(true), 10_000);

  const written = db.agents.filter((a) => a["update"].config);
  expect(written.map((a) => a["where"].orgId_slug.slug)).toEqual(
    expect.arrayContaining(["assistant", "digital-twin", "ask-ai", "xyne", "doctor-agent", "claw", "call-intelligence"]),
  );
  for (const { update } of written) {
    expect(update.config.toolPermissions).toMatchObject({ "xyne-spaces__spaces-create-ticket": "deny", "github__merge": "ask" });
  }
  // The code's own parts arrive.
  expect(written.find((a) => a["where"].orgId_slug.slug === "assistant")!["update"].config.toolPermissions["xyne-spaces__spaces-schedule-call"]).toBe("ask");

  expect(db.tools.length).toBeGreaterThan(5);
  for (const { create, update } of db.tools) {
    expect(create.permission).toBe("allow");
    expect(update).toEqual({});
  }
}, 30_000);
