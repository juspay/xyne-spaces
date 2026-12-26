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
    sandboxHeaders: (port: number) => ({ "X-Sandbox-Port": String(port), "X-Sandbox-Token": `t${++calls}` }),
    request: async () => Response.json(services),
  };
};
const get = (action = "browser_navigate") => getSandboxPwClient("key", "http://router:8080", {}, action);

afterEach(() => { evictSandboxPwClient("key", "box-1"); mocks.sent.mockClear(); mocks.connects = 0; });

it("calls the sandbox's browser server through the router, each request signed on its own", async () => {
  sandbox({ playwrightMcp: { up: true, port: 8931 } });

  expect((await get()).ok).toBe(true);
  expect((await get()).ok).toBe(true);
  expect(mocks.connects).toBe(1);
  await mocks.fetch!("http://router:8080/mcp", { method: "POST" });

  const headers = mocks.sent.mock.calls.map(([, init]) => init.headers as Headers);
  expect(mocks.sent.mock.calls[0]![0]).toBe("http://router:8080/mcp");
  expect(mocks.sent.mock.calls[0]![2]).toMatchObject({ origins: ["http://router:8080"], maxRedirects: 0 });
  expect(headers.map((h) => h.get("X-Sandbox-Token"))).toEqual(["t1", "t2"]);
  expect(headers[0]!.get("X-Sandbox-Port")).toBe("8931");
  expect(headers[0]!.get("accept")).toBe("application/json");
});

it("says what to do when the sandbox has no browser server, or not yet", async () => {
  sandbox({ cdp: { up: true, port: 9223 } });
  expect(await get()).toMatchObject({ ok: false, error: expect.stringContaining("Destroy it and set it up again") });
  sandbox({ playwrightMcp: { up: false, port: null } });
  expect(await get()).toMatchObject({ ok: false, error: expect.stringContaining("retry in ~10s") });
  expect(mocks.connects).toBe(0);
});

it("allows screenshots but checks each command even with a connected browser", async () => {
  sandbox({ playwrightMcp: { up: true, port: 8931 } });
  mocks.readOnlyGuard.mockReturnValueOnce("Error: read-only");
  expect((await get("browser_take_screenshot")).ok).toBe(true);
  expect(await get("browser_evaluate")).toEqual({ ok: false, error: "Error: read-only" });
});
