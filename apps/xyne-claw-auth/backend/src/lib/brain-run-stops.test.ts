import { expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string, ...opts: unknown[]) => (opts.includes("NX") && store.has(k) ? null : (store.set(k, v), "OK")),
    }),
  },
}));
const { anyRunStopped, noteRunStopped, runCancelled } = await import("./brain-run-stops.js");

it("tells a cancel from an interrupt, and an interrupt after a cancel leaves it one", async () => {
  await noteRunStopped("a", "interrupt-with-reply");
  expect([await anyRunStopped(["a"]), await runCancelled("a")]).toEqual([true, false]);
  await noteRunStopped("a", "cancel");
  await noteRunStopped("a", "interrupt-with-reply");
  expect(await runCancelled("a")).toBe(true);
});
