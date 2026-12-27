import { afterEach, describe, expect, it, vi } from "vitest";

const reply = vi.hoisted(() => ({ body: {} as unknown }));
vi.mock("../src/data-plane.js", () => ({ chatCompletionsEndpoint: () => ({ url: "http://data-plane/chat/completions", key: "ref" }) }));
vi.mock("../src/llm-usage.js", () => ({ recordChatCompletion: vi.fn() }));
vi.mock("../src/safe-fetch.js", () => ({ internalFetch: async () => new Response(JSON.stringify(reply.body)) }));

import { generateFollowUpSuggestions } from "../src/follow-up-generator.js";

describe("generateFollowUpSuggestions, on an answer it can't use", () => {
  afterEach(() => { reply.body = {}; });

  it("describes the answer by its shape and sizes", async () => {
    const args = JSON.stringify({ options: ["Compare the Falcon budget"] });
    const content = "The Falcon budget is 40 lakh.";
    reply.body = { choices: [{ finish_reason: "stop", message: { content, tool_calls: [{ function: { arguments: args } }] } }] };
    const result = await generateFollowUpSuggestions({ task: "budget?" });
    expect(result).toMatchObject({ source: "fallback", failureCode: "invalid_payload" });
    expect(result.failureMessage).toContain(`argumentsChars=${args.length}`);
    expect(result.failureMessage).toContain(`contentChars=${content.length}`);
    expect(result.failureMessage).not.toContain("Falcon");
  });
});
