import type { Redis } from "ioredis";
import { expect, it, vi } from "vitest";
import { sandboxLastUse } from "../src/sandbox-last-use.js";

it("notes and reads a sandbox's last use, kept longer than the sandbox lives", async () => {
  const kept = new Map<string, string>();
  const set = vi.fn(async (key: string, value: string) => void kept.set(key, value));
  const store = sandboxLastUse({ set, get: async (key: string) => kept.get(key) ?? null } as unknown as Redis)!;
  expect(await store.read("claim-1")).toBeNull();
  await store.note("claim-1", 1_700_000_000_000);
  expect(await store.read("claim-1")).toBe(1_700_000_000_000);
  expect(await store.read("claim-2")).toBeNull();
  expect(set).toHaveBeenCalledWith(expect.stringContaining("claim-1"), "1700000000000", "EX", 90_000);
});

it("throws for a note that is no time, or when Redis doesn't answer", async () => {
  await expect(sandboxLastUse({ get: async () => "soon" } as unknown as Redis)!.read("claim-1")).rejects.toThrow("isn't a time");
  const down = sandboxLastUse({ get: () => Promise.reject(new Error("down")), set: () => Promise.reject(new Error("down")) } as unknown as Redis)!;
  await expect(down.read("claim-1")).rejects.toThrow("down");
  await expect(down.note("claim-1", 1)).rejects.toThrow("down");
});

it("there is none without Redis", () => {
  expect(sandboxLastUse(null)).toBeUndefined();
});
