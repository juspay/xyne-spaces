import { describe, expect, it, vi, beforeEach } from "vitest";

const created = vi.fn();
const executeApprovedWrite = vi.fn();
const enqueueOutbound = vi.fn();

vi.mock("../../repositories/index.js", () => ({ chatMessageRepository: { create: created } }));
vi.mock("../../lib/approved-write.js", () => ({ executeApprovedWrite }));
// The transcript note is held text: sealed for the card's person before it is stored.
vi.mock("../../lib/data-plane.js", () => ({
  heldOwnerOfRun: async (row: { orgId: string; userId: string }) => ({ orgId: row.orgId, userId: row.userId }),
  sealHeld: async (_owner: unknown, texts: string[], reason: string) => texts.map((t) => `sealed:${reason}(${t})`),
}));
vi.mock("./delivery.js", () => ({ enqueueOutbound }));
vi.mock("./identity.js", () => ({ resolveIdentity: async () => null }));
vi.mock("./cards.js", () => ({ newCardToken: () => "t", parkOptions: vi.fn() }));
const getSpacesPostTarget = vi.fn();
const resolveAgentSpacesAuth = vi.fn(async () => ({ agentToken: "at", workspaceId: "ws", principalId: "p1" }));
const agentSpacesAuthContext = (a: { agentToken: string; workspaceId: string }) => ({ agentToken: a.agentToken, workspaceId: a.workspaceId });
vi.mock("../../lib/spaces-post-target.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/spaces-post-target.js")>()),
  getSpacesPostTarget,
}));
vi.mock("../spaces/user-auth.js", () => ({ resolveAgentSpacesAuth, agentSpacesAuthContext }));

const { redeemApproval, enqueueApprovalCards, describeWriteAction, summarizeApprovedWrite } = await import(
  "./approvals.js"
);

/** What spaces-create-ticket actually answers with, citation token and all. */
const CREATE_TICKET_RESULT = [
  "[clf-__TOOL_CALL_ID__#1] Ticket created:",
  "xyneId: PROG-412",
  "ID: cmu55sxju08ue13dwgyv32bsm",
  "Status: TODO",
  "Priority: MEDIUM",
  "ConversationID: cmu9z1k4t000108l3f2abcdef",
].join("\n");

const account = { id: "acc", orgId: "org1", surfaceId: "whatsapp", accountKey: "acct_1" } as never;
const base = {
  chatId: "chat",
  senderId: "919",
  userId: "u1",
  conversationId: "whatsapp-acct_1-assistant-chat",
  agentSlug: "assistant",
};

describe("redeemApproval", () => {
  beforeEach(() => {
    created.mockReset();
    executeApprovedWrite.mockReset();
    enqueueOutbound.mockReset();
  });

  it("records the approval so the next turn knows it happened", async () => {
    executeApprovedWrite.mockResolvedValue({ ok: true, message: "Created ticket ENG-42" });
    await redeemApproval({
      account,
      option: { ...base, action: { kind: "approve-write", label: "spaces-create-ticket" }, write: {} as never },
      senderId: base.senderId,
      chatId: base.chatId,
    });
    expect(created).toHaveBeenCalledTimes(2);
    expect(created.mock.calls[0]?.[0]).toMatchObject({
      conversationId: base.conversationId,
      orgId: "org1",
      role: "user",
      content: "sealed:held(Approved: spaces-create-ticket)",
    });
    expect(created.mock.calls[1]?.[0]).toMatchObject({ role: "assistant", content: "sealed:held(Created ticket ENG-42)" });
  });

  it("records a decline too", async () => {
    await redeemApproval({
      account,
      option: { ...base, action: { kind: "decline-write", label: "spaces-create-ticket" } },
      senderId: base.senderId,
      chatId: base.chatId,
    });
    expect(created.mock.calls[0]?.[0]).toMatchObject({ content: "sealed:held(Declined: spaces-create-ticket)" });
    expect(executeApprovedWrite).not.toHaveBeenCalled();
  });

  it("still replies when the history write fails", async () => {
    executeApprovedWrite.mockResolvedValue({ ok: true, message: "Created ticket ENG-43" });
    created.mockRejectedValue(new Error("db down"));
    await redeemApproval({
      account,
      option: { ...base, action: { kind: "approve-write", label: "spaces-create-ticket" }, write: {} as never },
      senderId: base.senderId,
      chatId: base.chatId,
    });
    expect(enqueueOutbound).toHaveBeenCalledWith("acc", expect.objectContaining({ text: "Created ticket ENG-43" }));
  });

  it("skips the record when the run had no conversation", async () => {
    executeApprovedWrite.mockResolvedValue({ ok: true, message: "done" });
    const { conversationId: _drop, ...noConversation } = base;
    await redeemApproval({
      account,
      option: { ...noConversation, action: { kind: "approve-write", label: "x" }, write: {} as never },
      senderId: base.senderId,
      chatId: base.chatId,
    });
    expect(created).not.toHaveBeenCalled();
  });
});

