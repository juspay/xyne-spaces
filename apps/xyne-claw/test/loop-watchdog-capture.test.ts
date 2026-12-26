import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const marker = randomUUID();
let root: string;
let watchdog: typeof import("../src/loop-watchdog.js");
let dir: string;

/** A watchdog of its own, capturing soon: the threshold is below the heartbeat's interval, so an idle loop counts as a stall. */
async function start(profileMs: string): Promise<void> {
  vi.stubEnv("LOOP_WATCHDOG_PROFILE_MS", profileMs);
  vi.resetModules();
  watchdog = await import("../src/loop-watchdog.js");
  dir = watchdog.readWatchdogConfig().dir;
  mkdirSync(dir, { recursive: true });
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "claw-watchdog-"));
  vi.stubEnv("XYNE_CLAW_DATA_DIR", root);
  vi.stubEnv("WATCHDOG_TEST_MARKER", marker);
  vi.stubEnv("REDIS_HOST", "");
  vi.stubEnv("LOOP_WATCHDOG_ENABLED", "1");
  vi.stubEnv("LOOP_WATCHDOG_STALL_MS", "1");
});

afterEach(() => {
  watchdog.stopLoopWatchdog();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

it("a capture holds stacks, heap and handles without the environment", async () => {
  await start("50");
  watchdog.startLoopWatchdog();
  // The meta file is written last.
  const metaOf = () => readdirSync(dir).filter((name) => name.endsWith(".meta.json")).sort()[0];
  await vi.waitFor(() => expect(metaOf()).toBeDefined(), { timeout: 15_000, interval: 100 });
  watchdog.stopLoopWatchdog();

  const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
  const episode = metaOf()!.replace(".meta.json", "");
  const report = JSON.parse(read(`${episode}.report.json`)) as Record<string, unknown>;
  for (const section of ["javascriptStack", "javascriptHeap", "libuv"]) expect(report).toHaveProperty(section);
  expect(report).not.toHaveProperty("environmentVariables");
  for (const name of [`${episode}.report.json`, `${episode}.cpuprofile`, `${episode}.meta.json`]) expect(read(name)).not.toContain(marker);
}, 40_000);

it("only the newest captures are kept, also when a capture never finishes", async () => {
  await start("600000");
  const old = Array.from({ length: watchdog.MAX_CAPTURES + 5 }, (_, i) => `${watchdog.captureBaseName(new Date(Date.UTC(2026, 0, 1, i)))}.report.json`);
  for (const name of old) writeFileSync(path.join(dir, name), "{}");
  watchdog.startLoopWatchdog();
  const newest = old.slice(-(watchdog.MAX_CAPTURES - 1));
  await vi.waitFor(() => expect(readdirSync(dir).filter((name) => old.includes(name)).sort()).toEqual(newest), { timeout: 15_000, interval: 100 });
  expect(readdirSync(dir).filter((name) => name.endsWith(".meta.json"))).toEqual([]);
}, 40_000);
