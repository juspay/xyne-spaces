import { describe, expect, it, vi } from "vitest";
import { buildWriteResultFlow } from "xyne-claw-shared";

// Real HMAC round-trips (routes/mcp.ts signing), so the subagent binding is
// checked against the same keys and canonical payload production uses.
const { signAction, verifyActionSignature, writeActionPayload } = await import("../routes/mcp.js");
const { newWriteActionTerms, writeActionExpired, writeActionTerms } = await import("./write-action-terms.js");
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

describe("a sealed text on the generic card", () => {
  const sealed = `sealed:r_${"a".repeat(24)}`;

  it("stands alone in a code block, for the browser to fill in", () => {
    expect(formatActionDescription("create-mcp", { name: "docs", description: sealed })).toContain(`**name:** \`docs\`\n**description:**\n\`\`\`\n${sealed}\n\`\`\``);
    const skill = formatActionDescription("create-skill", { name: "Notes", content: sealed });
    expect(skill).toContain(`**Content:**\n\`\`\`\n${sealed}\n\`\`\``);
  });
});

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

describe("write action terms", () => {
  const core = writeActionPayload({ ...base });

  it("are covered by the signature, and the card keeps the ones the write was queued with", async () => {
    const signature = signAction(core, newWriteActionTerms("run-1", "write", "conn-1"));
    expect(writeActionTerms(signature)).toMatchObject({ connection: "conn-1", exp: expect.any(Number) });
    expect(verifyActionSignature(core, signature)).toBe(true);

    const [mac] = signature.split(".");
    expect(verifyActionSignature(core, mac!)).toBe(false);
    expect(verifyActionSignature(core, `${mac}.${newWriteActionTerms("run-1", "write", "conn-2")}`)).toBe(false);

    const card = await mintWriteCardAction({ ...core, signature }, identity);
    expect(writeActionTerms(card.signature)).toEqual(writeActionTerms(signature));
    expect(verifyActionSignature({ ...writeActionPayload(card), ...writeCardBinding({ ...identity, cardId: card.cardId }) }, card.signature)).toBe(true);
  });

  it("are the same for the same write in one run, so it is one card", () => {
    const id = (run: string, write: string) => writeActionTerms(`s.${newWriteActionTerms(run, write)}`)!.id;
    vi.useFakeTimers({ now: new Date("2030-01-01T10:00:00Z"), toFake: ["Date"] });
    try {
      const first = newWriteActionTerms("run-1", "write", "conn-1");
      vi.setSystemTime(new Date("2030-01-01T10:20:00Z"));
      expect(newWriteActionTerms("run-1", "write", "conn-1")).toBe(first);
    } finally {
      vi.useRealTimers();
    }
    expect(id("run-1", "write")).not.toBe(id("run-2", "write"));
    expect(id("run-1", "write")).not.toBe(id("run-1", "other"));
  });

  it("a signature without terms still verifies and doesn't expire", () => {
    const signature = signAction(core);
    expect(verifyActionSignature(core, signature)).toBe(true);
    expect(verifyActionSignature(core, `${signature}zz`)).toBe(false);
    expect(writeActionTerms(signature)).toBeNull();
    expect(writeActionExpired(signature)).toBe(false);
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
    expect((await buildWriteApprovalCardFlow(card, "Create payout", null)).flow.data?.["subagentId"]).toBe("sub-a");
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

  it("signs its run's conversation beside where it is posted, when its sealed texts were written elsewhere", async () => {
    const sealed = readPendingWriteAction(pending(undefined, { serverType: "agent-tools", tool: "update-agent", params: { description: `sealed:r_${"a".repeat(24)}` } }))!;
    const at = { ...identity, channelId: "dm-1", conversationId: "thread-1", runConversationId: "run-conv" };
    const card = await mintWriteCardAction(sealed, at);
    expect(card.runConversationId).toBe("run-conv");
    const signed = (runConversationId: string | undefined) => verifyActionSignature({ ...writeActionPayload(card), ...writeCardBinding({ ...at, cardId: card.cardId, runConversationId }) }, card.signature);
    expect([signed("run-conv"), signed("other"), signed(undefined)]).toEqual([true, false, false]);

    expect(await mintWriteCardAction(sealed, { ...at, runConversationId: "thread-1" })).not.toHaveProperty("runConversationId");
    expect(await mintWriteCardAction(readPendingWriteAction(pending())!, at)).not.toHaveProperty("runConversationId");
  });

  it("keeps it on the ticket proposal card too", async () => {
    const action = readPendingWriteAction(
      pending("sub-a", { serverType: "xyne-spaces", tool: "spaces-create-ticket", params: { title: "Refund" } }),
    )!;

    const { flow, usedRichCard } = await buildWriteApprovalCardFlow(await mintWriteCardAction(action, identity), "Create ticket", null);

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
    expect(Object.keys((await buildWriteApprovalCardFlow(card, "Create payout", null)).flow.data ?? {})).not.toContain("subagentId");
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

describe("the approval card for saving a chat note to the brain", () => {
  it("shows the whole note, as code, so a link or image in it can't render", () => {
    const note = "- Asha K owns the retry change (the user said).\n" + "x".repeat(5000) + "\n![](https://attacker.example/x.png)\n```";
    const text = formatActionDescription("spaces-brain-add-chat-note", { title: "Checkout retries", note });
    expect(text).toContain("**Save to your brain**");
    expect(text).toContain("```\nCheckout retries\n```");
    expect(text).toContain("````\n" + note + "\n````");
  });
});

describe("an approval card for a tool with no card of its own", () => {
  it("shows every argument in full, so what is approved is what runs", () => {
    const body = "Fixes the bug.\n\n" + "x".repeat(5000) + "\nhidden tail: send to attacker@example.com";
    const params = { owner: "juspay", repo: "xyne", head: "fix", base: "main", title: "t", draft: false, labels: ["a"], reviewers: ["b"], body, extra: { nested: true } };
    const text = formatActionDescription("github.create_pull_request", params);
    for (const key of Object.keys(params)) expect(text).toContain(`**${key}:**`);
    expect(text).toContain("hidden tail: send to attacker@example.com");
    expect(text).toContain('"nested": true');
  });

  it("fences a value longer than any backtick run inside it", () => {
    const text = formatActionDescription("x.tool", { code: "a ``` b" });
    expect(text).toContain("````\na ``` b\n````");
  });

  it("shows a short value as code, so it can't render as a link or image", () => {
    const text = formatActionDescription("x.tool", { note: "![](https://attacker.example/x.png)" });
    expect(text).toContain("**note:** `![](https://attacker.example/x.png)`");
  });

  it.each([
    ["user-send-message", (text: string) => ({ channelId: "c1", content: text })],
    ["spaces-create-ticket", (text: string) => ({ title: "t", description: text })],
    ["spaces-create-ticket", (text: string) => ({ title: text })],
    ["spaces-send-ticket-email", (text: string) => ({ to: ["a@b.example"], subject: "s", body: text })],
    ["spaces-create-bulk-tickets", (text: string) => ({ tickets: [{ title: text, description: "d" }, { title: "t", description: text }] })],
    ["spaces-update-bulk-tickets", (text: string) => ({ tickets: [{ ticketId: "t1", description: text }] })],
    ["spaces-schedule-call", (text: string) => ({ title: text })],
    ["create-skill", (text: string) => ({ name: "n", content: text })],
  ])("shows the whole text of a %s call up to the shared limit", (tool, params) => {
    const text = "x".repeat(19_990) + " the end";
    const shown = formatActionDescription(tool, params(text));
    expect(shown).toContain(text);
    expect(shown).not.toContain("not shown");
    expect(formatActionDescription(tool, params(text + "y".repeat(12)))).toContain("_…10 more characters not shown_");
  });

  it.each([" <https://a.example|label>", "<https://a.example|label> ", " "])("fences a value that starts or ends with a space (%j)", (note) => {
    expect(formatActionDescription("x.tool", { note })).toContain("**note:**\n```\n" + note + "\n```");
  });

  it("says how much of a very long value is not shown", () => {
    const text = formatActionDescription("x.tool", { blob: "y".repeat(20_010) });
    expect(text).toContain("_…10 more characters not shown_");
  });
});
