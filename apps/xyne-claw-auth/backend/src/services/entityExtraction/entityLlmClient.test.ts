import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ warned: [] as unknown[], sent: [] as string[], content: "" }));
vi.mock("../../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw" } }));
vi.mock("../../logger.js", () => ({
  createTraceId: () => "trace",
  createLogger: () => ({ warn: (...args: unknown[]) => void m.warned.push(args) }),
}));
vi.mock("../../lib/internal-call.js", () => ({ serviceCallsConfigured: () => true, runtimeAuthHeaders: () => ({}) }));
vi.mock("../../lib/safe-fetch.js", () => ({
  internalFetch: async (_url: string, init: { body: string }) => {
    m.sent.push(init.body);
    return new Response(JSON.stringify({ success: true, content: m.content }));
  },
}));

import { entityLlm } from "./entityLlmClient.js";

const ask = () =>
  entityLlm.completeJson({ system: "s", user: "u", schemaName: "types", schema: { type: "object", required: ["types"], properties: { types: { type: "array" } } } } as never);

describe("entityLlm.completeJson", () => {
  beforeEach(() => { m.warned.length = 0; m.sent.length = 0; });

  it.each([
    ["an answer that isn't JSON", "Falcon is the project's name", /not JSON \(28 chars\)/],
    ["an answer outside the schema", '{"Falcon":1}', /schema error\(s\)/],
  ])("names %s by its kind, and tells only the model what was wrong", async (_name, content, problem) => {
    m.content = content;
    const error = await ask().then(() => "", (err: Error) => err.message);
    expect(error).toMatch(problem);
    expect(JSON.stringify(m.warned)).toMatch(problem);
    expect(error + JSON.stringify(m.warned)).not.toContain("Falcon");
    expect(m.sent[1]).toContain("did not match the required schema");
  });
});
