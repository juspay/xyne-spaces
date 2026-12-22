import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const key = vi.hoisted(() => ({ value: null as Buffer | null }));
vi.mock("../config.js", () => ({
  CONFIG: {
    get actionSigningKey() {
      return (key.value ??= randomBytes(32));
    },
  },
}));

const { cardSealed, hasCardSignature, sealCard } = await import("./card-signing.js");

const retry = { actionType: "capacity-retry", retryToken: "tok", userId: "user-a", agentSlug: "bot", channelId: "ch", conversationId: "conv" };

describe("card signing", () => {
  it("accepts the card as signed, whatever else Spaces adds or reorders", () => {
    const { data } = sealCard({ data: retry });
    expect(cardSealed(data!)).toBe(true);
    expect(cardSealed({ phase: "pending", ...data, provider: "x" })).toBe(true);
  });

  it("refuses any signed field changed, added or dropped, and a missing signature", () => {
    const { data } = sealCard({ data: retry });
    for (const edit of [{ retryToken: "other" }, { userId: "user-b" }, { channelId: "elsewhere" }, { spacesAppId: "app" }]) {
      expect(cardSealed({ ...data, ...edit }), JSON.stringify(edit)).toBe(false);
    }
    const { conversationId: _dropped, ...rest } = data!;
    expect(cardSealed(rest)).toBe(false);
    expect(cardSealed(retry)).toBe(false);
    expect(cardSealed({ ...data, actionType: "schedule-approval" })).toBe(false);
  });

  it("gives each sealed card its own signature, and refuses a changed nonce", () => {
    const a: Record<string, unknown> = sealCard({ data: retry }).data!;
    const b: Record<string, unknown> = sealCard({ data: retry }).data!;
    expect(a["cardSignature"]).not.toBe(b["cardSignature"]);
    expect(cardSealed({ ...a, cardNonce: b["cardNonce"] })).toBe(false);
    expect(hasCardSignature(a)).toBe(true);
    expect(hasCardSignature(retry)).toBe(false);
  });

  it("signs only the card types it knows", () => {
    expect(() => sealCard({ data: { actionType: "write" } })).toThrow();
    expect(cardSealed({ actionType: "write", cardSignature: "x" })).toBe(false);
  });
});
