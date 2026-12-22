import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ agent: null as null | Record<string, unknown>, writes: 0 }));
vi.mock("../config.js", () => ({ CONFIG: { brainIngestEnabled: true } }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: async () => db.agent,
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
    expect(config()).toEqual({ ...code.config });
  });
});
