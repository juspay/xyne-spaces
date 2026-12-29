import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ agent: null as null | Record<string, unknown>, writes: 0, failNext: false, attached: { skills: 0, tools: 0, shares: 0, collections: 0, mcpConnections: 0 } as Record<string, number> }));
const plane = vi.hoisted(() => ({ text: "", version: 0, active: 0, refuse: "" }));
vi.mock("../config.js", () => ({ CONFIG: { brainIngestEnabled: true } }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: async () => db.agent && { id: "agent-1", ownerUserId: null, ...db.agent, _count: db.attached },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (db.failNext) {
          db.failNext = false;
          throw new Error("database is down");
        }
        // The real client refuses a prompt that isn't a marker (db.ts guardSealedColumns).
        if (data["systemPrompt"] !== "") throw new Error("Agent.systemPrompt holds only markers");
        db.writes++;
        db.agent = data;
        return { id: "agent-1" };
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        if ("systemPrompt" in data) throw new Error("Agent.systemPrompt holds only markers");
        db.writes++;
        for (const relation of Object.keys(db.attached)) {
          if (relation in data) db.attached[relation] = 0;
          delete data[relation];
        }
        db.agent = { ...db.agent, ...data };
      },
      delete: async () => void (db.agent = null),
    },
  },
}));
// The data plane: the stored prompt and its version.
vi.mock("./data-plane.js", () => ({
  TEXT_AGENT: "agent",
  copyStoredText: async () => undefined,
  isPersonsText: (err: unknown) => err instanceof Error && err.message === "text-needs-signature",
  storeText: async (_actor: unknown, _kind: string, _row: unknown, source: { plain: string }) => {
    if (plane.refuse) throw new Error(plane.refuse);
    const changed = plane.text !== source.plain;
    if (changed) Object.assign(plane, { text: source.plain, version: plane.version + 1 });
    return { changed, version: plane.version, marker: "marker", versionMarker: `marker@${plane.version}` };
  },
}));
vi.mock("../repositories/index.js", () => ({
  agentRepository: { createAndActivatePromptVersion: async ({ put }: { put: { version: number } }) => void (plane.active = put.version) },
}));
vi.mock("./users-jit.js", () => ({ getDefaultOrgId: async () => null }));
vi.mock("./workspace-org.js", () => ({ workspaceOrgId: async (id: string) => (id === "ws-unknown" ? null : `org-of-${id}`) }));

import { brainBuilderAgentDefinition } from "xyne-claw-shared/brain-builder";
import { ensureBrainAgentForWorkspace, ensureBrainBuilderAgent } from "./provision-org-agents.js";

const config = () => db.agent!["config"] as Record<string, unknown>;
const code = brainBuilderAgentDefinition();

describe("the Brain agent is kept in step with the code, but not its model settings", () => {
  beforeEach(async () => {
    db.agent = null;
    Object.assign(plane, { text: "", version: 0, active: 0, refuse: "" });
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
    plane.text = "older instructions";
    await ensureBrainBuilderAgent("org-1");
    expect(plane).toMatchObject({ text: code.systemPrompt, version: 2, active: 2 });
    expect(config()).toMatchObject({ modelSettings: { model: "kimi-k3", maxTokens: 30_000 }, providerOrder: ["claude"] });
  });

  it("takes over an agent someone made under its name: owner, reach and everything attached", async () => {
    Object.assign(db.agent!, { ownerUserId: "someone", scope: "personal" });
    db.attached = { ...db.attached, skills: 2, shares: 1 };
    await ensureBrainBuilderAgent("org-1");
    expect(db.agent).toMatchObject({ ownerUserId: null, scope: code.scope });
    expect(plane.text).toBe(code.systemPrompt);
    expect(Object.values(db.attached)).toEqual([0, 0, 0, 0, 0]);
  });

  it("switches off an agent under its name whose prompt a person signed", async () => {
    plane.refuse = "text-needs-signature";
    await expect(ensureBrainBuilderAgent("org-1")).rejects.toThrow("text-needs-signature");
    expect(db.agent).toMatchObject({ enabled: false });
  });

  it("keeps every setting the Provider card saves", async () => {
    const chosen = { providerAlwaysOn: false, providerFallbackToSpaces: false, automationProvider: "platform", fastModeProfile: { providers: "custom", providerOrder: ["claude"] } };
    db.agent!["config"] = { ...config(), ...chosen };
    plane.text = "older instructions";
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

describe("the Brain agent is created from a workspace's card request", () => {
  beforeEach(() => {
    Object.assign(db, { agent: null, writes: 0, failNext: false });
    Object.assign(plane, { text: "", version: 0, active: 0, refuse: "" });
  });

  it("creates it in the workspace's org, once for requests at the same time and after", async () => {
    await Promise.all([ensureBrainAgentForWorkspace("ws-1"), ensureBrainAgentForWorkspace("ws-1")]);
    await ensureBrainAgentForWorkspace("ws-1");
    expect(db.agent).toMatchObject({ orgId: "org-of-ws-1", slug: "brain-builder", name: code.name });
    expect(plane).toMatchObject({ text: code.systemPrompt, active: 1 });
    expect(db.writes).toBe(1);
  });

  it("tries again after a failure", async () => {
    db.failNext = true;
    await expect(ensureBrainAgentForWorkspace("ws-2")).rejects.toThrow("database is down");
    await ensureBrainAgentForWorkspace("ws-2");
    expect(db.agent).toMatchObject({ orgId: "org-of-ws-2" });
  });

  it("leaves no agent behind when its prompt could not be stored", async () => {
    plane.refuse = "data plane is down";
    await expect(ensureBrainAgentForWorkspace("ws-3")).rejects.toThrow("data plane is down");
    expect(db.agent).toBeNull();
    plane.refuse = "";
    await ensureBrainAgentForWorkspace("ws-3");
    expect(plane.text).toBe(code.systemPrompt);
  });

  it("does nothing for a workspace without an org", async () => {
    await ensureBrainAgentForWorkspace("ws-unknown");
    expect(db.writes).toBe(0);
  });
});
