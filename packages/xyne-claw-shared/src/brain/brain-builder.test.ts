import { describe, it, expect } from "vitest";
import { BRAIN_BUILDER_PROMPT } from "@xyne/brain-core";
import { BRAIN_BUILDER_AGENT_SLUG, brainBuilderAgentDefinition } from "./brain-builder.js";

describe("brain-builder agent", () => {
  it("has the brain's build rules and exactly the fifteen Spaces brain tools", () => {
    const def = brainBuilderAgentDefinition();
    expect(BRAIN_BUILDER_AGENT_SLUG).toBe("brain-builder");
    expect(def.systemPrompt).toBe(BRAIN_BUILDER_PROMPT);
    expect([...def.config.tools.direct].sort()).toEqual(
      [
        "spaces-brain-search",
        "spaces-brain-read-page",
        "spaces-brain-read-source",
        "spaces-brain-folders",
        "spaces-brain-start-build",
        "spaces-brain-add-call",
        "spaces-brain-write-page",
        "spaces-brain-check-pages",
        "spaces-brain-item-done",
        "spaces-brain-note-person",
        "spaces-brain-write-person",
        "spaces-brain-find-task",
        "spaces-brain-note-task",
        "spaces-brain-finish-build",
      ].sort(),
    );
    expect(def.config.tools.subagents).toEqual([]);
    expect(def.config.tools.custom).toEqual([]);
    expect(def.config.modelSettings).toEqual({ maxTokens: 16_384 });
  });
});
