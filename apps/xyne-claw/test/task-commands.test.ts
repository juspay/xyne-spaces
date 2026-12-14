import { describe, expect, it } from "vitest";
import { loadCustomTools } from "../src/custom-tools.js";
import {
  DESIGN_SYSTEM_MAX_CHARS,
  SPEC_QUESTION_OUTLINE,
  buildDesignSystemPromptInjection,
  expandedCommandTask,
  taskCommandNamed,
  resolveTaskCommandMode,
} from "../src/task-commands.js";

describe("/design task command", () => {
  it("matches only the leading command token and runs immediately", () => {
    expect(taskCommandNamed("/design")?.command).toBe("/design");
    expect(taskCommandNamed("/designer")).toBeNull();
    expect(resolveTaskCommandMode("/design", "plan")).toBe("auto");
    expect(resolveTaskCommandMode("/designer", "plan")).toBe("plan");
    expect(resolveTaskCommandMode(undefined, "plan")).toBe("plan");
  });

  it("loads the Xyne design pack and command-owned creation/inspection tools", () => {
    const command = taskCommandNamed("/design");
    expect(command?.skillPaths).toEqual(["design-skills"]);
    expect(command?.requiredTool).toBe("sandbox-deliver-files");

    const loaded = loadCustomTools({ tools: { custom: [] } }, { userId: "u1", conversationId: "c1", agentSlug: "ordinary-agent", taskCommand: "/design" }, { sessionId: "session-1", sessionToken: "session-token", forcedCustomSlugs: command?.autoTools });
    const names = loaded.tools.map((tool) => tool.name);
    expect(names).toContain("sandbox-create");
    expect(names).toContain("sandbox-write-file");
    expect(names).toContain("sandbox-pw-screenshot");
    expect(names).toContain("generate-image");
    expect(names).toContain("sandbox-deliver-files");
  });

  it("exports React designs as portable HTML plus an editable source project", () => {
    const command = taskCommandNamed("/design");
    expect(command?.instruction).toContain("source archive");
    expect(command?.nudge).toContain("HTML plus React source archive");
    expect(command?.nudge).toContain("do not repeat the large bundle in chat");
  });

  it("injects a design system contract for /design runs", () => {
    const command = taskCommandNamed("/design");
    const result = buildDesignSystemPromptInjection(command, {
      designSystem: "\n# Brand\nUse #123456 for primary actions.\n",
    });
    expect(result.status).toBe("injected");
    if (result.status !== "injected") throw new Error("expected design system injection");
    expect(result.injection.id).toBe("__design-system-brand-contract");
    expect(result.injection.label).toBe("## Design System — binding brand contract");
    expect(result.injection.content).toContain("MUST comply");
    expect(result.injection.content).toContain("# Brand\nUse #123456");
  });

  it("injects the same design system contract for /dashboard runs", () => {
    const result = buildDesignSystemPromptInjection(taskCommandNamed("/dashboard"), {
      designSystem: "# Operations brand",
    });
    expect(result.status).toBe("injected");
  });

  it("skips the design system contract when absent or empty", () => {
    const command = taskCommandNamed("/design");
    expect(buildDesignSystemPromptInjection(command, {}).status).toBe("absent");
    expect(buildDesignSystemPromptInjection(command, { designSystem: "   \n" }).status).toBe("absent");
    expect(
      buildDesignSystemPromptInjection(taskCommandNamed("/explainer"), {
        designSystem: "# Brand",
      }).status,
    ).toBe("absent");
  });

  it("skips oversized design system contracts", () => {
    const command = taskCommandNamed("/design");
    const result = buildDesignSystemPromptInjection(command, {
      designSystem: "x".repeat(DESIGN_SYSTEM_MAX_CHARS + 1),
    });
    expect(result.status).toBe("oversized");
    if (result.status !== "oversized") throw new Error("expected oversized result");
    expect(result.length).toBe(DESIGN_SYSTEM_MAX_CHARS + 1);
  });
});

