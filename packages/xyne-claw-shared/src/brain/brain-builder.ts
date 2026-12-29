/**
 * The `brain-builder` agent (brain-ingest-flow.md §8): the "Brain" agent a person has a DM with.
 * Its card there ("Build all", claw-auth lib/brain-card.ts) starts its run as the person; the run
 * builds their brain with the fifteen Spaces brain tools and nothing else. claw-auth provisions it
 * per org from this definition (lib/provision-org-agents.ts), so the prompt lives in code.
 *
 * Its own entry point ("xyne-claw-shared/brain-builder"), not the package index: it pulls in
 * @xyne/brain-core, which only the services that build it need.
 */
import { BRAIN_BUILDER_PROMPT } from "@xyne/brain-core";
import { BRAIN_BUILD_AGENT_SLUG, SPACES_BRAIN_BUILD_TOOL_NAMES, SPACES_BRAIN_TOOL_NAMES } from "../mcp/spaces-tool-names.js";

export const BRAIN_BUILDER_AGENT_SLUG = BRAIN_BUILD_AGENT_SLUG;

/** The brain tools the agent may call: the four reads, then the four build writes. */
export const BRAIN_BUILDER_TOOLS: readonly string[] = [...SPACES_BRAIN_TOOL_NAMES, ...SPACES_BRAIN_BUILD_TOOL_NAMES];

export interface BrainBuilderAgentDefinition {
  name: string;
  description: string;
  systemPrompt: string;
  scope: "global";
  color: string;
  config: { tools: { subagents: string[]; direct: string[]; custom: string[] }; surfaceDefaults: false; modelSettings: { maxTokens: number } };
}

export function brainBuilderAgentDefinition(): BrainBuilderAgentDefinition {
  return {
    name: "Brain",
    description: "Builds your private second brain from your calls and files when you click Build all.",
    systemPrompt: BRAIN_BUILDER_PROMPT,
    scope: "global",
    color: "#7c3aed",
    // An explicit allowlist: no subagents or custom tools, only the brain's Spaces tools.
    config: {
      tools: { subagents: [], direct: [...BRAIN_BUILDER_TOOLS], custom: [] },
      // No surface-default subagent (claw runtime routes/run.ts): its run must not reach Spaces as the agent.
      surfaceDefaults: false,
      // A page is long: without a limit of its own a reply can stop at the server's default (2048 on some).
      // A starting value: what an admin sets on the agent's Model card stays (claw-auth provision-org-agents.ts).
      modelSettings: { maxTokens: 16_384 },
    },
  };
}

/**
 * The run's context beside the click (the data plane words the run itself): what the person
 * asked for when they clicked Build all.
 */
export const BRAIN_BUILD_RUN_CONTEXT =
  "The person clicked Build all on their brain card. Build one batch of their brain now, following your instructions: " +
  "start with spaces-brain-start-build, and if it answers that a build is already running, say so in one line and stop.";
