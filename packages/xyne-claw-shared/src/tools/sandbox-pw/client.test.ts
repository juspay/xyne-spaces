import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: undefined as unknown,
  connects: 0,
  readOnlyGuard: vi.fn((): string | null => null),
  sent: vi.fn(async (_url: string, _init: RequestInit, _opts: unknown) => new Response()),
  fetch: undefined as ((url: string, init?: RequestInit) => Promise<Response>) | undefined,
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: class {
    constructor(readonly url: URL, options: { fetch: typeof mocks.fetch }) { mocks.fetch = options.fetch; }
  },
}));
vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    async connect(transport: { url: URL }) {
      mocks.connects++;
      await mocks.fetch!(String(transport.url), { method: "POST", headers: { accept: "application/json" } });
    }
    async close() {}
  },
}));
vi.mock("../../mcp/safe-fetch.js", () => ({ configuredFetch: mocks.sent }));
vi.mock("../sandbox/tools.js", () => ({ readOnlyGuard: mocks.readOnlyGuard, getSandboxSession: async () => mocks.session }));

import { evictSandboxPwClient, getSandboxPwClient } from "./client.js";

const sandbox = (services: unknown) => {
  let calls = 0;
  mocks.session = {
    id: "box-1",
    routerUrl: "https://router:8443",
    sandboxHeaders: (method: string, url: string, body: unknown, port: number) => ({ "X-Request": `${method} ${url}`, "X-Signed-Body": String(body ?? ""), "X-Sandbox-Port": String(port), "X-Sandbox-Token": `t${++calls}` }),
    requestJson: async (path: string, _init: RequestInit, maxBytes: number) => {
      expect([path, maxBytes]).toEqual(["/services", 1024 * 1024]);
      return services;
    },
  };
};
const get = (action = "browser_navigate") => getSandboxPwClient("key", {}, action);

afterEach(() => { evictSandboxPwClient("key", "box-1"); mocks.sent.mockClear(); mocks.connects = 0; });

it("calls the sandbox's browser server through the router, each request signed on its own", async () => {
  sandbox({ playwrightMcp: { up: true, port: 8931 } });

  expect((await get()).ok).toBe(true);
  expect((await get()).ok).toBe(true);
  expect(mocks.connects).toBe(1);
  await mocks.fetch!("https://router:8443/mcp", { method: "POST" });

  const headers = mocks.sent.mock.calls.map(([, init]) => init.headers as Headers);
  expect(mocks.sent.mock.calls[0]![0]).toBe("https://router:8443/mcp");
  expect(mocks.sent.mock.calls[0]![2]).toMatchObject({ origins: ["https://router:8443"], maxRedirects: 0 });
  expect(headers.map((h) => h.get("X-Sandbox-Token"))).toEqual(["t1", "t2"]);
  expect(headers[0]!.get("X-Sandbox-Port")).toBe("8931");
  expect(headers[1]!.get("X-Request")).toBe("POST https://router:8443/mcp");
  expect(headers[0]!.get("accept")).toBe("application/json");
});

it("says what to do when the sandbox has no browser server, or not yet", async () => {
  sandbox({ cdp: { up: true, port: 9223 } });
  expect(await get()).toMatchObject({ ok: false, error: expect.stringContaining("Destroy it and set it up again") });
  sandbox({ playwrightMcp: { up: false, port: null } });
  expect(await get()).toMatchObject({ ok: false, error: expect.stringContaining("retry in ~10s") });
  for (const service of [{ up: "false", port: 8931 }, { up: true }, ...[0, -1, 80.5, 65_536, "8931"].map((port) => ({ up: true, port }))]) {
    sandbox({ playwrightMcp: service });
    expect(await get()).toMatchObject({ ok: false, error: expect.stringContaining("retry in ~10s") });
  }
  expect(mocks.connects).toBe(0);
});

it("allows screenshots but checks each command even with a connected browser", async () => {
  sandbox({ playwrightMcp: { up: true, port: 8931 } });
  mocks.readOnlyGuard.mockReturnValueOnce("Error: read-only");
  expect((await get("browser_take_screenshot")).ok).toBe(true);
  expect(await get("browser_evaluate")).toEqual({ ok: false, error: "Error: read-only" });
});