describe("user-send-message approval card", () => {
  const signed = (params: Record<string, unknown>) => ({
    serverType: "xyne-spaces",
    tool: "user-send-message",
    userId: "u1",
    signature: "sig",
    params,
  });
  const target = { channel: "whatsapp-cloud", connectedSurfaceId: "acc", accountKey: "k", chatId: "chat", senderId: "919", isGroup: false } as never;

  beforeEach(() => {
    enqueueOutbound.mockReset();
    getSpacesPostTarget.mockReset();
  });

  it("names the channel instead of its id", async () => {
    getSpacesPostTarget.mockResolvedValue({ channelName: "general" });
    await enqueueApprovalCards({
      target,
      userId: "u1",
      clawAgentId: "agent-1",
      workspaceId: "ws",
      pendingActions: [signed({ channelId: "cmi345s9b07pmk5k4en17sbuy", content: "Go <b>try</b> it" })],
    });
    const card = enqueueOutbound.mock.calls[0]?.[1].card;
    expect(card.body).toBe('Send this message as you to *#general*:\n\n"Go *try* it"');
    expect(getSpacesPostTarget).toHaveBeenCalledWith({ channelId: "cmi345s9b07pmk5k4en17sbuy" }, { agentToken: "at", workspaceId: "ws" }, "u1");
    expect(resolveAgentSpacesAuth).toHaveBeenCalledWith({ clawAgentId: "agent-1", userId: "u1", workspaceId: "ws", caller: "write-action" });
  });

  it("shows which thread a reply lands in: channel, author and the post it answers", () => {
    const body = describeWriteAction("user-send-message", { conversationId: "eed03881", content: "Adding to this 🚀" }, {
      channelName: "general",
      thread: { author: "Samit Barai", html: '<p class="m-0">Build agents for your team.<br>Enable your team to do <i>deep</i> work.</p>' },
    });
    expect(body).toBe(
      'Reply as you in the thread in *#general* started by *Samit Barai*:\n> Build agents for your team. Enable your team to do _deep_ work.\n\nYour reply:\n\n"Adding to this 🚀"',
    );
  });

  it("falls back to ids when the Spaces DB has nothing", () => {
    expect(describeWriteAction("user-send-message", { channelId: "ch1", content: "hi" }, null)).toBe('Send this message as you to a Spaces channel (channelId ch1):\n\n"hi"');
    expect(describeWriteAction("user-send-message", { conversationId: "c1", content: "hi" }, null)).toBe('Reply as you in an existing thread (conversationId c1):\n\n"hi"');
  });
});

describe("approval card shows names, and an id where there is no name", () => {
  it("names the other person in a direct message", () => {
    expect(
      describeWriteAction("user-send-message", { channelId: "dm-1", content: "ping" }, { channelName: null, directMessage: { with: ["Venkatesan S"] } }),
    ).toBe('Send this message as you in a direct message to *Venkatesan S*:\n\n"ping"');
    expect(
      describeWriteAction("user-send-message", { channelId: "dm-1", content: "ping" }, { channelName: null, directMessage: { with: [] } }),
    ).toBe('Send this message as you in a direct message (channelId dm-1):\n\n"ping"');
  });

  it("does not print a DM name that is just member ids", () => {
    expect(
      describeWriteAction("user-send-message", { channelId: "dm-1", content: "ping" }, { channelName: "cmgjlq6rb003o3uq3p6siynu8,i2okgxo3r0px2trepfsq6f9b" }),
    ).toBe('Send this message as you to a Spaces channel (channelId dm-1):\n\n"ping"');
  });

  it("shows mention shorthand in the message as written", () => {
    const body = describeWriteAction(
      "user-send-message",
      { channelId: "ch1", content: "cc @xyne-Doctor[cmnnn2zdk1lmoma4flzkwh4k1] and @spaces[group:grp_xynespaces00000:xyne-spaces]" },
      { channelName: "general" },
    );
    expect(body).toBe('Send this message as you to *#general*:\n\n"cc @xyne-Doctor[cmnnn2zdk1lmoma4flzkwh4k1] and @spaces[group:grp_xynespaces00000:xyne-spaces]"');
  });

  it("names a thread inside a direct message without ids", () => {
    const body = describeWriteAction("user-send-message", { conversationId: "c1", content: "ok" }, {
      channelName: null,
      directMessage: { with: ["Mohan Kumar Mishra"] },
      thread: { author: "Mohan Kumar Mishra", html: "<p>can you check @Aryan[cmgjk11yl001w3uq33fj18ng7]</p>" },
    });
    expect(body).toBe(
      'Reply as you in the thread in your direct message with *Mohan Kumar Mishra* started by *Mohan Kumar Mishra*:\n> can you check @Aryan\n\nYour reply:\n\n"ok"',
    );
  });
});

