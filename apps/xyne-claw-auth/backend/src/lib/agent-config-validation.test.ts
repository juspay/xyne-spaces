import { describe, expect, it } from "vitest";
import { OPTIMIZATION_KEYS } from "xyne-claw-shared";
import { brainBuilderAgentDefinition } from "xyne-claw-shared/brain-builder";
import { toConfigTools } from "./agent-card.js";
import { AGENT_CONFIG_SETTINGS, validateAgentConfig, validateChainConfig, withRevision } from "./agent-config-validation.js";
import { mergeNewAgentToolDefaults } from "./new-agent-tool-defaults.js";
import { sdlcAgentDesiredState } from "./sdlc-agent-sync.js";

describe("validateAgentConfig — modelSettings.speed", () => {
  it("accepts fast / standard", () => {
    expect(validateAgentConfig({ modelSettings: { speed: "fast" } })).toEqual({ ok: true });
    expect(validateAgentConfig({ modelSettings: { speed: "standard" } })).toEqual({ ok: true });
  });

  it("rejects anything else", () => {
    expect(validateAgentConfig({ modelSettings: { speed: "turbo" } }).error).toMatch(/modelSettings\.speed must be one of: standard, fast/);
    expect(validateAgentConfig({ modelSettings: { speed: true } }).ok).toBe(false);
  });

  it("still rejects unknown modelSettings keys", () => {
    expect(validateAgentConfig({ modelSettings: { fastMode: true } }).error).toMatch(/not a recognized setting/);
  });
});

describe("validateAgentConfig — fastModeProfile", () => {
  it("accepts inherit and a custom profile", () => {
    expect(validateAgentConfig({ fastModeProfile: { providers: "inherit" } })).toEqual({ ok: true });
    expect(validateAgentConfig({ fastModeProfile: { providers: "custom", providerOrder: ["claude", "spaces"], models: { claude: "claude-opus-5" } } })).toEqual({ ok: true });
  });
  it("rejects bad shapes", () => {
    expect(validateAgentConfig({ fastModeProfile: { providers: "turbo" } }).ok).toBe(false);
    expect(validateAgentConfig({ fastModeProfile: { providers: "custom", providerOrder: ["gemini"] } }).ok).toBe(false);
    expect(validateAgentConfig({ fastModeProfile: { models: { claude: "" } } }).ok).toBe(false);
    expect(validateAgentConfig({ fastModeProfile: { extra: 1 } }).ok).toBe(false);
  });
});

describe("validateAgentConfig — fastModeProfile.modelSettings", () => {
  it("accepts run-setting overrides", () => {
    expect(validateAgentConfig({ fastModeProfile: { modelSettings: { thinkingLevel: "high", model: "glm-latest", maxTokens: 32000 } } })).toEqual({ ok: true });
  });
  it("rejects bad fields and a nested speed", () => {
    expect(validateAgentConfig({ fastModeProfile: { modelSettings: { thinkingLevel: "ultra" } } }).ok).toBe(false);
    expect(validateAgentConfig({ fastModeProfile: { modelSettings: { speed: "fast" } } }).error).toMatch(/speed is not allowed/);
    expect(validateAgentConfig({ fastModeProfile: { modelSettings: { temperature: 2 } } }).ok).toBe(false);
  });
});

const marker = `⟦text:t_${"0".repeat(24)}⟧`;
const names = ["one", "two"];

