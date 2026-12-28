import { describe, expect, it } from "vitest";
import { internalRunPayloadSchema } from "../src/routes/schema/run.js";
import { executeRunFromPayload } from "../src/run-execution.js";
import { isSessionOf } from "../src/safe-id.js";

const uuid = "6f1c2b9a-1111-4222-8333-444455556666";
const own = ["chat-1", "chat-1__branch__cmrxqlmnj16r79h08f92j9q6f", `chat-1__build__${uuid}`, "chat-1-eval-6f1c2b9a-claude", "chat-1-eval-6f1c2b9a-litellm-all_jev_compaction"];
const others = ["", "chat-2", "chat-10", "chat-1_helper", "chat-2__branch__m1", "chat-1__branch__", "chat-1__branch__m1__branch__m2", "chat-1__branch__../chat-2", "chat-1-eval-a/../../chat-2", "chat-1__branch__m1\n"];

describe("a run's session", () => {
  it("is its conversation's own: the chat's, a branch's, a build's or an eval arm's", () => {
    for (const session of own) expect(isSessionOf("chat-1", session), session).toBe(true);
    for (const session of others) expect(isSessionOf("chat-1", session), session).toBe(false);
    expect(isSessionOf(undefined, "chat-1")).toBe(false);
  });

  it("is checked on /run", () => {
    const run = { userId: "u1", task: "t", sessionId: "s1", sessionToken: "tok", conversationId: "chat-1" };
    const accepted = (over: object) => internalRunPayloadSchema.safeParse({ ...run, ...over }).success;
    expect(accepted({})).toBe(true);
    for (const session of own) expect(accepted({ piSessionConversationId: session }), session).toBe(true);
    for (const session of others) expect(accepted({ piSessionConversationId: session }), session).toBe(false);
    expect(accepted({ conversationId: undefined, piSessionConversationId: "chat-1" })).toBe(false);
  });

  it("is checked on a queued run", async () => {
    const run = { userId: "u1", task: "t", sessionId: "s1", sessionToken: "tok", conversationId: "chat-1", piSessionConversationId: "chat-2" };
    expect(await executeRunFromPayload(run as never)).toBe("failed");
  });
});
