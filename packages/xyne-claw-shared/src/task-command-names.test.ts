import { describe, expect, it } from "vitest";
import { LOOP_COMMANDS } from "./loop-commands.js";
import { isControlCommand, isPausedCommand, messageCommand, TASK_COMMAND_NAMES } from "./task-command-names.js";

describe("messageCommand", () => {
  it("reads a control command only when it is the whole message", () => {
    for (const [typed, command] of [
      ["/clear", "/clear"],
      ["  /STOP \n", "/stop"],
      ["\u200b/goal  clear", "/stop"],
      ["/queue clear", "/queue clear"],
      ["/debug sessions", "/debug all"],
      ["/fast", "/fast on"],
      ["/help /queue", "/help"],
    ] as const) {
      expect(messageCommand(typed), typed).toBe(command);
      expect(isControlCommand(command), command).toBe(true);
    }
    for (const typed of ["/clear the table", "please /stop", "how does /clear work", "/clearfoo", "/fast fix it", "/help me with this", "/usr/bin", "/constructor", "constructor", ""]) {
      expect(messageCommand(typed), typed).toBeUndefined();
    }
  });

  it("reads a run's command from its start", () => {
    for (const name of TASK_COMMAND_NAMES) expect(messageCommand(`/${name} a brief`)).toBe(`/${name}`);
    expect(messageCommand("/compact the plan")).toBe("/compact");
    expect(messageCommand("/queue then do this")).toBe("/queue-add");
    for (const command of ["/design", "/compact", "/queue-add"]) expect(isControlCommand(command), command).toBe(false);
    expect(messageCommand("/queue-add x")).toBeUndefined();
  });

  it("reads every built-in loop, /goal and /eval as paused", () => {
    for (const { command } of LOOP_COMMANDS) expect(messageCommand(`${command} 1h focus`), command).toBe("/experiment");
    for (const command of ["/goal", "/eval", "/experiment"]) expect(isPausedCommand(messageCommand(`${command} x`)!)).toBe(true);
    expect(isPausedCommand("/stop")).toBe(false);
  });
});