describe("/dashboard task command", () => {
  it("matches only the leading command token and runs immediately", () => {
    expect(taskCommandNamed("/dashboard")?.command).toBe("/dashboard");
    expect(taskCommandNamed("/dashboards")).toBeNull();
    expect(resolveTaskCommandMode("/dashboard", "plan")).toBe("auto");
  });

  it("mounts the browser artifact workflow and real-data contract", () => {
    const command = taskCommandNamed("/dashboard");
    expect(command?.requiredTool).toBe("sandbox-deliver-files");
    expect(command?.sandboxProfile).toBe("browser");
    expect(command?.skillPaths).toEqual(["design-skills"]);
    expect(command?.autoTools).toContain("sandbox-pw-screenshot");
    expect(command?.autoTools).toContain("schedule-task");
    expect(command?.instruction).toContain("Never invent");
    expect(command?.instruction).toContain("Data as of");
    expect(command?.instruction).toContain("Keep runtime credentials");
    expect(command?.nudge).toContain("stop without delivering a fake dashboard");

    const loaded = loadCustomTools({ tools: { custom: [] } }, { userId: "u1", conversationId: "c1", agentSlug: "a1", taskCommand: "/dashboard" }, { sessionId: "session-1", sessionToken: "session-token", forcedCustomSlugs: command?.autoTools });
    const names = loaded.tools.map((tool) => tool.name);
    expect(names).toContain("sandbox-deliver-files");
    expect(names).toContain("schedule-task");
  });
});

describe("/explainer task command", () => {
  it("matches only the leading command token", () => {
    expect(taskCommandNamed("/explainer")?.command).toBe("/explainer");
    expect(taskCommandNamed("/explainers")).toBeNull();
  });

  it("declares the complete command-owned tool palette", () => {
    expect(taskCommandNamed("/explainer")?.autoTools).toEqual([
      "sandbox-create",
      "create-video-explainer",
    ]);
  });

  it("runs command contracts immediately instead of entering generic plan mode", () => {
    expect(resolveTaskCommandMode("/explainer", "plan")).toBe("auto");
    expect(resolveTaskCommandMode(undefined, "plan")).toBe("plan");
    expect(resolveTaskCommandMode("/explainer", undefined)).toBe("auto");
  });

  it("force-loads command tools without changing the saved agent config", () => {
    const savedConfig = { tools: { custom: ["todo-read"] } };
    const command = taskCommandNamed("/explainer");
    const loaded = loadCustomTools(savedConfig, { userId: "u1", conversationId: "c1", agentSlug: "a1", taskCommand: "/explainer" }, { sessionId: "session-1", sessionToken: "session-token", forcedCustomSlugs: command?.autoTools });

    const names = loaded.tools.map((tool) => tool.name);
    expect(names).toContain("sandbox-create");
    expect(names).toContain("create-video-explainer");
    expect(savedConfig).toEqual({ tools: { custom: ["todo-read"] } });
  });
});

describe("/record-skill task command", () => {
  it("matches only the leading command token", () => {
    expect(taskCommandNamed("/record-skill")?.command).toBe("/record-skill");
    expect(taskCommandNamed("/record-skills")).toBeNull();
  });

  it("force-mounts the sandbox analyzer and approval-gated skill writer", () => {
    const command = taskCommandNamed("/record-skill");
    expect(command?.autoTools).toEqual([
      "sandbox-create",
      "analyze-skill-recording",
      "create-skill",
    ]);

    const loaded = loadCustomTools({ tools: { custom: [] } }, { userId: "u1", conversationId: "c1", agentSlug: "a1", taskCommand: "/record-skill" }, { sessionId: "session-1", sessionToken: "session-token", forcedCustomSlugs: command?.autoTools });
    const names = loaded.tools.map((tool) => tool.name);
    expect(names).toContain("sandbox-create");
    expect(names).toContain("analyze-skill-recording");
    expect(names).toContain("create-skill");
  });

  it("executes immediately instead of entering plan mode", () => {
    expect(resolveTaskCommandMode("/record-skill", "plan")).toBe("auto");
  });
});

