/**
 * In-memory MCP service for runner tests: one session per key, reused only for the
 * same connector and credentials (the real service fingerprints the launch it builds,
 * never the dispatch's own fingerprint); concurrent starts share one launch.
 * `connect` builds the MCP client for a dispatch's connector; a call's result is
 * shaped as the service shapes it.
 */
import { evictMatches, type DispatchRequest } from "xyne-claw-shared/mcp/protocol";
import type { McpExecutor } from "./executor.js";
import type { McpCallResult } from "./types.js";
import { shapeCallResult } from "xyne-claw-shared/mcp/shape";

export interface FakeMcpClient {
  listTools(): Promise<{ tools: Array<Record<string, unknown>> }>;
  callTool(request: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export function createFakeMcpService(connect: (connector: DispatchRequest["connector"]) => Promise<FakeMcpClient>): McpExecutor {
  const sessions = new Map<string, { serverType: string; fingerprint: string; client: FakeMcpClient }>();
  const starting = new Map<string, Promise<FakeMcpClient>>();

  async function session(req: DispatchRequest): Promise<FakeMcpClient> {
    const ref = { ...req.session, fingerprint: JSON.stringify(req.connector) };
    const live = sessions.get(ref.key);
    if (live && live.fingerprint === ref.fingerprint) return live.client;
    if (live) {
      sessions.delete(ref.key);
      await live.client.close();
    }
    const pending = starting.get(ref.key);
    if (pending) return pending;
    const start = (async () => {
      const client = await connect(req.connector);
      sessions.set(ref.key, { serverType: ref.serverType, fingerprint: ref.fingerprint, client });
      return client;
    })().finally(() => starting.delete(ref.key));
    starting.set(ref.key, start);
    return start;
  }

  return {
    async listTools(_userId, req) {
      const { tools } = await (await session(req)).listTools();
      return tools.map((t) => ({
        name: String(t["name"]),
        description: typeof t["description"] === "string" ? t["description"] : "",
        inputSchema: (t["inputSchema"] ?? {}) as Record<string, unknown>,
      }));
    },
    async callTool(_userId, req) {
      const client = await session(req);
      const raw = await client.callTool({ name: req.tool, arguments: req.arguments, ...(req.meta ? { _meta: req.meta } : {}) });
      return shapeCallResult(raw, { tool: req.tool, serverType: req.session.serverType, forwardFiles: req.flags.forwardFiles === true }) as McpCallResult;
    },
    async evict(scopedKeys) {
      for (const [key, s] of [...sessions]) {
        if (!evictMatches(key, { scopedKeys })) continue;
        sessions.delete(key);
        await s.client.close();
      }
    },
    async restart(serverType) {
      let closed = 0;
      for (const [key, s] of [...sessions]) {
        if (serverType && s.serverType !== serverType) continue;
        sessions.delete(key);
        await s.client.close();
        closed++;
      }
      return closed;
    },
  };
}