/** What each writer saves today, with every setting it can write. */
const WRITERS: Record<string, Record<string, unknown>> = {
  "the agent page of Claw web v3": {
    tools: { subagents: names, direct: names, custom: names, callableAgents: names, openPalette: "read" },
    sandboxRepo: "xyne", forceReadOnlySandbox: true, allowWriteInReadOnlyJob: true, hideLivePreview: true, sbxGitRepos: names,
    product_id: "p1", repository_id: null, answerFromContext: true, suggestGoal: true, postTodos: false, planTracking: false,
    verifyResponses: true, verifyResponseCriteria: marker, citationReflection: true, autoToolCitations: true, autoGoal: true,
    planMode: true, planModePrompt: marker, optimizations: { active_tool_cap: true }, maxDelegationsPerRun: 5,
    outputFormat: { type: "json", schema: { type: "object", properties: {} }, template: "{{a}}", requireToolsBeforeSubmit: ["search"] },
    skillTriggers: [{ id: "t1", toolName: "search", skillSlug: "cite", when: "after", prompt: marker }, { id: "t2", toolName: "search", skillSlug: "cite", when: "before", prompt: "" }],
    promptInjections: [{ id: "r1", label: marker, content: marker, enabled: true }],
    providerOrder: ["claude"], providerAlwaysOn: false, providerFallbackToSpaces: false, subagentProviderMode: "parent", automationProvider: "spaces",
    modelSettings: { model: "m", temperature: 0.5, maxTokens: 2048, thinkingLevel: "off", speed: "fast" },
    fastModeProfile: { providers: "custom", providerOrder: ["claude"], modelSettings: { thinkingLevel: "high" } },
    memoryAutoApprove: true, memoryAutoApproveMinConfidence: 0.8, privacy: { mode: "whitelist", whitelist: ["u1"] },
    proactivity: { description: "Deploys", enabled: true, generated: { text: "card", sourceHash: "h", generatedAt: "2026-01-01T00:00:00.000Z" } },
  },
  "the dashboard's agent page": {
    tools: { subagents: [], direct: names, custom: ["create-agent"], callableAgents: [] },
    outputFormat: { type: "markdown", template: marker, requireToolsBeforeSubmit: ["search"] },
    localHarnessModels: { "claude-code": "sonnet" }, privacy: { mode: "whitelist", whitelist: [] }, planTracking: false,
    memoryAutoApprove: false, memoryAutoApproveMinConfidence: 0.85, optimizations: { subagent_read_tools: false },
  },
  // It writes every single value back as a string.
  "Claw web v1 and v2": {
    tools: { subagents: names, direct: [], custom: [] }, subagentSkills: { research: ["s1"] }, planMode: "true", postTodos: "false", planTracking: "false",
    maxDelegationsPerRun: "5", memoryEnabled: "true", memoryAutoApproveMinConfidence: "0.8", memoryApprovalStrategy: "HUMAN_ONLY", planModePrompt: marker,
    providerAlwaysOn: "false", fastMode: "true", repoUrl: "ssh://git@example.com/a.git",
  },
  "the design system route": { designSystem: marker, designSystemId: "d1" },
  "the memory routes": { memoryEnabled: true, memorySharedAllowed: false, memoryApprovalStrategy: "EVALS_THEN_HUMAN" },
  "the create-agent and update-agent tools and the drafted-agent card": { tools: toConfigTools({ subagents: names, direct: names, custom: names, callableAgents: names }), providerOrder: ["claude"] },
  "a new agent's defaults": mergeNewAgentToolDefaults(undefined, ["sandbox"]),
  "the SDLC agent's sync": sdlcAgentDesiredState().config,
  "the built-in agent": brainBuilderAgentDefinition().config,
  "the seeds": {
    toolPermissions: { "xyne-spaces__spaces-create-ticket": "ask" }, memoryEnabled: true, agentAuthoring: true, provider: "claude", providerOrder: ["claude"],
    repoUrl: "ssh://git@github.com/example-org/xyne-spaces.git", tools: { custom: [], direct: [], subagents: [], openPalette: "all", callableAgents: [] },
  },
  "settings only the runs read": {
    chain: { onFailure: { triggerAgent: "doctor", escalate: true } }, dailyBriefMode: true, replyOptions: { includeCitations: true }, memoryRetention: "on",
    activeToolCap: 20, planTracking: "always",
  },
  "every write": withRevision({}),
};

