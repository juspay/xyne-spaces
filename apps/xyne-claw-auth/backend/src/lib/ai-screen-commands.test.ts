import { describe, expect, it } from "vitest";
import { taskHint } from "xyne-claw-shared";
import { applyAiScreenCommand, applyAiScreenHint } from "./ai-screen-commands.js";
import { parseSlashCommand } from "./parseSlashCommand.js";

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

  // The browser's hint for a task it sealed (xyne-claw-shared taskHint) says what this would.
  it("agrees with taskHint on which messages are /compact", () => {
    const compact = [
      "/compact",
      "  /compact  ",
      "/COMPACT keep the API decisions",
      "/compact  two  spaces",
      "@Agent /compact",
      "@Xyne Doctor /compact keep the plan",
      "@a.b-c @Second Agent   /compact",
      "@Agent please /compact",
      "\u200B/compact",
      "/com\u200Dpact now",
      "\uFEFF @Agent /compact",
    ];
    const not = [
      "",
      "   ",
      "hello world",
      "/compaction",
      "/compact\nkeep the plan",
      "/compact\tkeep",
      "please /compact",
      "Agent /compact",
      "@Agent, /compact",
      "summarise, then /compact",
      "/ compact",
      "//compact",
      "/design /compact",
      "/stop",
      "/clear",
      "/help compact",
      "/queue /compact",
      "/goal /compact",
      "/compact@Agent",
    ];
    for (const [messages, expected] of [
      [compact, true],
      [not, false],
    ] as const) {
      for (const message of messages) {
        expect(applyAiScreenCommand(message).compactBeforeRun === true, JSON.stringify(message)).toBe(expected);
        expect(parseSlashCommand(message)?.kind === "compact", JSON.stringify(message)).toBe(expected);
        expect(taskHint(message).compact === true, JSON.stringify(message)).toBe(expected);
      }
    }
  });
});

describe("applyAiScreenHint", () => {
  it("a sealed turn has no task text here, and compacts first only when its hint says /compact", () => {
    expect(applyAiScreenHint({})).toEqual({ task: "" });
    expect(applyAiScreenHint({ command: "/design" })).toEqual({ task: "" });
    expect(applyAiScreenHint({ command: "/compact", compact: true })).toEqual({ task: "", compactBeforeRun: true });
  });

  it("decides as applyAiScreenCommand does for the text the hint was made from", () => {
    for (const message of ["/compact", "@Agent /compact keep the plan", "/design a page", "hello", "/compacted"]) {
      expect(applyAiScreenHint(taskHint(message)).compactBeforeRun, JSON.stringify(message)).toBe(applyAiScreenCommand(message).compactBeforeRun);
    }
  });
});