describe("text with markup in it", () => {
  it("keeps every link's address and any text that only looks like a tag", () => {
    const body = (content: string) => describeWriteAction("user-send-message", { channelId: "c", content });
    expect(body('<p>See <a href="https://a.example/x">the <b>portal</b></a></p>')).toContain('"See the *portal* (https://a.example/x)"');
    expect(body("<https://a.example/x|here> pay if x <5000 to 991 and y> 3")).toContain("<https://a.example/x|here> pay if x <5000 to 991 and y> 3");
    for (const tag of ['<a title=">" href="https://a.example/x">', '<a data-href="https://b.example" href="https://a.example/x">', "<a href=https://a.example/x>"]) {
      expect(body(`${tag}x</a>`)).toContain("https://a.example/x");
    }
    expect(describeWriteAction("spaces-send-ticket-email", { to: ["a@b.example"], body: "Hi <span we refund 5000> thanks" })).toContain("<span we refund 5000>");
    expect(describeWriteAction("x.tool", { a: "y".repeat(200) })).toContain("(80 more characters)");
    expect(body('<p title="@channel">Thanks</p>')).toContain('<p title="@channel">Thanks');
    expect(body('<a href="https://a.example/x" title="@channel">doc</a>')).toContain('title="@channel"');
    expect(body('<a href="mailto:a@b.example">Asha</a>')).toContain('"Asha (mailto:a@b.example)"');
    expect(body('<span data-user-id="u1" data-username="Asha">hi</span>')).toContain('data-user-id="u1"');
    expect(body(`&${"amp;".repeat(100_000)}lt;`)).toContain('"‹"');
    expect(body("\u200b".repeat(60) + "w".repeat(9_000))).toMatch(/\(shortened for this card: 8\d{3} more characters/);
    expect(body("LGTM\u{e0041}")).toContain("LGTM\\u{e0041}");
  });
});

describe("generic write card", () => {
  it("shows list parameters so the person can see what changes", () => {
    expect(
      describeWriteAction("google-gmail-modify-labels", {
        messageIds: ["18f2a", "18f2b"],
        addLabelIds: ["STARRED"],
        removeLabelIds: [],
        options: { dryRun: false },
      }),
    ).toBe('Run *google-gmail-modify-labels*\n\nmessageIds: 18f2a, 18f2b\naddLabelIds: STARRED\nremoveLabelIds: (empty)\noptions: {"dryRun":false}');
  });

  it("names every change to a ticket and a call, and counts what doesn't fit", () => {
    const update = describeWriteAction("spaces-update-ticket", { ticketId: "T-1", title: "New", status: "DONE", assigneeId: "u-2" });
    for (const part of ["T-1", "title: New", "status: DONE", "assigneeId: u-2"]) expect(update).toContain(part);
    expect(describeWriteAction("spaces-schedule-call", { title: "Sync", participantIds: ["u-1"] })).toContain("participantIds: u-1");
    const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, "v".repeat(100)]));
    expect(describeWriteAction("spaces-create-bulk-tickets", { tickets: [{ title: "A", assignedTo: "u-1" }], channelId: "c-1" })).toBe("Create 1 ticket(s):\nchannelId: c-1\n1. A (also sets assignedTo)");
    expect(describeWriteAction("spaces-send-ticket-email", { ticketId: "T-9", to: ["a@b.example"], body: "x" })).toContain("ticketId: T-9");
    const wide = describeWriteAction("spaces-create-ticket", { title: "T", dynamicFields: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, "v".repeat(100)])) });
    expect(wide.length).toBeLessThanOrEqual(1024);
    expect(wide).toMatch(/\d+ more characters are not shown\)$/);
    expect(describeWriteAction("x.tool", many)).toMatch(/…and \d+ more not shown$/);
    expect(describeWriteAction("user-send-message", { channelId: "c", content: "a".repeat(700) })).toContain("100 more characters are not shown");
  });
});