describe("validateAgentConfig: the settings a config can hold", () => {
  it.each(Object.entries(WRITERS))("takes what %s saves", (_writer, config) => {
    expect(validateAgentConfig(config)).toEqual({ ok: true });
  });

  it("covers every setting in the list", () => {
    const written = new Set(Object.values(WRITERS).flatMap((c) => Object.keys(c)));
    // Older names of product_id and repository_id, still read when an agent has them.
    const older = ["RESEARCH_AGENT_PRODUCT_ID", "RESEARCH_AGENT_REPOSITORY_ID"];
    expect(AGENT_CONFIG_SETTINGS.filter((key) => !written.has(key) && !older.includes(key))).toEqual([]);
  });

  it("takes every optimization in the catalog", () => {
    expect(validateAgentConfig({ optimizations: Object.fromEntries(OPTIMIZATION_KEYS.map((key) => [key, true])) })).toEqual({ ok: true });
  });

  it.each([
    [{ notes: "a" }, "notes"],
    [{ promptInjection: "a" }, "promptInjection"],
    [{ tools: { notes: ["a"] } }, "tools.notes"],
    [{ skillTriggers: [{ id: "t1", toolName: "a", skillSlug: "b", when: "after", notes: "a" }] }, "skillTriggers.0.notes"],
    [{ promptInjections: [{ id: "r1", content: marker, notes: "a" }] }, "promptInjections.0.notes"],
    [{ privacy: { mode: "everyone", notes: "a" } }, "privacy.notes"],
    [{ proactivity: { notes: "a" } }, "proactivity.notes"],
    [{ proactivity: { generated: { notes: "a" } } }, "proactivity.generated.notes"],
    [{ replyOptions: { notes: "a" } }, "replyOptions.notes"],
    [{ chain: { onComplete: { triggerAgent: "a" } } }, "chain.onComplete"],
    [{ outputFormat: { type: "json", schema: { type: "object" }, notes: "a" } }, "outputFormat.notes"],
    [{ outputFormat: { type: "markdown", schema: { type: "object" } } }, "outputFormat.schema"],
    [{ modelSettings: { notes: "a" } }, "modelSettings.notes"],
  ])("refuses %j by name", (config, setting) => {
    expect(validateAgentConfig(config)).toEqual({ ok: false, error: `${setting} is not a recognized setting` });
  });

  it.each([
    [{ planMode: "when it helps" }, "planMode"],
    [{ optimizations: { active_tool_cap: "a note" } }, "optimizations.active_tool_cap"],
    [{ toolPermissions: { "a__b": "a note" } }, "toolPermissions.a__b"],
    [{ sandboxRepo: "x".repeat(201) }, "sandboxRepo"],
    [{ tools: { custom: [{ notes: "a" }] } }, "tools.custom.0"],
  ])("refuses the value of %j by name", (config, setting) => {
    expect(validateAgentConfig(config).error).toContain(`${setting} has a value that can't be saved`);
  });
});

describe("validateChainConfig", () => {
  it("takes what the chain editors save, and refuses anything else by name", () => {
    for (const chain of [null, { onFailure: { triggerAgent: "doctor" } }, { onFailure: { escalate: true } }]) expect(validateChainConfig(chain)).toEqual({ ok: true });
    expect(validateChainConfig({ onComplete: { triggerAgent: "a", task: "b" } }).error).toBe("chain.onComplete is not a recognized setting");
    expect(validateChainConfig({ onFailure: { notes: "a" } }).error).toBe("chain.onFailure.notes is not a recognized setting");
  });
});

describe("validateAgentConfig — tools", () => {
  it("accepts a selection with slugs no tool is registered for", () => {
    const custom = ["deep-research", "genius-analytics", "genius-investigation", "web-search"];
    expect(validateAgentConfig({ tools: { custom }, modelSettings: { speed: "fast" } })).toEqual({ ok: true });
  });
});
