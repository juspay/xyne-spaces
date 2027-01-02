import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ warned: [] as unknown[], sent: [] as string[], content: "", status: 200, failed: "" }));
vi.mock("../../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw" } }));
vi.mock("../../logger.js", () => ({
  createTraceId: () => "trace",
  createLogger: () => ({ warn: (...args: unknown[]) => void m.warned.push(args) }),
}));
vi.mock("../../lib/internal-call.js", () => ({ serviceCallsConfigured: () => true, runtimeAuthHeaders: () => ({}) }));
vi.mock("../../lib/safe-fetch.js", () => ({
  internalFetch: async (_url: string, init: { body: string }) => {
    m.sent.push(init.body);
    return new Response(JSON.stringify(m.failed ? { success: false, error: m.failed } : { success: true, content: m.content }), { status: m.status });
  },
}));

import { entityLlm } from "./entityLlmClient.js";

const ask = () =>
  entityLlm.completeJson({ system: "s", user: "u", schemaName: "types", schema: { type: "object", required: ["types"], properties: { types: { type: "array" } } } } as never);

describe("entityLlm.completeJson", () => {
  beforeEach(() => { m.warned.length = 0; m.sent.length = 0; m.status = 200; m.failed = ""; });

  it.each([
    ["an answer that isn't JSON", "Falcon is the project's name", /not JSON \(28 chars\)/, "Response was not valid JSON: Falcon"],
    ["an answer outside the schema", '{"Falcon":1}', /schema error\(s\)/, "missing required property"],
  ])("names %s by its kind, and tells only the model what was wrong", async (_name, content, problem, reason) => {
    m.content = content;
    const error = await ask().then(() => "", (err: Error) => err.message);
    expect(error).toMatch(problem);
    expect(JSON.stringify(m.warned)).toMatch(problem);
    expect(error + JSON.stringify(m.warned)).not.toContain("Falcon");
    expect(m.sent[1]).toContain("did not match the required schema");
    expect(m.sent[1]).toContain(reason);
  });

  it.each([["LiteLLM error: 429", "429"], ["LITELLM_API_KEY not set on claw", "LITELLM_API_KEY not set on claw"], ["Falcon failed", "41 chars"]])("gives a refused call as its status and the code it names: %s", async (failed, code) => {
    m.status = 502;
    m.failed = failed;
    await expect(ask()).rejects.toThrow(new Error(`claw entity-llm 502: ${code}`));
  });

  it("gives an answer without content as the code it names", async () => {
    m.failed = "Falcon has no route";
    await expect(ask()).rejects.toThrow("claw entity-llm returned no content: 19 chars");
  });
});
