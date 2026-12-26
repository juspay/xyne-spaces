import { describe, expect, it } from "vitest";
import { buildWriteResultFlow } from "xyne-claw-shared";

// Real HMAC round-trips (routes/mcp.ts signing), so the subagent binding is
// checked against the same keys and canonical payload production uses.
const { signAction, verifyActionSignature, writeActionPayload } = await import("../routes/mcp.js");
const { buildWriteApprovalCardFlow, formatActionDescription, mintWriteCardAction, readPendingWriteAction, writeCardBinding } = await import("./write-card-render.js");

const base = {
  serverType: "juspay-dashboard-stream",
  tool: "create_payout_order",
  params: { amount: 1, customerId: "c1" },
  userId: "user-1",
};
const identity = { agentSlug: "ny-payments", spacesAppId: "" };

/** A pending action as /mcp/call returns it, round-tripped through JSON. */
function pending(
  subagentId?: string,
  over: { serverType?: string; tool?: string; params?: Record<string, unknown> } = {},
): unknown {
  const core = writeActionPayload({ ...base, ...over, subagentId });
  return JSON.parse(JSON.stringify({ ...core, signature: signAction(core) }));
}

describe("write action signing — subagent binding", () => {
  it("keeps the four-field payload for a write no subagent decided", () => {
    const action = readPendingWriteAction(pending())!;

    expect(Object.keys(writeActionPayload(action)).sort()).toEqual(["params", "serverType", "tool", "userId"]);
    expect(verifyActionSignature({ ...base }, action.signature)).toBe(true);
  });

  it("binds the subagent: dropping it or swapping it fails verification", () => {
    const action = readPendingWriteAction(pending("sub-a"))!;

    expect(verifyActionSignature(writeActionPayload(action), action.signature)).toBe(true);
    expect(verifyActionSignature({ ...base }, action.signature)).toBe(false);
    expect(verifyActionSignature(writeActionPayload({ ...action, subagentId: "sub-b" }), action.signature)).toBe(false);
  });
});

describe("mintWriteCardAction — carries the subagent onto the approval card", () => {
  it("signs the subagent into the card and puts it in the card data flow-action reads", async () => {
    const action = readPendingWriteAction(pending("sub-a"))!;
    expect(action.subagentId).toBe("sub-a");

    const card = await mintWriteCardAction(action, identity);

    expect(card.subagentId).toBe("sub-a");
    const binding = writeCardBinding({ ...identity, cardId: card.cardId });
    expect(verifyActionSignature({ ...writeActionPayload(card), ...binding }, card.signature)).toBe(true);
    expect(verifyActionSignature({ ...base, ...binding }, card.signature)).toBe(false);
    expect((await buildWriteApprovalCardFlow(card, ["Create payout"], null)).flow.data?.["subagentId"]).toBe("sub-a");
  });

  it("signs each card's own id and the thread it is posted in", async () => {
    const action = readPendingWriteAction(pending())!;
    const card = await mintWriteCardAction(action, { ...identity, channelId: "ch-1", conversationId: "conv-1" });
    const signed = (over: object) => verifyActionSignature({ ...writeActionPayload(card), ...writeCardBinding({ ...identity, ...card, ...over }) }, card.signature);

    expect(signed({})).toBe(true);
    expect(signed({ conversationId: "conv-2" })).toBe(false);
    expect(signed({ cardId: undefined })).toBe(false);
    expect((await mintWriteCardAction(action, identity)).cardId).not.toBe(card.cardId);
  });

  it("keeps it on the ticket proposal card too", async () => {
    const action = readPendingWriteAction(
      pending("sub-a", { serverType: "xyne-spaces", tool: "spaces-create-ticket", params: { title: "Refund" } }),
    )!;

    const { flow, usedRichCard } = await buildWriteApprovalCardFlow(await mintWriteCardAction(action, identity), ["Create ticket"], null);

    expect(usedRichCard).toBe(true);
    expect(flow.data?.["subagentId"]).toBe("sub-a");
  });

  it("refuses a pending action whose subagent was swapped after signing", async () => {
    const swapped = readPendingWriteAction({ ...(pending("sub-a") as object), subagentId: "sub-b" })!;

    await expect(mintWriteCardAction(swapped, identity)).rejects.toThrow(/signature/);
  });

  it("leaves cards for ordinary writes exactly as before", async () => {
    const card = await mintWriteCardAction(readPendingWriteAction(pending())!, identity);

    expect("subagentId" in card).toBe(false);
    expect(Object.keys((await buildWriteApprovalCardFlow(card, ["Create payout"], null)).flow.data ?? {})).not.toContain("subagentId");
  });
});

describe("buildWriteResultFlow — retry re-submits the signed subagent", () => {
  it("puts the subagent on the retry card's data", () => {
    const flow = buildWriteResultFlow({
      tool: base.tool,
      ok: false,
      heading: "failed",
      details: [],
      retry: { serverType: base.serverType, params: base.params, userId: base.userId, signature: "sig", agentSlug: "ny-payments", subagentId: "sub-a" },
    });

    expect(flow.data?.["subagentId"]).toBe("sub-a");
  });
});

