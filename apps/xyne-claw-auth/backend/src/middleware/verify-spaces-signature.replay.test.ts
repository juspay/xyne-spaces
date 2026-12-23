import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(here, "./verify-spaces-signature.ts"), "utf8");

// The replay set lives in Redis only (lib/claim-once.ts), shared across replicas; what each answer
// gives is tested in verify-spaces-signature.test.ts and lib/claim-once.test.ts.

describe("webhook signature replay guard", () => {
  it("stores a hash of the signature, never the raw HMAC", () => {
    expect(src).toContain('createHash("sha256").update(signature)');
    expect(src).toContain("spaces-sig-replay:");
  });

  it("exempts flow_action callbacks from replay dedup (owner-directed unblock)", () => {
    // Flow-action signatures are intentionally stable and are protected against
    // double-execution downstream (per-action HMAC + atomic card consume), so a
    // re-clicked/retried approval must not be replay-rejected as a duplicate.
    const guard = src.slice(src.indexOf("const isFlowAction"), src.indexOf("next();"));
    expect(guard).toContain('req.headers["x-xyne-event"] === "flow_action"');
    expect(guard).toContain("if (!isFlowAction)");
  });

  it("runs the replay dedup for every caller but a flow action (no claw-auth re-verification hop)", () => {
    const guard = src.slice(src.indexOf("const isFlowAction"), src.indexOf("next();"));
    expect(src).not.toContain("isInternalReverify");
    expect(guard).toContain("claimSignature");
  });

  it("keeps the TTL aligned with the timestamp skew window", () => {
    // The replay set only needs to cover the window in which a stale timestamp
    // would still pass; a shorter TTL reopens replays early, a longer one just
    // wastes memory. Deriving one from the other keeps them locked together.
    expect(src).toContain("const SEEN_SIGNATURE_TTL_MS = 2 * MAX_TIMESTAMP_SKEW_MS");
    expect(src).toContain("Math.ceil(SEEN_SIGNATURE_TTL_MS / 1000)");
  });
});
