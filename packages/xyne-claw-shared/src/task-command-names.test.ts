import { describe, expect, it } from "vitest";
import { isTurnControlCommand, leadingTaskCommand, taskHint } from "./task-command-names.js";

describe("taskHint", () => {
  it("names the leading command, lowercased", () => {
    expect(taskHint("  /Design a landing page")).toEqual({ command: "/design" });
    expect(taskHint("/record-skill")).toEqual({ command: "/record-skill" });
    expect(taskHint("/spec\nwith details")).toEqual({ command: "/spec" });
    expect(taskHint("please /design")).toEqual({});
    expect(taskHint("/")).toEqual({});
    expect(taskHint("/design.md")).toEqual({});
  });

  it("names a command of up to 32 name characters, and none for a longer one", () => {
    const name32 = "a".repeat(32);
    expect(taskHint(`/${name32} now`)).toEqual({ command: `/${name32}` });
    expect(taskHint(`/${name32}`)).toEqual({ command: `/${name32}` });
    expect(taskHint(`/${name32}a now`)).toEqual({});
    expect(leadingTaskCommand(`/${name32}a now`)).toBe(`/${name32}a`);
  });

  it("marks /compact, with or without instructions and after a leading mention", () => {
    expect(taskHint("/compact")).toEqual({ command: "/compact", compact: true });
    expect(taskHint(" /Compact keep the API decisions ")).toEqual({ command: "/compact", compact: true });
    expect(taskHint("@Agent /compact")).toEqual({ compact: true });
    expect(taskHint("@Xyne Doctor /compact keep the plan")).toEqual({ compact: true });
    expect(taskHint("/compact\nkeep the plan")).toEqual({ command: "/compact" });
    expect(taskHint("/compaction")).toEqual({ command: "/compaction" });
    expect(taskHint("please /compact")).toEqual({});
  });

  it("marks a turn-control command at the start or the end", () => {
    expect(taskHint("/stop")).toEqual({ command: "/stop", control: true });
    expect(taskHint("  /cancel  ")).toEqual({ command: "/cancel", control: true });
    expect(taskHint("/clear the board")).toEqual({ command: "/clear", control: true });
    expect(taskHint("Assistant /stop")).toEqual({ control: true });
    expect(taskHint("please /stop now")).toEqual({});
    expect(taskHint("please stop soon")).toEqual({});
  });

  it("is empty for plain and blank text", () => {
    expect(taskHint("Summarise the thread")).toEqual({});
    expect(taskHint("")).toEqual({});
    expect(taskHint(" \n\t ")).toEqual({});
  });
});

describe("isTurnControlCommand", () => {
  it("reads /stop, /cancel and /clear at the start or the end", () => {
    expect(isTurnControlCommand("/stop")).toBe(true);
    expect(isTurnControlCommand("  /cancel  ")).toBe(true);
    expect(isTurnControlCommand("Assistant /clear")).toBe(true);
    expect(isTurnControlCommand("/design a poster")).toBe(false);
  });
});
