import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// The code these pin moved to surfaces/spaces/mention-dispatch.ts in the
// XYNE-67486 pure-move split; the assertions are unchanged. Note that the two
// `not.toMatch` pins below pass vacuously against the wrong file, so this path
// matters more than it looks.
const webhookSrc = readFileSync(resolve(here, "../surfaces/spaces/mention-dispatch.ts"), "utf8");

// Regression pins for the two places a Spaces run used to take its identity
// from something that is not evidence of identity.
//
// handleWebhook and the queue drains are not reachable from a unit test — they
// live inside a 6,754-line module with no seam — so these assert on the source,
// the same way webhook-twin-slot-release.test.ts pins its own regression. They
// prove the shape is right, not that the path behaves; a behavioural test needs
// the webhook.ts split, which is tracked separately.

describe("an unresolved Spaces mention never becomes a user id", () => {
  it("does not fall back to the raw Spaces id", () => {
    // The bug shape: `?? allMentionedIds[0]!` made the Spaces string the run's
    // userId when the lookup found no Claw identity. That id owns nothing, and
    // it was then written into the queue and the run row as though it did.
    expect(webhookSrc).not.toMatch(/\?\?\s*allMentionedIds\[0\]/);
  });

  it("refuses the dispatch when the mention does not resolve", () => {
    expect(webhookSrc).toContain("refusing USER_MENTIONED: no Claw identity for Spaces user");
  });

  it("tells the user instead of failing silently", () => {
    // The webhook acknowledged before this point, so a bare `return` would read
    // as the agent ignoring the mention.
    const refusal = webhookSrc.slice(
      webhookSrc.indexOf("refusing USER_MENTIONED"),
      webhookSrc.indexOf("targetUserId = resolvedMentioned"),
    );
    expect(refusal).toContain("postAgentMessage");
    expect(refusal).toContain("not set up in Claw yet");
  });

  it("still runs as the sender when the event is not a user mention", () => {
    expect(webhookSrc).toContain("let targetUserId = clawSenderId;");
  });
});

describe("the twin drain takes identity from the queue record, not its payload", () => {
  it("does not read userId out of the stored dispatch payload", () => {
    // The bug shape: `dispatch["userId"]` let whatever wrote the blob into Redis
    // decide who the run acts as.
    expect(webhookSrc).not.toMatch(/dispatch\["userId"\]/);
  });

  it("uses the queue record's own user field", () => {
    expect(webhookSrc).toContain("const body = await runFor(dispatch, { userId: msg.userId });");
  });

  it("overrides any identity the payload still carries", () => {
    const drain = webhookSrc.slice(
      webhookSrc.indexOf("async function redispatchStoredQueuedMessage"),
      webhookSrc.indexOf("const body = await runFor(dispatch, { userId: msg.userId });"),
    );
    expect(drain).toContain("userId: msg.userId,");
  });

  it("refuses a queue record with no user rather than dispatching as nobody", () => {
    expect(webhookSrc).toContain("queued twin redispatch has no user");
  });
});