describe("/spec task command", () => {
  it("matches only the leading command token", () => {
    expect(taskCommandNamed("/spec")?.command).toBe("/spec");
    expect(taskCommandNamed("/specs")).toBeNull();
  });

  it("binds the run with a command-owned skill and delivery contract", () => {
    const command = taskCommandNamed("/spec");
    expect(command?.requiredTool).toBeUndefined();
    expect(command?.skillPaths).toEqual(["spec-skills"]);
    expect(command?.instruction).toContain("Ticket Specs skill");
    const outputFormat = command?.agentConfigOverlay?.["outputFormat"] as
      | { type?: string; template?: string }
      | undefined;
    expect(outputFormat?.type).toBe("markdown");
    expect(outputFormat?.template).toBe(SPEC_QUESTION_OUTLINE);
  });

  it("keeps the first turn as a context-first interview", () => {
    for (const heading of [
      "Problem statement",
      "Solutioning",
      "Test cases",
      "Implementation details",
      "Out of scope",
    ]) {
      expect(SPEC_QUESTION_OUTLINE).toContain(heading);
    }
    expect(SPEC_QUESTION_OUTLINE).toContain("summarize the ticket/context");
    expect(SPEC_QUESTION_OUTLINE).toContain("existing description/Specification state");
    expect(SPEC_QUESTION_OUTLINE).toContain("contextual clarification questions");
    expect(SPEC_QUESTION_OUTLINE).toContain("Do NOT mechanically ask");
  });

  it("allows technical context but prevents implementation-derived specs and same-turn writes", () => {
    expect(SPEC_QUESTION_OUTLINE).toContain("technical context or code/PR context");
    expect(SPEC_QUESTION_OUTLINE).toContain("Do NOT derive requirement intent solely from implementation");
    expect(SPEC_QUESTION_OUTLINE).toContain("Ask the minimum useful batch of questions");
    expect(SPEC_QUESTION_OUTLINE).toContain("Do NOT create, draft, or update the Specification");
  });

  it("keeps the overlay off the agent's own config", () => {
    const savedConfig: Record<string, unknown> = { tools: { custom: ["todo-read"] } };
    const command = taskCommandNamed("/spec");
    const merged = { ...savedConfig, ...(command?.agentConfigOverlay ?? {}) };

    expect(merged["outputFormat"]).toBeDefined();
    expect(savedConfig["outputFormat"]).toBeUndefined();
  });

  it("executes immediately instead of entering plan mode", () => {
    expect(resolveTaskCommandMode("/spec", "plan")).toBe("auto");
  });
});

describe("/review", () => {
  it("parses and loads the review skill pack", () => {
    const command = taskCommandNamed("/review");
    expect(command?.command).toBe("/review");
    expect(command?.skillPaths).toContain("review-skills");
  });

  it("contracts for a delivered review room with diagrams", () => {
    const command = taskCommandNamed("/review");
    expect(command?.instruction).toContain("review-room.html");
    expect(command?.instruction).toContain("mermaid");
    expect(command?.nudge).toContain("review-room.html");
  });

  it("contracts for machine-readable comments the diff viewer can anchor", () => {
    const command = taskCommandNamed("/review");
    expect(command?.instruction).toContain("review-comments.json");
    expect(command?.instruction).toContain("NEW-side line number");
    expect(command?.instruction).toContain("order");
    expect(command?.nudge).toContain("review-comments.json");
  });

  it("forces no tools and pins no sandbox profile, so it can run anywhere", () => {
    const command = taskCommandNamed("/review");
    expect(command?.autoTools).toEqual([]);
    expect(command?.sandboxProfile).toBeUndefined();
    expect(command?.requiredTool).toBeUndefined();
  });

  it("never edits the tree on its own", () => {
    const command = taskCommandNamed("/review");
    expect(command?.instruction).toContain("Do not edit, commit, or push");
  });
});

