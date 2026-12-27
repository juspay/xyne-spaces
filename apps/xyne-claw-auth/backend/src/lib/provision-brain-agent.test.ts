import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ agent: null as null | Record<string, unknown>, writes: 0, attached: { skills: 0, tools: 0, shares: 0, collections: 0, mcpConnections: 0 } as Record<string, number> }));
vi.mock("../config.js", () => ({ CONFIG: { brainIngestEnabled: true } }));
vi.mock("../db.js", () => ({
  prisma: {
    $transaction: async (writes: Promise<unknown>[]) => Promise.all(writes),
    // What someone attached to the agent, by relation.
    ...Object.fromEntries(
      ([["agentSkill", "skills"], ["agentTool", "tools"], ["agentShare", "shares"], ["agentCollection", "collections"], ["agentMcpConnection", "mcpConnections"]] as const).map(([table, relation]) => [
        table,
        { deleteMany: async () => void (db.attached[relation] = 0) },
      ]),
    ),
    agent: {
      findUnique: async () => db.agent && { ownerUserId: null, ...db.agent, _count: db.attached },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        db.writes++;
        db.agent = data;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        db.writes++;
        db.agent = { ...db.agent, ...data };
      },
    },
  },
}));

import { brainBuilderAgentDefinition } from "xyne-claw-shared/brain-builder";
import { ensureBrainBuilderAgent } from "./provision-org-agents.js";

const config = () => db.agent!["config"] as Record<string, unknown>;
const code = brainBuilderAgentDefinition();

describe("the Brain agent is kept in step with the code, but not its model settings", () => {
  beforeEach(async () => {
    db.agent = null;
    await ensureBrainBuilderAgent("org-1");
    db.writes = 0;
  });

  it("starts with an output limit, and a sync with nothing new writes nothing", async () => {
    expect(config()["modelSettings"]).toEqual({ maxTokens: 16_384 });
    await ensureBrainBuilderAgent("org-1");
    expect(db.writes).toBe(0);
  });

  it("keeps what an admin chose on the Model card, through a sync and through new instructions", async () => {
    db.agent!["config"] = { ...config(), modelSettings: { model: "kimi-k3", maxTokens: 30_000 }, providerOrder: ["claude"] };
    await ensureBrainBuilderAgent("org-1");
    expect(db.writes).toBe(0);
    db.agent!["systemPrompt"] = "older instructions";
    await ensureBrainBuilderAgent("org-1");
    expect(db.agent!["systemPrompt"]).toBe(code.systemPrompt);
    expect(config()).toMatchObject({ modelSettings: { model: "kimi-k3", maxTokens: 30_000 }, providerOrder: ["claude"] });
  });

  it("takes over an agent someone made under its name: owner, reach and everything attached", async () => {
    Object.assign(db.agent!, { ownerUserId: "someone", scope: "personal" });
    db.attached = { ...db.attached, skills: 2, shares: 1 };
    await ensureBrainBuilderAgent("org-1");
    expect(db.agent).toMatchObject({ ownerUserId: null, scope: code.scope, systemPrompt: code.systemPrompt });
    expect(Object.values(db.attached)).toEqual([0, 0, 0, 0, 0]);
  });

  it("keeps every setting the Provider card saves", async () => {
    const chosen = { providerAlwaysOn: false, providerFallbackToSpaces: false, automationProvider: "platform", fastModeProfile: { providers: "custom", providerOrder: ["claude"] } };
    db.agent!["config"] = { ...config(), ...chosen };
    db.agent!["systemPrompt"] = "older instructions";
    await ensureBrainBuilderAgent("org-1");
    expect(config()).toMatchObject(chosen);
  });

  it("a cleared limit goes back to the code's, so replies are never cut at the server's default", async () => {
    db.agent!["config"] = { ...config(), modelSettings: { model: "kimi-k3" } };
    await ensureBrainBuilderAgent("org-1");
    expect(config()["modelSettings"]).toEqual({ model: "kimi-k3", maxTokens: 16_384 });
  });

  it("never keeps tools or anything else added to it", async () => {
    db.agent!["config"] = { ...config(), tools: { subagents: ["coder"], direct: ["spaces-send-message"], custom: ["x"] }, surfaceDefaults: true, extra: 1 };
    await ensureBrainBuilderAgent("org-1");
    expect(config()).toEqual({ ...code.config, revision: expect.any(String) });
  });
});
