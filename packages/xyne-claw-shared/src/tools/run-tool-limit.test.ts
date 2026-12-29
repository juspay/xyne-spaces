import { describe, expect, it } from "vitest";
import { limitKnowledgeScope, limitToolsConfig, parseRunToolLimit, runToolLimitOf, RUN_TOOL_LIMIT_KEY } from "./run-tool-limit.js";
import type { RunToolLimit } from "./run-tool-limit.js";

const limit = (over: Partial<RunToolLimit> = {}): RunToolLimit => ({
  subagents: [], direct: [], custom: [], callableAgents: [], skills: [], collections: [], allKnowledge: false, ...over,
});

describe("parseRunToolLimit", () => {
  it("reads a limit, missing lists as empty", () => {
    expect(parseRunToolLimit({ subagents: ["spaces", "spaces"], custom: ["web-search"] })).toEqual(
      limit({ subagents: ["spaces"], custom: ["web-search"] }),
    );
  });

  it("is undefined when none was sent, and invalid for anything that is not a limit", () => {
    expect(parseRunToolLimit(undefined)).toBeUndefined();
    for (const bad of ["all", [], { subagents: "spaces" }, { direct: [1] }, { direct: [""] }, { allKnowledge: "yes" }]) {
      expect(parseRunToolLimit(bad)).toBe("invalid");
    }
  });
});

describe("runToolLimitOf", () => {
  it("is undefined for a run with no limit, and a broken limit limits to nothing", () => {
    expect(runToolLimitOf({ tools: { subagents: ["spaces"] } })).toBeUndefined();
    expect(runToolLimitOf({ [RUN_TOOL_LIMIT_KEY]: "everything" })).toEqual(limit());
  });
});

describe("limitToolsConfig", () => {
  const granted = { subagents: ["spaces", "jira"], direct: ["spaces-create-ticket"], custom: ["web-search", "query-codebase"], callableAgents: ["helper"] };

  it("keeps only what is both the agent's and the limit's", () => {
    expect(limitToolsConfig(granted, limit({ subagents: ["spaces", "github"], custom: ["web-search"], callableAgents: ["other"] }))).toEqual({
      subagents: ["spaces"], direct: [], custom: ["web-search"], callableAgents: [],
    });
  });

  it("gives an unrestricted orchestrator exactly the limit's lists, and an empty limit nothing", () => {
    expect(limitToolsConfig(undefined, limit({ direct: ["spaces-create-ticket"] }))).toEqual({
      subagents: [], direct: ["spaces-create-ticket"], custom: [], callableAgents: [],
    });
    expect(limitToolsConfig(undefined, limit())).toEqual({ subagents: [], direct: [], custom: [], callableAgents: [] });
  });

  it("drops an open palette", () => {
    expect(limitToolsConfig({ ...granted, openPalette: "all" } as never, limit({ subagents: ["spaces"] }))).not.toHaveProperty("openPalette");
  });
});

describe("limitKnowledgeScope", () => {
  const grants = [{ collectionId: "a", fileId: null }, { collectionId: "b", fileId: "f" }];

  it("keeps the listed collection grants only", () => {
    expect(limitKnowledgeScope({ kbScope: "COLLECTIONS", grants }, limit({ collections: ["b"] }))).toEqual({ kbScope: "COLLECTIONS", grants: [grants[1]] });
  });

  it("keeps all-knowledge only when the limit allows it, else none", () => {
    expect(limitKnowledgeScope({ kbScope: "USER", grants: [] }, limit({ allKnowledge: true })).kbScope).toBe("USER");
    expect(limitKnowledgeScope({ kbScope: "USER", grants: [] }, limit())).toEqual({ kbScope: "COLLECTIONS", grants: [] });
  });

  it("gives an all-knowledge agent none of the grants it still stores, even ones the limit lists", () => {
    // Kept for when the agent is switched back to collections: not in use, so its bot reads none of them.
    expect(limitKnowledgeScope({ kbScope: "USER", grants }, limit({ collections: ["a", "b"] }))).toEqual({ kbScope: "COLLECTIONS", grants: [] });
  });

  it("changes nothing for a run with no limit", () => {
    expect(limitKnowledgeScope({ kbScope: "USER", grants }, undefined)).toEqual({ kbScope: "USER", grants });
  });
});
