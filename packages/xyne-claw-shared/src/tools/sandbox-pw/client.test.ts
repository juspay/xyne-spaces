import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ args: [] as string[][], session: undefined as unknown }));

vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: class {
    constructor(options: { args: string[] }) { mocks.args.push(options.args); }
    async close() {}
  },
}));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class { async connect() {} async close() {} },
}));
vi.mock("../sandbox/tools.js", () => ({ getSandboxSession: async () => mocks.session }));

import { evictSandboxPwClient, getOrSpawnSandboxPwClient } from "./client.js";

const HOUR = 60 * 60_000;

afterEach(() => { evictSandboxPwClient("key", "box-1"); vi.useRealTimers(); });

it("starts the browser client with headers for the browser's port, and again before they expire", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const sandboxHeaders = vi.fn((port: number, _seconds: number) => ({ "X-Sandbox-Port": String(port), "X-Sandbox-Token": "t" }));
  mocks.session = {
    id: "box-1",
    sandboxHeaders,
    request: async () => Response.json({ cdp: { up: true, port: 9223 } }),
  };
  const get = () => getOrSpawnSandboxPwClient("key", "http://router", {});

  expect((await get()).ok).toBe(true);
  expect(sandboxHeaders).toHaveBeenCalledWith(9223, 12 * 60 * 60);
  expect(mocks.args[0]).toEqual(expect.arrayContaining(["--cdp-header", "X-Sandbox-Port: 9223", "X-Sandbox-Token: t"]));

  vi.setSystemTime(Date.now() + 11 * HOUR);
  await get();
  expect(mocks.args).toHaveLength(1);
  vi.setSystemTime(Date.now() + HOUR - 60_000);
  await get();
  expect(mocks.args).toHaveLength(2);
});
