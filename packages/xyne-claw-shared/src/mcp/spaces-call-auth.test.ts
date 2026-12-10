import { expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { applySpacesCallAuth, spacesCallAuthMeta } from "./spaces-call-auth.js";
import { xyneSpacesAdapter } from "./connectors/adapters/xyne-spaces.js";
it("carries the per-call token through a real MCP client and server", async () => {
  const env: NodeJS.ProcessEnv = { XYNE_SPACES_TOKEN: "old" };
  const server = new Server({ name: "s", version: "0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    applySpacesCallAuth(req.params._meta, env);
    return { content: [{ type: "text", text: env["XYNE_SPACES_TOKEN"] ?? "" }] };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "c", version: "0" });
  await client.connect(a);
  const res = await client.callTool({ name: "x", arguments: {}, _meta: spacesCallAuthMeta({ token: "new", sessionId: "s" }) });
  expect((res.content as Array<{ text: string }>)[0]?.text).toBe("new");
  expect(env["XYNE_SPACES_SESSION_ID"]).toBe("s");
});

it("carries the run's user token only beside an agent token, and never keeps an earlier call's", () => {
  expect(spacesCallAuthMeta({ agentToken: "a", clawUserToken: "u" })).toEqual({ xyneSpacesAuth: { agentToken: "a", clawUserToken: "u" } });
  expect(spacesCallAuthMeta({ agentToken: "a", clawUserToken: "" })).toEqual({ xyneSpacesAuth: { agentToken: "a" } });
  expect(spacesCallAuthMeta({ token: "t", clawUserToken: "u" })).toEqual({ xyneSpacesAuth: { token: "t" } });
  const env: NodeJS.ProcessEnv = {};
  applySpacesCallAuth(spacesCallAuthMeta({ agentToken: "a", clawUserToken: "u" }), env);
  expect(env["XYNE_SPACES_CLAW_USER_TOKEN"]).toBe("u");
  applySpacesCallAuth(spacesCallAuthMeta({ agentToken: "a" }), env);
  expect(env["XYNE_SPACES_CLAW_USER_TOKEN"]).toBe("");
  applySpacesCallAuth({ xyneSpacesAuth: { token: "t", clawUserToken: "u" } }, env);
  expect(env["XYNE_SPACES_CLAW_USER_TOKEN"]).toBe("");
});

it("launches with the run's user token only beside an agent token", () => {
  const launch = (creds: Record<string, unknown>) => xyneSpacesAdapter.buildCommand({ url: "http://spaces", token: "t", ...creds }).env;
  expect(launch({ agentToken: "a", clawUserToken: "u" })["XYNE_SPACES_CLAW_USER_TOKEN"]).toBe("u");
  expect(launch({ agentToken: "a" })["XYNE_SPACES_CLAW_USER_TOKEN"]).toBe("");
  expect(launch({ clawUserToken: "u" })["XYNE_SPACES_CLAW_USER_TOKEN"]).toBe("");
});