describe("formatActionDescription", () => {
  const text = (...args: Parameters<typeof formatActionDescription>) => formatActionDescription(...args).map((p) => (typeof p === "string" ? p : p.code)).join("\n");

  it("shows every argument, whatever the tool", () => {
    const params = { title: "T", body: "b ``` c\nd", nested: { deep: true }, list: ["a", "b"], flag: false, none: null };
    for (const tool of ["x.tool", "user-send-message", "spaces-create-ticket", "spaces-send-ticket-email", "spaces-schedule-call", "create-skill"]) {
      const shown = text(tool, params);
      for (const part of ["T", "b ``` c\nd", '"deep": true', "a, b", "false", "null"]) expect(shown, tool).toContain(part);
    }
  });

  it("names who a message goes to, and keeps an id that has no name", () => {
    const dm = text("user-send-message", { channelId: "c-1", content: "hi" }, { channelName: "usr-aaaaaaaa,usr-bbbbbbbb", postTarget: { channelName: null, directMessage: { with: ["Asha"] } } });
    expect(dm).toMatch(/a direct message with `Asha`[\s\S]*c-1/);
    const reply = text("user-send-message", { conversationId: "t-1", content: "hi" }, { postTarget: { channelName: "general", thread: { author: "Asha", html: "" } } });
    expect(reply).toMatch(/thread in `#general`, started by `Asha`[\s\S]*t-1/);
    expect(text("user-send-message", { channelId: "c-1", content: "hi" }, { channelName: "general" })).not.toContain("c-1");
  });

  it("shows a value as code: a short one inline, any other as a block of its own", () => {
    expect(formatActionDescription("x.tool", { note: "[a](https://b.example)", code: "a ``` b" })).toEqual([
      "**x.tool**",
      "**note:** `[a](https://b.example)`",
      "**code:** _7 characters, below_",
      { code: "a ``` b" },
    ]);
  });

  it("keeps mention tokens, edge spaces and deep values readable as text", () => {
    expect(formatActionDescription("x.tool", { note: "<broadcast:here:a>", pad: " b" })).toEqual([
      "**x.tool**",
      "**note:** `<\u200bbroadcast:here:a>`",
      "**pad:** _2 characters, below_",
      { code: " b" },
    ]);
    const deep = JSON.parse(`${"[".repeat(1_500)}1${"]".repeat(1_500)}`) as unknown;
    expect(text("x.tool", { deep })).toContain(`${"[".repeat(1_500)}1`);
  });

  it("puts the short values in the card's first text", async () => {
    const card = await mintWriteCardAction(readPendingWriteAction(pending())!, identity);
    const { flow } = await buildWriteApprovalCardFlow(card, formatActionDescription("x.tool", { a: "1", b: "2\n3", c: "4" }), null);
    const body = flow.components.find((c) => c.type === "card")?.children ?? [];
    expect(body.map((c) => c.props?.["content"])).toEqual(["*x.tool*\n*a:* `1`\n*b:* _3 characters, below_", "2\n3", "*c:* `4`"]);
  });

  it("shows a long value whole, and says how much of a very long one is not shown", () => {
    expect(text("user-send-message", { content: `${"a".repeat(5_000)} the end` })).toContain("the end");
    expect(text("x.tool", { blob: "y".repeat(20_010) })).toContain("…10 more characters not shown");
  });

  it("shows every ticket of a bulk call with its own arguments", () => {
    const tickets = Array.from({ length: 40 }, (_, i) => ({ title: `t${i}`, channelId: `ch-${i}` }));
    const shown = text("spaces-create-bulk-tickets", { tickets, defaultPriority: "HIGH" });
    expect(shown).toContain("**defaultPriority:** `HIGH`");
    expect(shown).toContain("title: t39\nchannelId: ch-39");
  });

  it("adds what the ticket card doesn't show itself", async () => {
    const action = readPendingWriteAction(pending(undefined, { serverType: "xyne-spaces", tool: "spaces-create-ticket", params: { title: "Refund", priority: "HIGH", eta: "2036-01-05", description: "Pay back", dynamicFields: { MID: "m1" } } }))!;
    const card = await mintWriteCardAction(action, identity);
    const { flow } = await buildWriteApprovalCardFlow(card, formatActionDescription(card.tool, card.params), null);
    const body = JSON.stringify(flow.components);
    expect(body).toContain("Pay back");
    expect(body).toContain("m1");
    expect(body).toContain("*ETA:* `2036-01-05`");
    expect(flow.components.at(-1)).toMatchObject({ type: "ticket", props: { title: "Refund", priority: "HIGH" } });
  });

  it("writes out characters that don't show, and names the ticket's channel", async () => {
    expect(text("x.tool", { a: "LGTM\u{e0041}", b: "x\r\ny" })).toMatch(/`LGTM\\u\{e0041\}`[\s\S]*x\ny/);
    const action = readPendingWriteAction(pending(undefined, { serverType: "xyne-spaces", tool: "spaces-create-ticket", params: { title: "Refund\u202e", channelId: "ch-1" } }))!;
    const { flow } = await buildWriteApprovalCardFlow(await mintWriteCardAction(action, identity), [], null, "payments");
    const body = JSON.stringify(flow.components);
    expect(body).toContain("#payments");
    expect(body).toContain("Refund\\\\u{202e}");
  });
});
