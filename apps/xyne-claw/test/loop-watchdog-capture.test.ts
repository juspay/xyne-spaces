import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

// In a process of its own: the main thread is really blocked, and the worker writes to stderr.
const BLOCKED = `
const { startLoopWatchdog, stopLoopWatchdog } = await import(process.env.WATCHDOG_MODULE);
startLoopWatchdog();
await new Promise((r) => setTimeout(r, 1500));
await new Promise((r) => setTimeout(function stuckForTest() {
  const until = Date.now() + 6000;
  while (Date.now() < until) /^(a+)+$/.test("a".repeat(20) + "b");
  r();
}, 0));
await new Promise((r) => setTimeout(r, 2500));
stopLoopWatchdog();
process.exit(0);
`;

it("a stall is logged in one line that says where, and no file is written", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "claw-watchdog-"));
  const dataDir = path.join(root, "data");
  const script = path.join(root, "blocked.mjs");
  mkdirSync(dataDir);
  writeFileSync(script, BLOCKED);
  try {
    const child = spawn(process.execPath, ["--import", "tsx", script], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: {
        PATH: process.env["PATH"],
        WATCHDOG_MODULE: path.resolve(import.meta.dirname, "../src/loop-watchdog.ts"),
        WATCHDOG_TEST_MARKER: "not-in-the-log",
        XYNE_CLAW_DATA_DIR: dataDir,
        LOOP_WATCHDOG_STALL_MS: "1500",
        LOOP_WATCHDOG_PROFILE_MS: "500",
      },
    });
    let output = "";
    child.stdout.on("data", (d) => (output += String(d)));
    child.stderr.on("data", (d) => (output += String(d)));
    await new Promise((resolve) => child.on("close", resolve));

    const lines = output.split("\n").filter((l) => l.includes("stall detected"));
    expect(lines, output).toHaveLength(1);
    expect(lines[0]).toMatch(/ageMs=\d+ blockedIn=javascript top=\[stuckForTest [\w.-]+\/blocked\.mjs:\d+:\d+ \d+%/);
    expect(output).toMatch(/loop resumed after \d+ms/);
    expect(output).not.toContain("not-in-the-log");
    expect(readdirSync(dataDir, { recursive: true })).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