describe("the reply after an approved write", () => {
  beforeEach(() => {
    created.mockReset();
    executeApprovedWrite.mockReset();
    enqueueOutbound.mockReset();
  });

  it("names the ticket it just created instead of the tool that ran", async () => {
    executeApprovedWrite.mockResolvedValue({
      ok: true,
      message: "Done — spaces-create-ticket ran.",
      resultText: CREATE_TICKET_RESULT,
    });
    await redeemApproval({
      account,
      option: {
        ...base,
        action: { kind: "approve-write", label: "spaces-create-ticket" },
        write: {
          serverType: "xyne-spaces",
          tool: "spaces-create-ticket",
          params: { title: "Settlement mismatch", dynamicFields: { MID: "merchant_1234" } },
          userId: "u1",
          signature: "sig",
        } as never,
      },
      senderId: base.senderId,
      chatId: base.chatId,
    });
    const sent = enqueueOutbound.mock.calls[0]?.[1] as { text: string };
    expect(sent.text).toContain("PROG-412");
    expect(sent.text).toContain("Settlement mismatch");
    expect(sent.text).toContain("MID: merchant_1234");
    expect(sent.text).not.toContain("clf-");
  });

  it("leaves the agent the ids, so a follow-up can act on the new ticket", async () => {
    executeApprovedWrite.mockResolvedValue({
      ok: true,
      message: "Done — spaces-create-ticket ran.",
      resultText: CREATE_TICKET_RESULT,
    });
    await redeemApproval({
      account,
      option: {
        ...base,
        action: { kind: "approve-write", label: "spaces-create-ticket" },
        write: { tool: "spaces-create-ticket", params: { title: "T" } } as never,
      },
      senderId: base.senderId,
      chatId: base.chatId,
    });
    const recorded = created.mock.calls[1]?.[0] as { content: string };
    expect(recorded.content).toContain("cmu9z1k4t000108l3f2abcdef");
    expect(recorded.content).toContain("cmu55sxju08ue13dwgyv32bsm");
  });

  it("offers the email step when the ticket is on an email desk", () => {
    const summary = summarizeApprovedWrite(
      "spaces-create-ticket",
      { title: "Settlement mismatch" },
      `${CREATE_TICKET_RESULT}\nEmail desk: yes — ask whether the customer should be emailed about this ticket.`,
    );
    expect(summary).toContain("PROG-412");
    expect(summary).toContain("email address");
  });

  it("does not offer an email on a board ticket, which has no mailbox", () => {
    const summary = summarizeApprovedWrite("spaces-create-ticket", { title: "T" }, CREATE_TICKET_RESULT);
    expect(summary).toContain("PROG-412");
    expect(summary).not.toContain("email address");
  });

  it("falls back to the generic line for a tool with nothing to quote", () => {
    expect(summarizeApprovedWrite("spaces-schedule-call", {}, "Call scheduled.")).toBeNull();
    expect(summarizeApprovedWrite("spaces-create-ticket", {}, "")).toBeNull();
  });
});

describe("create-ticket card", () => {
  it("shows the custom fields being written, not just the title", () => {
    expect(
      describeWriteAction("spaces-create-ticket", {
        title: "Settlement mismatch",
        description: "Merchant reports a gap",
        dynamicFields: { MID: "merchant_1234", Severity: "P2" },
      }),
    ).toBe(
      "Create the ticket *Settlement mismatch*\n\nMerchant reports a gap\n\nMID: merchant_1234\nSeverity: P2",
    );
  });

  it("is unchanged when the board has no custom fields", () => {
    expect(
      describeWriteAction("spaces-create-ticket", { title: "T", description: "D" }),
    ).toBe("Create the ticket *T*\n\nD");
  });
});

describe("send-email card", () => {
  // Every recipient has to be visible: approving a send means approving who
  // receives it, and bcc was previously forwarded but never rendered.
  it("shows to, cc AND bcc", () => {
    const body = describeWriteAction("spaces-send-ticket-email", {
      to: ["ops@merchant.com"],
      cc: ["finance@merchant.com"],
      bcc: ["audit@internal.com"],
      subject: "Settlement gap",
      body: "Hi there,\n\nWe are looking into it.",
    });
    expect(body).toContain("ops@merchant.com");
    expect(body).toContain("cc finance@merchant.com");
    expect(body).toContain("bcc audit@internal.com");
    expect(body).toContain("Subject: Settlement gap");
    expect(body).toContain("We are looking into it.");
  });

  it("says plainly when there is no recipient rather than looking empty", () => {
    expect(describeWriteAction("spaces-send-ticket-email", { body: "x" })).toContain("(nobody)");
  });

  // WhatsApp clips a card body at 1024 without a word, which used to drop the
  // end of the message AND the note saying it was shortened.
  it("stays under WhatsApp's body cap and still says what it left out", () => {
    const many = (prefix: string): string[] =>
      Array.from({ length: 30 }, (_, i) => `${prefix}${i}@a-rather-long-merchant-domain.com`);
    const body = describeWriteAction("spaces-send-ticket-email", {
      to: many("to"),
      cc: many("cc"),
      bcc: many("bcc"),
      subject: "S".repeat(400),
      body: "word ".repeat(600),
    });
    expect(body.length).toBeLessThanOrEqual(1024);
    expect(body).toMatch(/to0@.* \+\d+ more/);
    expect(body).toMatch(/cc cc0@.* \+\d+ more/);
    expect(body).toMatch(/bcc bcc0@.* \+\d+ more/);
    expect(body).toMatch(/\d+ more characters are sent/);
  });
});