describe("/learn", () => {
  it("parses and loads the teaching skill pack", () => {
    const command = taskCommandNamed("/learn");
    expect(command?.command).toBe("/learn");
    expect(command?.skillPaths).toContain("learn-skills");
  });

  it("forces the browser tool so sources open where the user can watch", () => {
    expect(taskCommandNamed("/learn")?.autoTools).toContain("open-url");
  });

  it("refuses to teach from a page it could not open", () => {
    const instruction = taskCommandNamed("/learn")?.instruction ?? "";
    expect(instruction).toContain("Never teach from a page");
    expect(instruction).toContain("never backfill from memory");
  });

  it("contracts for a delivered lesson and forbids the chat fence", () => {
    const command = taskCommandNamed("/learn");
    expect(command?.instruction).toContain("lesson.html");
    expect(command?.instruction).toContain("fenced html block");
    expect(command?.nudge).toContain("lesson.html");
  });
});

describe("/brand task command", () => {
  it("parses only as a leading token, like the other task commands", () => {
    expect(taskCommandNamed("/brand")?.command).toBe("/brand");
    expect(taskCommandNamed("/branding")).toBeNull();
  });

  it("runs immediately rather than waiting for plan approval", () => {
    expect(resolveTaskCommandMode("/brand", "plan")).toBe("auto");
  });

  it("claims the browser sandbox and the Playwright tools extraction needs", () => {
    const command = taskCommandNamed("/brand");
    expect(command?.sandboxProfile).toBe("browser");
    expect(command?.requiredTool).toBe("sandbox-deliver-files");
    // brand-skills is /brand's own folder. The extraction skills must NOT sit
    // in design-skills, which /design and /dashboard load wholesale — those
    // runs would be told "measure, never improve" and "deliver brand.json".
    expect(command?.skillPaths).toEqual(["brand-skills", "design-skills"]);
    // Computed styles are read through evaluate; screenshots and navigation
    // are what makes this a browser run rather than a fetch.
    for (const tool of ["sandbox-pw-navigate", "sandbox-pw-evaluate", "sandbox-pw-screenshot"]) {
      expect(command?.autoTools).toContain(tool);
    }
  });

  it("does NOT inject an existing design system into the run", () => {
    // /brand PRODUCES a system. Injecting the agent's current one would let it
    // leak into the extraction and describe the old brand as the new one.
    const command = taskCommandNamed("/brand");
    const injection = buildDesignSystemPromptInjection(command, {
      designSystem: "# Previous brand\nPrimary is red.",
    });
    expect(injection.status).toBe("absent");
  });

  it("still injects for /design, so the gate was narrowed and not broken", () => {
    const injection = buildDesignSystemPromptInjection(taskCommandNamed("/design"), {
      designSystem: "# Brand",
    });
    expect(injection.status).toBe("injected");
  });
});

describe("skill isolation between /brand and /design", () => {
  it("keeps the brand skills out of /design and /dashboard", () => {
    // Both load design-skills wholesale, so a brand skill living there told a
    // design run to "measure, never improve" and "deliver brand.json".
    for (const name of ["/design", "/dashboard"]) {
      expect(taskCommandNamed(name)?.skillPaths).toEqual(["design-skills"]);
    }
  });

  it("gives /brand its own folder first, then the shared design guidance", () => {
    expect(taskCommandNamed("/brand")?.skillPaths).toEqual([
      "brand-skills",
      "design-skills",
    ]);
  });
});

describe("expandedCommandTask", () => {
  const marker = "⟦ref:r_000000000000000000000001⟧";

  it("wraps /compact around the user's request, which stays as approved", () => {
    const out = expandedCommandTask("/compact", marker);
    expect(out).toMatch(/^The user ran \/compact\. Summarize the conversation/);
    expect(out).toContain(`The user's request: ${marker}`);
  });

  it("starts a /goal loop with the condition from the user's request", () => {
    const out = expandedCommandTask("/goal", marker);
    expect(out).toMatch(/^You are in an autonomous \/goal loop/);
    expect(out).toContain(marker);
  });

  it("leaves every other task as it is", () => {
    expect(expandedCommandTask("/design", marker)).toBe(marker);
    expect(expandedCommandTask(undefined, marker)).toBe(marker);
  });
});
