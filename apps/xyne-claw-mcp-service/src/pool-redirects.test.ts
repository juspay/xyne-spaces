/** The real MCP HTTP transport over the pool's fetch: a redirect stays on the connection's own origin. */
import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const servers: Server[] = [];
async function listen(reply: RequestListener): Promise<string> {
  const server = createServer(reply);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const at = { own: [] as string[], other: [] as string[] };
const note = (list: string[], req: IncomingMessage) => list.push(`${req.method} ${req.url} ${String(req.headers["x-api-key"])}`);
let own: string;
let httpFetch: typeof import("./pool.js").httpFetch;

beforeAll(async () => {
  const other = await listen((req, res) => { note(at.other, req); res.writeHead(202).end(); });
  own = await listen((req, res) => {
    note(at.own, req);
    const [, where, status] = req.url!.split("/");
    if (where === "here") res.writeHead(202).end();
    else res.writeHead(Number(status), { location: where === "same" ? "/here" : `${other}/there` }).end();
  });
  vi.stubEnv("MCP_ALLOWED_HTTP_HOSTS", "127.0.0.1");
  ({ httpFetch } = await import("./pool.js"));
});
beforeEach(() => { at.own.length = at.other.length = 0; });
afterAll(() => {
  vi.unstubAllEnvs();
  for (const server of servers) { server.closeAllConnections(); server.close(); }
});

async function send(path: string): Promise<void> {
  const transport = new StreamableHTTPClientTransport(new URL(`${own}${path}`), { fetch: httpFetch, requestInit: { headers: { "x-api-key": "k" } } });
  await transport.start();
  try {
    await transport.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  } finally {
    await transport.close();
  }
}

it.each([301, 302, 303, 307, 308])("a %s to another origin is refused, and nothing is sent there", async (status) => {
  await expect(send(`/away/${status}`)).rejects.toThrow(/redirect/i);
  expect(at.other).toEqual([]);
});

it("a 307 on the connection's own origin is followed as it was sent", async () => {
  await send("/same/307");
  expect(at.own).toEqual(["POST /same/307 k", "POST /here k"]);
});
