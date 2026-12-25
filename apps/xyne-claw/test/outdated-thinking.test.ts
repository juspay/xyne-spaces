import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { streamSimple, type Api, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installFastMode } from "../src/model-speed.js";
import { checksEarlierThinking, dropOutdatedThinking, THINKING_BINDING_BETA } from "../src/outdated-thinking.js";

/** What pi put on the wire, taken by a server standing in for the provider. */
let sent: { beta: string; body: Record<string, any> } | undefined;
let server: Server;
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      sent = { beta: String(req.headers["anthropic-beta"] ?? ""), body: JSON.parse(raw) };
      res.writeHead(400, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"invalid_request_error","message":"stop"}}');
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
});
afterAll(() => server.close());

function model(id: string, provider = "anthropic-user"): Model<Api> {
  return {
    id, name: id, provider, api: "anthropic-messages", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    reasoning: true, compat: { forceAdaptiveThinking: true }, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 4096,
  } as Model<Api>;
}

async function send(m: Model<Api>, options: SimpleStreamOptions = { reasoning: "medium" }, fast = false) {
  sent = undefined;
  const agent: { streamFn: any } = { streamFn: streamSimple };
  if (fast) installFastMode(agent, m);
  dropOutdatedThinking(agent);
  const stream = await agent.streamFn(m, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "handle", maxRetries: 0, ...options });
  await stream.result();
  return sent!;
}

describe("dropOutdatedThinking", () => {
  it("has a model that checks its earlier thinking drop what no longer fits", async () => {
    const { beta, body } = await send(model("claude-opus-5-5"));
    expect(beta.split(",")).toContain(THINKING_BINDING_BETA);
    expect(body["thinking"]).toMatchObject({ type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } });
  });

  it("keeps the caller's own headers and payload changes", async () => {
    const { beta, body } = await send(model("claude-opus-5-5"), {
      reasoning: "medium",
      headers: { "anthropic-beta": "other-beta" },
      onPayload: (p) => ({ ...(p as object), metadata: { user_id: "u" } }),
    });
    expect(beta.split(",")).toEqual(expect.arrayContaining(["other-beta", THINKING_BINDING_BETA]));
    expect(body["metadata"]).toEqual({ user_id: "u" });
    expect(body["thinking"].block_binding).toBeDefined();
  });

  it("works together with fast mode", async () => {
    const { beta, body } = await send(model("claude-opus-5-5"), undefined, true);
    expect(beta).toContain("fast-mode");
    expect(beta).toContain(THINKING_BINDING_BETA);
    expect(body["speed"]).toBe("fast");
    expect(body["thinking"].block_binding).toBeDefined();
  });

  it("leaves the setting out with thinking off, where it is refused", async () => {
    const { body } = await send(model("claude-opus-5-5"), {});
    expect(JSON.stringify(body)).not.toContain("block_binding");
  });

  it.each([["an older model", "claude-opus-4-8", "anthropic-user"], ["another provider", "claude-opus-5-5", "github-copilot"]])("sends %s nothing new", async (_, id, provider) => {
    const { beta, body } = await send(model(id, provider));
    expect(beta).not.toContain(THINKING_BINDING_BETA);
    expect(JSON.stringify(body)).not.toContain("block_binding");
  });

  it("knows the models that check", () => {
    for (const id of ["claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-5", "claude-haiku-5-5-20261001", "claude-fable-5-1", "claude-mythos-5-2", "claude-opus-6"]) expect(checksEarlierThinking(id), id).toBe(true);
    for (const id of ["claude-opus-5", "claude-opus-5-20260801", "claude-opus-4-8", "claude-sonnet-4-6", "claude-fable-5", "open-fast", undefined]) expect(checksEarlierThinking(id), String(id)).toBe(false);
  });
});
