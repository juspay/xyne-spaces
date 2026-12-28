import { afterEach, describe, expect, it, vi } from "vitest";

async function loadWithPort(port: string) {
  vi.resetModules();
  process.env["XYNE_CLAW_PORT"] = port;
  return (await import("../src/routes/debug.js")).isTrustedPodAddress;
}

const originalPort = process.env["XYNE_CLAW_PORT"];

afterEach(() => {
  if (originalPort === undefined) delete process.env["XYNE_CLAW_PORT"];
  else process.env["XYNE_CLAW_PORT"] = originalPort;
});

describe("isTrustedPodAddress", () => {
  it("accepts a pod address on port 80, which URL normalises to an empty port", async () => {
    const isTrusted = await loadWithPort("80");
    expect(isTrusted("http://10.10.22.27:80")).toBe(true);
    expect(isTrusted("http://10.10.22.27")).toBe(true);
  });

  it("accepts a pod address on a non-default port", async () => {
    const isTrusted = await loadWithPort("3002");
    expect(isTrusted("http://10.10.22.27:3002")).toBe(true);
    expect(isTrusted("http://10.10.22.27:80")).toBe(false);
  });

  it("rejects public, credentialed, https and path-bearing addresses", async () => {
    const isTrusted = await loadWithPort("80");
    expect(isTrusted("http://8.8.8.8:80")).toBe(false);
    expect(isTrusted("http://user:pw@10.10.22.27:80")).toBe(false);
    expect(isTrusted("https://10.10.22.27:80")).toBe(false);
    expect(isTrusted("http://10.10.22.27:80/x")).toBe(false);
    expect(isTrusted("http://10.10.22.27:8080")).toBe(false);
  });
});

describe("the blob route", () => {
  it("takes only a store key of the conversation named", async () => {
    vi.resetModules();
    vi.doMock("../src/middleware/auth.js", () => {
      const pass = (_req: unknown, _res: unknown, next: () => void) => next();
      return { requireClawAuthService: pass, requireClawAuthOrRuntime: pass };
    });
    // Nothing here reaches a bucket.
    vi.doMock("../src/storage.js", async (original) => Object.fromEntries(Object.keys(await original<object>()).map((name) => [name, async () => null])));
    const { default: express } = await import("express");
    const { debugRouter } = await import("../src/routes/debug.js");
    const server = express().use(debugRouter).listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const { port } = server.address() as { port: number };
      const ask = async (storeKey: string) =>
        (await fetch(`http://127.0.0.1:${port}/internal/sessions/conv-1/debug/blob/deadbeef?runId=run-1&storeKey=${storeKey}`)).status;
      expect(await ask("conv-1_helper")).toBe(404);
      expect(await ask("conv-1__branch__m1_helper")).toBe(404);
      expect(await ask("conv-2_helper")).toBe(400);
      expect(await ask("conv-11_helper")).toBe(400);
    } finally {
      server.close();
      vi.doUnmock("../src/middleware/auth.js");
      vi.doUnmock("../src/storage.js");
    }
  }, 20_000);
});
