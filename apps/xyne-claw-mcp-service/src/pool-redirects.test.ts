import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const seen: IncomingHttpHeaders[] = [];
const servers: Server[] = [];
async function listen(reply: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(reply as never);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
let first: string;
let httpFetch: typeof import("./pool.js").httpFetch;

beforeAll(async () => {
  const other = await listen((req, res) => { seen.push(req.headers); res.end("other"); });
  first = await listen((req, res) => {
    if (req.url === "/here") { seen.push(req.headers); res.end("here"); return; }
    res.writeHead(307, { location: req.url === "/same" ? "/here" : `${other}/there` }).end();
  });
  vi.stubEnv("MCP_ALLOWED_HTTP_HOSTS", "127.0.0.1");
  ({ httpFetch } = await import("./pool.js"));
});
afterAll(() => {
  vi.unstubAllEnvs();
  for (const server of servers) server.close();
});

const init = { method: "POST", body: "{}", headers: { "content-type": "application/json", "x-api-key": "k", "mcp-session-id": "s" } };

it("a redirect on the connection's own origin keeps its headers", async () => {
  expect(await (await httpFetch(`${first}/same`, init)).text()).toBe("here");
  expect(seen.pop()).toMatchObject({ "x-api-key": "k", "mcp-session-id": "s" });
});

it("a redirect to another origin keeps only the content and MCP protocol headers", async () => {
  expect(await (await httpFetch(new URL(`${first}/away`), init)).text()).toBe("other");
  const headers = seen.pop()!;
  expect(headers).toMatchObject({ "content-type": "application/json", "mcp-session-id": "s" });
  expect(headers).not.toHaveProperty("x-api-key");
});
