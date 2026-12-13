import { describe, expect, it } from "vitest";
import { applyAiScreenCommand } from "./ai-screen-commands.js";

describe("applyAiScreenCommand", () => {
  it("passes a normal message through trimmed", () => {
    expect(applyAiScreenCommand("  hello world  ").task).toBe("hello world");
  });

  it("keeps /compact as typed (the runtime expands it) and asks claw to compact first", () => {
    expect(applyAiScreenCommand("/compact keep the API decisions")).toEqual({ task: "/compact keep the API decisions", compactBeforeRun: true });
    expect(applyAiScreenCommand("/compact")).toEqual({ task: "/compact", compactBeforeRun: true });
  });

  it("does not treat a task-prefix command as compaction", () => {
    expect(applyAiScreenCommand("/design a landing page")).toEqual({ task: "/design a landing page" });
  });
});
