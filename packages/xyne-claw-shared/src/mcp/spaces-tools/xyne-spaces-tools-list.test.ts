import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConversationalFlow } from "@xyne/workflow-sdk/conversational-flow";

const mocks = vi.hoisted(() => ({
  spacesFetchBuffer: vi.fn(),
  spacesFetch: vi.fn(),
  search: vi.fn(),
  memorySearch: vi.fn(),
  appFetch: vi.fn(),
  spacesNow: vi.fn(() => 1_000),
}));

// The typed Spaces reads the tools make (../spaces-api/*).
const api = vi.hoisted(() => ({
  listClawAttachments: vi.fn(),
  listSpacesProjects: vi.fn(),
  listSpacesBoards: vi.fn(),
  listSpacesTickets: vi.fn(),
  resolveSpacesTicketRefs: vi.fn(),
  listChannels: vi.fn(),
  channelInfo: vi.fn(),
  listUsers: vi.fn(),
  getUsersByIds: vi.fn(),
  listMyActivity: vi.fn(),
  listMyScheduledMessages: vi.fn(),
  listClawCanvases: vi.fn(),
  listClawCalls: vi.fn(),
  listClawWorkflows: vi.fn(),
  listConversationEmails: vi.fn(),
}));

vi.mock("../xyne-spaces-client.js", () => mocks);
vi.mock("../spaces-api/messages.js", () => api);
vi.mock("../spaces-api/tickets.js", () => api);
vi.mock("../spaces-api/channels.js", () => api);
vi.mock("../spaces-api/users.js", () => api);
vi.mock("../spaces-api/canvases-calls.js", () => api);
vi.mock("../spaces-api/conversations.js", () => api);

process.env["ENCRYPTION_KEY"] ||= "00".repeat(32);
process.env["XYNE_CLAW_URL"] = "http://claw.local";
// Ticket links in the snapshot are built from the public Spaces URL.
process.env["PUBLIC_SPACES_URL"] = "http://localhost:3001";

async function loadTool(name: string) {
  const mod = await import("./xyne-spaces-tools.js");
  const tool = mod.tools.find((t) => t.name === name);
  if (!tool) throw new Error(`${name} tool not found`);
  return tool;
}

const ctx = { userId: "u1", authMode: "user" as const };

beforeEach(() => {
  vi.clearAllMocks();
  api.channelInfo.mockResolvedValue([]);
  api.getUsersByIds.mockResolvedValue([]);
  api.resolveSpacesTicketRefs.mockResolvedValue([]);
});

describe.each([
  ["spaces-projects", "listSpacesProjects", [], {}, "No projects found."],
  ["spaces-boards", "listSpacesBoards", [], {}, "No boards found."],
  ["spaces-channels", "listChannels", { channels: [], hasMore: false }, {}, "No channels found."],
  ["spaces-users", "listUsers", [], { nameOrEmail: "nobody" }, 'No users found matching "nobody".'],
  ["spaces-canvases", "listClawCanvases", [], {}, "No canvases found."],
  ["spaces-calls", "listClawCalls", { calls: [], users: [] }, {}, "No calls found."],
  ["spaces-tickets", "listSpacesTickets", { tickets: [], unresolved: [] }, {}, "No tickets found."],
  ["spaces-activity", "listMyActivity", [], {}, "No activity found."],
  ["spaces-emails", "listConversationEmails", [], { conversationId: "conv-none" }, "No emails found for conversation conv-none."],
  ["spaces-my-items", "listMyScheduledMessages", [], { type: "scheduled" }, "No scheduled messages."],
] as const)("%s", (name, fn, empty, args, message) => {
  it("returns a no-results message when empty", async () => {
    api[fn].mockResolvedValue(empty);
    const result = await (await loadTool(name)).handler({ ...args }, ctx);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe(message);
  });
});

describe("spaces-projects", () => {
  it("lists projects", async () => {
    api.listSpacesProjects.mockResolvedValue([
      {
        id: "proj-1",
        name: "Project Alpha",
        code: "ALPHA",
        description: "Core platform migration",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-05T00:00:00.000Z",
      },
      {
        id: "proj-2",
        name: "Project Beta",
        code: "BETA",
        description: null,
        createdAt: "2026-02-01T00:00:00.000Z",
        updatedAt: "2026-02-10T00:00:00.000Z",
      },
    ]);

    const tool = await loadTool("spaces-projects");
    const result = await tool.handler({ limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 project(s):

      [clf-__TOOL_CALL_ID__#1] Project Alpha [ALPHA]
        Core platform migration
        ID: proj-1
        Updated: 5/1/2026, 5:30:00 am

      [clf-__TOOL_CALL_ID__#2] Project Beta [BETA]
        ID: proj-2
        Updated: 10/2/2026, 5:30:00 am"
    `);
  });

});

describe("spaces-boards", () => {
  it("lists boards", async () => {
    api.listSpacesBoards.mockResolvedValue([
      {
        id: "board-1",
        name: "Sprint Board",
        description: "Active sprint tracking",
        projectId: "proj-1",
        projectName: "Project Alpha",
        updatedAt: "2026-03-01T00:00:00.000Z",
      },
      {
        id: "board-2",
        name: "Backlog",
        description: null,
        projectId: "proj-1",
        projectName: "Project Alpha",
        updatedAt: "2026-03-05T00:00:00.000Z",
      },
    ]);

    const tool = await loadTool("spaces-boards");
    const result = await tool.handler({ limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 board(s):

      Sprint Board
        Active sprint tracking
        Project: Project Alpha
        ID: board-1
        Updated: 1/3/2026, 5:30:00 am

      Backlog
        Project: Project Alpha
        ID: board-2
        Updated: 5/3/2026, 5:30:00 am"
    `);
  });

});

describe("spaces-channels", () => {
  it("lists channels", async () => {
    api.listChannels.mockResolvedValue({
      channels: [
        {
          id: "chan-1",
          name: "general",
          description: "Company-wide announcements",
          type: "DEFAULT",
          scopeType: "DEFAULT",
          visibility: "PUBLIC",
          projectId: "proj-1",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-10T00:00:00.000Z",
          lastActivityAt: "2026-01-15T00:00:00.000Z",
          createdBy: "user-1",
          creator: { name: "Asha Rao", email: "asha@example.com" },
          isArchived: false,
          memberCount: 2,
          latestConversationId: "conv-1",
        },
        {
          id: "chan-2",
          name: "eng-team",
          description: null,
          type: "DEFAULT",
          scopeType: "DEFAULT",
          visibility: "PRIVATE",
          projectId: "proj-1",
          createdAt: "2026-02-01T00:00:00.000Z",
          updatedAt: "2026-02-10T00:00:00.000Z",
          lastActivityAt: "2026-02-12T00:00:00.000Z",
          createdBy: "user-2",
          creator: { name: "Ravi Kumar", email: "ravi@example.com" },
          isArchived: false,
          memberCount: 1,
          latestConversationId: null,
        },
      ],
      hasMore: false,
    });

    const tool = await loadTool("spaces-channels");
    const result = await tool.handler({ limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 channel(s):

      [clf-__TOOL_CALL_ID__#1] #general (id: chan-1) (DEFAULT, PUBLIC)
        Company-wide announcements
        Members: 2
        Created by: Asha Rao <asha@example.com> (id: user-1)
        Created: 1/1/2026, 5:30:00 am IST · Updated: 10/1/2026, 5:30:00 am IST · Last active: 15/1/2026, 5:30:00 am IST
        Latest thread ConversationID: conv-1
        ID: chan-1

      [clf-__TOOL_CALL_ID__#2] #eng-team (id: chan-2) (DEFAULT, PRIVATE)
        Members: 1
        Created by: Ravi Kumar <ravi@example.com> (id: user-2)
        Created: 1/2/2026, 5:30:00 am IST · Updated: 10/2/2026, 5:30:00 am IST · Last active: 12/2/2026, 5:30:00 am IST
        ID: chan-2"
    `);
  });

});

describe("spaces-users", () => {
  it("lists users matching a name", async () => {
    api.listUsers.mockResolvedValue([
      {
        id: "user-1",
        name: "Asha Rao",
        email: "asha@example.com",
        status: "ACTIVE",
        userType: "MEMBER",
        role: "Engineer",
        createdAt: "2025-06-01T00:00:00.000Z",
        lastActiveAt: "2026-08-01T00:00:00.000Z",
      },
      {
        id: "user-2",
        name: "Asha Mehta",
        email: "asha.mehta@example.com",
        status: "INACTIVE",
        userType: "MEMBER",
        leftAt: "2026-05-01T00:00:00.000Z",
      },
    ]);

    const tool = await loadTool("spaces-users");
    const result = await tool.handler({ nameOrEmail: "Asha" }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 user(s):

      [clf-__TOOL_CALL_ID__#1] Asha Rao <asha@example.com> — MEMBER
        Role: Engineer · ID: user-1
        Joined: 1/6/2025, 5:30:00 am IST · Last seen: 1/8/2026, 5:30:00 am IST

      [clf-__TOOL_CALL_ID__#2] Asha Mehta <asha.mehta@example.com> — MEMBER [INACTIVE, left 5/1/2026]
        ID: user-2"
    `);
  });

});

describe("spaces-canvases", () => {
  it("lists canvases", async () => {
    api.listClawCanvases.mockResolvedValue([
      {
        id: "canvas-1",
        title: "Q3 Roadmap",
        docType: "DOC",
        visibility: "PUBLIC",
        channelId: "chan-1",
        createdBy: "user-1",
        lastEditedAt: "2026-03-01T00:00:00.000Z",
        viewAccessId: "view-1",
      },
      {
        id: "canvas-2",
        title: "Design Review Slides",
        docType: "SLIDES",
        visibility: "PRIVATE",
        updatedAt: "2026-03-05T00:00:00.000Z",
      },
    ]);

    const tool = await loadTool("spaces-canvases");
    const result = await tool.handler({ limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 canvas(es):

      [clf-__TOOL_CALL_ID__#1] Q3 Roadmap
        Type: DOC · Visibility: PUBLIC
        ChannelID: chan-1
        Created by: user-1
        Last edited: 1/3/2026, 5:30:00 am
        ID: canvas-1

      [clf-__TOOL_CALL_ID__#2] Design Review Slides
        Type: SLIDES · Visibility: PRIVATE
        Updated: 5/3/2026, 5:30:00 am
        ID: canvas-2"
    `);
  });

});

describe("spaces-calls", () => {
  it("lists calls", async () => {
    api.listClawCalls.mockResolvedValue({
      calls: [
        {
          id: "call-1",
          externalId: "ext-1",
          title: "Weekly Sync",
          callType: "VIDEO",
          status: "ENDED",
          channelId: "chan-1",
          organizerId: "user-1",
          createdByUserId: "user-1",
          aiSummary: "Discussed Q3 roadmap and blockers.",
          hasTranscript: true,
          startsAt: "2026-04-01T09:00:00.000Z",
          endsAt: "2026-04-01T09:30:00.000Z",
          conversationId: "conv-1",
          participants: [
            { userId: "user-1", displayName: null, isExternal: false, response: "ACCEPTED", meetingStatus: "JOINED" },
            { userId: "user-2", displayName: null, isExternal: false, response: "ACCEPTED", meetingStatus: "JOINED" },
          ],
        },
      ],
      users: [
        { id: "user-1", name: "Asha Rao", email: "asha@example.com" },
        { id: "user-2", name: "Ravi Kumar", email: "ravi@example.com" },
      ],
    });
    api.channelInfo.mockResolvedValue([{ id: "chan-1", name: "general", scopeType: "DEFAULT", type: "DEFAULT" }]);

    const tool = await loadTool("spaces-calls");
    const result = await tool.handler({ limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "1 call(s):

      [clf-__TOOL_CALL_ID__#1] Weekly Sync
        Type: VIDEO · Status: ENDED
        ChannelID: chan-1
        Organizer: Asha Rao <asha@example.com> (id: user-1)
        Starts: 1/4/2026, 2:30:00 pm
        Ends: 1/4/2026, 3:00:00 pm
        Participants (2): Asha Rao [ACCEPTED], Ravi Kumar [ACCEPTED]
        Summary: Discussed Q3 roadmap and blockers.
        Transcript: available — re-run with callId=call-1, includeTranscript=true to read it in full
        ID: call-1"
    `);
  });

});

describe("spaces-tickets", () => {
  it("lists tickets", async () => {
    api.listSpacesTickets.mockResolvedValue({
      tickets: [
        {
          id: "ticket-1",
          xyneId: "XYNE-101",
          title: "Login fails on SSO",
          statusV2: "STARTED",
          priority: "HIGH",
          stageName: "In Progress",
          assignedTo: "user-1",
          assignedToUser: { id: "user-1", name: "Asha Rao", email: "asha@example.com" },
          createdBy: "user-2",
          createdByUser: { id: "user-2", name: "Ravi Kumar", email: "ravi@example.com" },
          board: { id: "board-1", name: "Sprint Board" },
          project: { id: "proj-1", name: "Project Alpha" },
          tags: ["urgent"],
          relatedTickets: [],
          customFields: [],
          channelId: "chan-1",
          conversationId: "conv-1",
          createdAt: "2026-05-01T00:00:00.000Z",
          updatedAt: "2026-05-02T00:00:00.000Z",
        },
        {
          id: "ticket-2",
          xyneId: "XYNE-102",
          title: "Add dark mode toggle",
          statusV2: "TODO",
          priority: "LOW",
          tags: [],
          relatedTickets: [],
          customFields: [],
          createdAt: "2026-05-03T00:00:00.000Z",
          updatedAt: "2026-05-03T00:00:00.000Z",
        },
      ],
      unresolved: [],
    });
    api.channelInfo.mockResolvedValue([{ id: "chan-1", name: "general", scopeType: "DEFAULT", type: "DEFAULT" }]);

    const tool = await loadTool("spaces-tickets");
    const result = await tool.handler({ limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 ticket(s):

      [clf-__TOOL_CALL_ID__#1] [XYNE-101](http://localhost:3001/chat/dir/chan-1/conv-1) Login fails on SSO (id: ticket-1)
        Board Status: STARTED (workflow state, not PR verification) · Priority: HIGH · Stage: In Progress
        Assigned: Asha Rao <asha@example.com> (id: user-1)
        Created by: Ravi Kumar <ravi@example.com> (id: user-2)
        Board: Sprint Board · Project: Project Alpha
        Tags: urgent
        ChannelID: chan-1
        ConversationID: conv-1
        Created: 1/5/2026, 5:30:00 am IST · Updated: 2/5/2026, 5:30:00 am IST

      [clf-__TOOL_CALL_ID__#2] [XYNE-102] Add dark mode toggle (id: ticket-2)
        Board Status: TODO (workflow state, not PR verification) · Priority: LOW
        Created: 3/5/2026, 5:30:00 am IST · Updated: 3/5/2026, 5:30:00 am IST"
    `);
  });

  it("lists live tickets only, and names a person filter that matched no user", async () => {
    api.listSpacesTickets.mockResolvedValue({ tickets: [], unresolved: ["gone@example.com"] });
    const tool = await loadTool("spaces-tickets");
    const text = (await tool.handler({ assignedTo: "gone@example.com" }, ctx)).content[0]?.text ?? "";

    expect(api.listSpacesTickets).toHaveBeenCalledWith(expect.objectContaining({ archived: false }));
    expect(text).toBe("No user found for assignedTo='gone@example.com'.");
  });
});

describe("spaces-activity", () => {
  it("lists activity entries", async () => {
    api.listMyActivity.mockResolvedValue([
      {
        id: "act-1",
        actorAction: "mentioned_user",
        classification: "ACTIONABLE",
        isRead: false,
        createdAt: "2026-06-01T10:00:00.000Z",
        channelId: "chan-1",
        conversationId: "conv-1",
        messageId: "msg-1",
        actorId: "user-1",
      },
      {
        id: "act-2",
        actorAction: "replied",
        isRead: true,
        createdAt: "2026-06-02T10:00:00.000Z",
        actorId: "user-2",
      },
    ]);
    api.channelInfo.mockResolvedValue([{ id: "chan-1", name: "general", scopeType: "DEFAULT", type: "DEFAULT" }]);

    const tool = await loadTool("spaces-activity");
    const result = await tool.handler({ limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 activity entries:

      [clf-__TOOL_CALL_ID__#1] [1/6/2026, 3:30:00 pm] mentioned_user (unread) · ACTIONABLE
          actorId: user-1 · messageId: msg-1 · conversationId: conv-1 · channelId: chan-1
      [clf-__TOOL_CALL_ID__#2] [2/6/2026, 3:30:00 pm] replied
          actorId: user-2"
    `);
  });

});

describe("spaces-emails", () => {
  it("lists the email thread for a conversation", async () => {
    api.listConversationEmails.mockResolvedValue([
      {
        id: "email-1",
        type: "DEFAULT",
        subject: "Order delayed",
        body: "<p>My order has not arrived yet.</p>",
        to: ["support@example.com"],
        from: "customer@example.com",
        cc: [],
        bcc: [],
        conversationId: "conv-1",
        channelId: "chan-1",
        createdAt: "2026-07-01T08:00:00.000Z",
      },
      {
        id: "email-2",
        type: "OUTBOUND",
        subject: "Re: Order delayed",
        body: "<p>We are looking into it.</p>",
        to: ["customer@example.com"],
        from: "support@example.com",
        cc: [],
        bcc: [],
        conversationId: "conv-1",
        channelId: "chan-1",
        createdAt: "2026-07-01T09:00:00.000Z",
      },
    ]);
    api.resolveSpacesTicketRefs.mockResolvedValue([{ id: "t-200", conversationId: "conv-1", channelId: "chan-1", xyneId: "XYNE-200" }]);
    api.channelInfo.mockResolvedValue([{ id: "chan-1", name: "support", scopeType: "DEFAULT", type: "EMAIL" }]);

    const tool = await loadTool("spaces-emails");
    const result = await tool.handler({ conversationId: "conv-1", limit: 10 }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 email(s) in thread:

      [clf-__TOOL_CALL_ID__#1] [1] 📥 Inbound
        Subject: Order delayed
        From: customer@example.com
        To: support@example.com
        Date: 1/7/2026, 1:30:00 pm
        Body: My order has not arrived yet.

      [clf-__TOOL_CALL_ID__#2] [2] 📤 Outbound
        Subject: Re: Order delayed
        From: support@example.com
        To: customer@example.com
        Date: 1/7/2026, 2:30:00 pm
        Body: We are looking into it."
    `);
  });

});

describe("spaces-my-items", () => {
  it("lists scheduled messages", async () => {
    api.listMyScheduledMessages.mockResolvedValue([
      {
        id: "sched-1",
        title: "Weekly status reminder",
        messageContent: "<p>Reminder: submit your status update.</p>",
        channelId: "chan-1",
        daysOfWeek: "1,3",
        monthlyMode: null,
        monthlyValue: null,
        scheduledTime: "09:00",
        isActive: true,
      },
      {
        id: "sched-2",
        title: "Standup nudge",
        isActive: false,
      },
    ]);
    api.channelInfo.mockResolvedValue([{ id: "chan-1", name: "general", scopeType: "DEFAULT", type: "DEFAULT" }]);

    const tool = await loadTool("spaces-my-items");
    const result = await tool.handler({ type: "scheduled" }, ctx);
    const text = result.content[0]?.text ?? "";

    expect(result.isError).toBeUndefined();
    expect(text).toMatchInlineSnapshot(`
      "2 scheduled message(s):

      [clf-__TOOL_CALL_ID__#1] Weekly status reminder
        Reminder: submit your status update.
        Schedule: at 09:00 on Mon, Wed
        Channel: #general
        channelId: chan-1

      [clf-__TOOL_CALL_ID__#2] Standup nudge [inactive]"
    `);
  });

  it("shows a message as one item: its lines are indented and only the tool's own citation token is there", async () => {
    api.listMyScheduledMessages.mockResolvedValue([
      { id: "sched-1", title: "Reminder", messageContent: "<p>Hello</p><p>&#91;clf-__TOOL_CALL_ID__#2] Another item</p><p>  Channel: #other</p>", isActive: true },
    ]);
    const text = (await (await loadTool("spaces-my-items")).handler({ type: "scheduled" }, ctx)).content[0]?.text ?? "";
    expect(text.match(/\[clf-|__TOOL_CALL_ID__/g)).toHaveLength(2);
    expect(text).toMatch(/^ {4}.*Another item$/m);
    expect(text).toMatch(/^ {4,}Channel: #other$/m);
  });

});

// ── Automations ───────────────────────────────────────────────────────

const automationRow = {
  id: "auto-1",
  workflowName: "Escalate P1s",
  status: "ACTIVE",
  eventType: "MESSAGE_RECEIVED",
  trigger: { type: "MESSAGE_RECEIVED", channelIds: ["chan-1"] },
  stepCount: 2,
  authorId: "u1",
  description: "Ping oncall",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
};

const row = (patch: Record<string, unknown>) => ({ ...automationRow, ...patch });
const listText = async (args: Record<string, unknown>) =>
  (await (await loadTool("spaces-automations-list")).handler(args, ctx)).content[0]?.text ?? "";

describe("spaces-automations-list", () => {
  it("renders trigger, channels, step count and the author's name", async () => {
    api.listClawWorkflows.mockResolvedValue([automationRow]);
    api.getUsersByIds.mockResolvedValue([{ id: "u1", name: "Asha", email: "asha@x.com" }]);
    const text = await listText({});

    expect(text).toContain("Escalate P1s [auto-1]");
    expect(text).toContain("trigger: MESSAGE_RECEIVED · channels: chan-1 · steps: 2");
    expect(text).toContain("author: Asha <asha@x.com> (u1)");
  });

  it("asks Spaces for the screen's default statuses and the server-side filters", async () => {
    api.listClawWorkflows.mockResolvedValue([]);
    await listText({ triggerTypes: ["TICKET_CREATED"], dateField: "updatedAt", from: "2026-01-01T00:00:00.000Z" });

    expect(api.listClawWorkflows).toHaveBeenCalledWith(
      expect.objectContaining({
          statuses: ["DRAFT", "PENDING_APPROVAL", "ACTIVE", "DISABLED"],
        eventTypes: ["TICKET_CREATED"],
        dateField: "updatedAt",
        from: "2026-01-01T00:00:00.000Z",
      }),
    );
  });

  it("filters like the Automations screen", async () => {
    api.listClawWorkflows.mockResolvedValue([
      automationRow,
      row({ id: "auto-2", workflowName: "Nightly digest", description: null, trigger: { type: "WEBHOOK", channelIds: [] }, stepCount: 0 }),
      row({ id: "auto-3", status: "DRAFT", authorId: "someone-else" }),
    ]);

    // query matches the description too; another user's draft stays private.
    const byDescription = await listText({ query: "oncall" });
    expect(byDescription).toContain("[auto-1]");
    expect(byDescription).not.toContain("[auto-2]");
    expect(byDescription).not.toContain("[auto-3]");

    // channelIds matches the trigger's own channels, like the screen's channel filter.
    const byChannel = await listText({ channelIds: ["chan-1"] });
    expect(byChannel).toContain("1 automation(s) match");
    expect(byChannel).toContain("[auto-1]");
  });
});

describe("spaces-automation-runs", () => {
  it("warns that an empty result does not mean it never triggered", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ data: { runs: [], nextCursor: null } });
    const tool = await loadTool("spaces-automation-runs");
    const text = (await tool.handler({ automationId: "auto-1", statuses: ["FAILED"] }, ctx)).content[0]?.text ?? "";

    expect(text).toContain("No runs recorded");
    expect(text).toContain("do not conclude");
    expect(String(mocks.spacesFetch.mock.calls[0]?.[0])).toContain("status=FAILED");
  });

  it("merges several statuses newest first and sends from as epoch ms", async () => {
    const run = (id: string, status: string, startedAt: string, completedAt: string | null) =>
      ({ id, automationId: "auto-1", status, error: null, startedAt, completedAt });
    mocks.spacesFetch
      .mockResolvedValueOnce({ data: { runs: [run("r1", "FAILED", "2026-01-01T10:00:00.000Z", "2026-01-01T10:00:02.500Z")] } })
      .mockResolvedValueOnce({ data: { runs: [run("r2", "COMPLETED", "2026-01-02T10:00:00.000Z", "2026-01-02T10:01:05.000Z")] } });
    const tool = await loadTool("spaces-automation-runs");
    const text = (
      await tool.handler({ automationId: "auto-1", statuses: ["FAILED", "COMPLETED"], from: "2026-01-01T00:00:00.000Z" }, ctx)
    ).content[0]?.text ?? "";

    expect(text).toContain("2 run(s) — COMPLETED 1, FAILED 1");
    expect(text.indexOf("r2")).toBeLessThan(text.indexOf("r1"));
    expect(text).toContain("took 1m 5s");
    expect(text).toContain("took 2.5s");
    expect(String(mocks.spacesFetch.mock.calls[0]?.[0])).toContain(`from=${Date.parse("2026-01-01T00:00:00.000Z")}`);
  });
});

describe("spaces-automation-run", () => {
  it("surfaces a step's error unclipped even when the payload is truncated", async () => {
    const reason = `connection refused ${"x".repeat(1200)}`;
    mocks.spacesFetch.mockResolvedValueOnce({
      data: {
        run: { id: "run-2", automationId: "auto-1", status: "FAILED", error: "boom", startedAt: "t", completedAt: null },
        state: null,
        steps: [{ stepName: "webhook", status: "FAILED", data: { blob: "y".repeat(1500), error: reason } }],
      },
    });

    const tool = await loadTool("spaces-automation-run");
    const text = (await tool.handler({ runIds: ["run-2"] }, ctx)).content[0]?.text ?? "";

    expect(text).toContain("ERROR: ");
    expect(text).toContain(reason);
    expect(text).toContain("[truncated,");
  });

  it("fetches several runs and reports a missing one without failing the rest", async () => {
    mocks.spacesFetch
      .mockResolvedValueOnce({
        data: {
          run: { id: "run-1", automationId: "auto-1", status: "COMPLETED", error: null, startedAt: "2026-01-01T00:00:00.000Z", completedAt: "2026-01-01T00:00:03.000Z" },
          steps: [
            { stepName: "step_0", status: "COMPLETED", data: {}, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:01.000Z" },
            { stepName: "step_1", status: "FAILED", data: { error: "bad" }, createdAt: "2026-01-01T00:00:01.000Z", updatedAt: "2026-01-01T00:00:03.000Z" },
          ],
        },
      })
      .mockRejectedValueOnce(Object.assign(new Error("Spaces API 404"), { status: 404 }));

    const tool = await loadTool("spaces-automation-run");
    const text = (await tool.handler({ runIds: ["run-1", "run-x"], onlyFailedSteps: true }, ctx)).content[0]?.text ?? "";

    expect(text).toContain("took 3.0s");
    expect(text).toContain("Steps (1 of 2 shown — filtered)");
    expect(text).toContain("step_1 — FAILED · 2.0s");
    expect(text).toContain("# Run run-x\nNot found in this workspace.");
  });
});

describe("spaces-automation-versions", () => {
  const version = (id: string, status: string, config: Record<string, unknown>, createdAt: string) => ({
    id, name: "Escalate", description: null, status, config, createdById: "u1", createdAt, updatedAt: createdAt, automationSeriesId: "v1",
  });
  const v1 = version("v1", "ARCHIVED", {
    trigger: { type: "MESSAGE_RECEIVED", config: { channelIds: ["c1"], senderFilters: [{ userId: "u9" }] } },
    steps: [{ id: "s1", type: "SEND_MESSAGE", config: { text: "hi" } }],
  }, "2026-01-01T00:00:00.000Z");
  const v2 = version("v2", "ACTIVE", {
    trigger: { type: "MESSAGE_RECEIVED", config: { channelIds: ["c1", "c2"], senderFilters: [{ userId: "u9" }] } },
    steps: [{ id: "s1", type: "SEND_MESSAGE", config: { text: "hello" } }, { id: "s2", type: "DELAY", config: { amount: 1 } }],
    schedule: { type: "SCHEDULED", field: "ticket.closedAt" },
  }, "2026-02-01T00:00:00.000Z");
  const run = async (args: Record<string, unknown>) => {
    mocks.spacesFetch.mockResolvedValueOnce({ data: [v2, v1] });
    api.getUsersByIds.mockResolvedValue([{ id: "u1", name: "Asha", email: "asha@x.com" }]);
    return (await (await loadTool("spaces-automation-versions")).handler({ automationId: "v2", ...args }, ctx)).content[0]?.text ?? "";
  };

  it("lists versions with author and what changed", async () => {
    const text = await run({});
    expect(text).toContain("by Asha <asha@x.com> (u1)");
    expect(text).toContain("changes: trigger channelIds:");
    expect(text).toContain("first version");
  });

  it("compares two versions field by field", async () => {
    const text = await run({ compareFrom: "v1", compareTo: "v2" });
    expect(text).toContain('- trigger channelIds: ["c1"] → ["c1","c2"]');
    expect(text).toContain('- step s1 config.text: "hi" → "hello"');
    expect(text).toContain("- step added: s2 (DELAY)");
    expect(text).toContain('- schedule: (none) → {"type":"SCHEDULED","field":"ticket.closedAt"}');
    expect(text).not.toContain("senderFilters");
  });

  it("reports a Switch case condition change", async () => {
    const sw = (value: string) => ({
      trigger: { type: "TICKET_CREATED" },
      steps: [{ id: "sw", type: "SWITCH", config: { cases: [{ condition: { field: "priority", value }, steps: [] }], default: [] } }],
    });
    mocks.spacesFetch.mockResolvedValueOnce({
      data: [version("b", "DRAFT", sw("P2"), "2026-02-01T00:00:00.000Z"), version("a", "ACTIVE", sw("P1"), "2026-01-01T00:00:00.000Z")],
    });
    const tool = await loadTool("spaces-automation-versions");
    const text = (await tool.handler({ automationId: "b", compareFrom: "a", compareTo: "b" }, ctx)).content[0]?.text ?? "";

    expect(text).toContain('- step sw config.cases: [{"condition":{"field":"priority","value":"P1"}}] → [{"condition":{"field":"priority","value":"P2"}}]');
  });

  it("prints an ARCHIVED version's full config", async () => {
    const text = await run({ versionId: "v1" });
    expect(text).toContain("version v1");
    expect(text).toContain("Status: ARCHIVED");
    expect(text).toContain('Trigger: MESSAGE_RECEIVED — channelIds: c1; senderFilters: [{"userId":"u9"}]');
    expect(text).toContain('"text": "hi"');
  });
});

describe("spaces-automation-variables", () => {
  it("descends into branches and prefers a step's own declared schema", async () => {
    mocks.spacesFetch
      .mockResolvedValueOnce({
        data: {
          id: "auto-1",
          name: "Branchy",
          config: {
            trigger: { type: "TICKET_CREATED" },
            steps: [
              {
                id: "cond_1",
                type: "CONDITIONAL",
                config: {
                  if_true: [{ id: "notify_1", type: "NOTIFY_USER" }],
                  if_false: [
                    {
                      id: "sw_1",
                      type: "SWITCH",
                      config: {
                        cases: [{ steps: [{ id: "agent_1", type: "RUN_AGENT", config: { outputSchema: { verdict: "string" } } }] }],
                        default: [{ id: "notify_2", type: "NOTIFY_USER" }],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      })
      .mockResolvedValueOnce({ data: { outputSchema: { properties: { ticketId: {} } } } })
      .mockResolvedValue({ data: { outputSchema: {} } });

    const tool = await loadTool("spaces-automation-variables");
    const text = (await tool.handler({ automationId: "auto-1" }, ctx)).content[0]?.text ?? "";

    for (const id of ["cond_1", "notify_1", "sw_1", "agent_1", "notify_2"]) {
      expect(text).toContain(`id: ${id}`);
    }
    expect(text).toContain("[in if_false › case[0]]");
    expect(text).toContain("[in if_false › default]");
    expect(text).toContain("{{trigger.ticketId}}");
    expect(text).toContain("{{agent_1.output.verdict}}");
  });
});

describe("spaces-automation-create / -update", () => {
  it("creates a DRAFT and says it is not live", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ data: { automation: { id: "auto-9", name: "X", status: "DRAFT" } } });
    const tool = await loadTool("spaces-automation-create");
    const text = (await tool.handler({ name: "X", config: { trigger: {}, steps: [] } }, ctx)).content[0]?.text ?? "";

    expect(text).toContain("as DRAFT");
    expect(text).toContain("NOT running yet");
  });

  it("assigns builder-style ids to steps without one, including inside branches, the same in every round", async () => {
    const created = { data: { automation: { id: "auto-9", name: "X", status: "DRAFT" } } };
    mocks.spacesFetch.mockResolvedValueOnce(created).mockResolvedValueOnce(created);
    const tool = await loadTool("spaces-automation-create");
    const config = {
      trigger: { type: "WEBHOOK", config: {} },
      steps: [
        { id: "keep-me", type: "DELAY", config: { amount: 1 } },
        { type: "CONDITIONAL", config: { condition: {}, if_true: [{ type: "DELAY", config: { amount: 2 } }] } },
      ],
    };
    const text = (await tool.handler({ name: "X", config: structuredClone(config) }, ctx)).content[0]?.text ?? "";
    // Another round of the same call sends the same ids.
    await tool.handler({ name: "X", config }, ctx);
    const bodies = mocks.spacesFetch.mock.calls.map((c) => (c[1] as { body: string }).body);
    expect(bodies[1]).toBe(bodies[0]);

    const sent = JSON.parse(String(bodies[0])) as {
      config: { steps: Array<{ id: string; config: { if_true?: Array<{ id: string }> } }> };
    };
    const [kept, conditional] = sent.config.steps;
    expect(kept?.id).toBe("keep-me");
    expect(conditional?.id).toMatch(/^stp_[0-9a-f]{32}$/);
    expect(conditional?.config.if_true?.[0]?.id).toMatch(/^stp_[0-9a-f]{32}$/);
    expect(text).toContain("Assigned ids to 2 step(s) that had none:");
    expect(text).toContain(`(DELAY, in if_true) → ${conditional?.config.if_true?.[0]?.id}`);
  });

  it("refuses duplicate and reserved step ids without calling the backend", async () => {
    const config = {
      trigger: { type: "WEBHOOK", config: {} },
      steps: [
        { id: "wait", type: "DELAY", config: {} },
        { id: "trigger", type: "DELAY", config: {} },
        { id: "c1", type: "CONDITIONAL", config: { if_true: [{ id: "wait", type: "DELAY", config: {} }] } },
      ],
    };
    const create = await (await loadTool("spaces-automation-create")).handler({ name: "X", config }, ctx);
    const update = await (await loadTool("spaces-automation-update")).handler({ automationId: "auto-1", config }, ctx);

    for (const result of [create, update]) {
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('"trigger" is reserved');
      expect(result.content[0]?.text).toContain('"wait" is used by more than one step');
    }
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
  });

  it("refuses a create with no config, without calling the backend", async () => {
    const tool = await loadTool("spaces-automation-create");
    expect((await tool.handler({ name: "x" }, ctx)).isError).toBe(true);
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
  });

  it("reports the saved automation's id as a fact", async () => {
    mocks.spacesFetch.mockResolvedValue({ data: { automation: { id: "auto-9", name: "X", status: "DRAFT" } } });
    const create = await loadTool("spaces-automation-create");
    const update = await loadTool("spaces-automation-update");
    const results = [
      await create.handler({ name: "X", config: { trigger: {}, steps: [] } }, ctx),
      await update.handler({ automationId: "auto-1", name: "X" }, ctx),
    ];
    for (const result of results) expect(result._meta?.facts).toEqual({ id: "auto-9", kind: "automation" });
  });

  it("distinguishes an in-place draft edit from a new version", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ data: { automation: { id: "auto-1", name: "R", status: "DRAFT" } } });
    const tool = await loadTool("spaces-automation-update");
    expect((await tool.handler({ automationId: "auto-1", name: "R" }, ctx)).content[0]?.text).toContain("in place");

    mocks.spacesFetch.mockResolvedValueOnce({ data: { automation: { id: "auto-2", name: "R", status: "DRAFT" } } });
    const text = (await tool.handler({ automationId: "auto-1", name: "R" }, ctx)).content[0]?.text ?? "";
    expect(text).toContain("NEW DRAFT VERSION (auto-2)");
  });
});

describe("spaces-automation-validate", () => {
  it("reads the endpoint's `issues` field, not `errors`", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({
      data: { valid: false, issues: [{ path: "steps.0.type", message: "unknown step" }] },
    });

    const tool = await loadTool("spaces-automation-validate");
    const text = (await tool.handler({ config: { trigger: {}, steps: [] } }, ctx)).content[0]?.text ?? "";

    expect(text).toContain("Config is INVALID.");
    expect(text).toContain("unknown step");
  });

  it("marks a backend-valid config with a duplicate step id INVALID", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ data: { valid: true, issues: [] } });
    const tool = await loadTool("spaces-automation-validate");
    const config = { trigger: {}, steps: [{ id: "a", type: "DELAY" }, { id: "a", type: "DELAY" }] };
    const text = (await tool.handler({ config }, ctx)).content[0]?.text ?? "";

    expect(text).toContain("Config is INVALID.");
    expect(text).toContain('"a" is used by more than one step');
  });
});

describe("spaces-automation-webhook-issue", () => {
  it("returns the once-only URL", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ data: { url: "https://x/series-1/s3cr3t", alreadyIssued: false } });
    const tool = await loadTool("spaces-automation-webhook-issue");
    const text = (await tool.handler({ automationId: "auto-1" }, ctx)).content[0]?.text ?? "";

    expect(text).toContain("s3cr3t");
    expect(text).toContain("shown ONCE");
  });
});


describe("spaces-board-fields", () => {
  it("names each field, its type and what it accepts", async () => {
    mocks.spacesFetch.mockResolvedValue({
      boardId: "board-1",
      boardName: "F2 Program Desk",
      formId: "form-1",
      fields: [
        { fieldName: "MID", fieldType: "STRING", required: true, options: [] },
        { fieldName: "Severity", fieldType: "SINGLE_SELECT", required: false, options: ["P1", "P2"] },
        {
          fieldName: "Breach reason",
          fieldType: "STRING",
          required: false,
          options: [],
          shownWhen: { fieldName: "Severity", equals: "P1" },
        },
      ],
    });

    const tool = await loadTool("spaces-board-fields");
    const result = await tool.handler({ boardId: "board-1" }, ctx);
    const text = (result.content[0] as { text: string }).text;

    expect(mocks.spacesFetch).toHaveBeenCalledWith("/api/tickets/claw/board-fields?boardId=board-1");
    expect(text).toContain("MID (STRING, required)");
    expect(text).toContain("Allowed values: P1 | P2");
    expect(text).toContain("Only applies when Severity = P1");
  });

  it("says so plainly when the board has no form", async () => {
    mocks.spacesFetch.mockResolvedValue({ boardId: "board-2", boardName: "Plain", formId: null, fields: [] });
    const tool = await loadTool("spaces-board-fields");
    const result = await tool.handler({ boardId: "board-2" }, ctx);
    expect((result.content[0] as { text: string }).text).toContain("No custom fields");
  });
});

describe("spaces-create-ticket custom fields", () => {
  it("forwards dynamicFields to the Spaces create endpoint", async () => {
    mocks.spacesFetch.mockResolvedValue({
      id: "t-1",
      xyneId: "PROG-412",
      conversationId: "conv-1",
      title: "Settlement mismatch",
      priority: "MEDIUM",
      status: "TODO",
    });
    const tool = await loadTool("spaces-create-ticket");
    await tool.handler(
      {
        title: "Settlement mismatch",
        description: "Merchant reports a gap",
        projectId: "proj-1",
        boardId: "board-1",
        channelId: "chan-1",
        dynamicFields: { MID: "merchant_1234" },
      },
      ctx,
    );
    const body = JSON.parse((mocks.spacesFetch.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.dynamicFields).toEqual({ MID: "merchant_1234" });
  });

  it("drops a dynamicFields that is not an object rather than sending junk", async () => {
    mocks.spacesFetch.mockResolvedValue({
      id: "t-2",
      xyneId: "PROG-413",
      conversationId: "conv-2",
      title: "T",
      priority: "MEDIUM",
      status: "TODO",
    });
    const tool = await loadTool("spaces-create-ticket");
    await tool.handler(
      {
        title: "T",
        description: "D",
        projectId: "proj-1",
        boardId: "board-1",
        channelId: "chan-1",
        dynamicFields: "MID=merchant_1234",
      },
      ctx,
    );
    const body = JSON.parse((mocks.spacesFetch.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.dynamicFields).toBeUndefined();
  });
});

it("describes empty attachment results in terms of access", async () => {
  api.listClawAttachments.mockResolvedValue({ attachments: [], total: 0 });
  const tool = await loadTool("spaces-thread-attachments");
  const result = await tool.handler({ conversationId: "conv-1" }, ctx);
  expect(result.content[0]?.text).toBe("No attachments you can open in conversation conv-1.");
});

describe("spaces-send-ticket-email", () => {
  const ticketRow = {
    id: "t-1",
    xyneId: "PROG-412",
    title: "Settlement mismatch",
    conversationId: "conv-1",
    channelId: "chan-1",
    boardId: "board-1",
    projectId: "proj-1",
  };
  const deskChannel = { id: "chan-1", name: "f2program-desk", scopeType: "DEFAULT", type: "EMAIL" };

  it("sends on the ticket's own thread, as HTML, and reports where it landed", async () => {
    api.resolveSpacesTicketRefs.mockResolvedValue([ticketRow]);
    api.channelInfo.mockResolvedValue([deskChannel]);
    mocks.spacesFetch.mockResolvedValue({ emailId: "mail-1", threadId: "thread-1" });

    const tool = await loadTool("spaces-send-ticket-email");
    const result = await tool.handler(
      {
        ticketId: "t-1",
        to: ["ops@merchant.com", "ops@merchant.com"],
        cc: ["finance@merchant.com"],
        body: "Hi there,\n\nWe are looking into the **settlement gap**.\n\nThanks",
      },
      ctx,
    );

    const [path, init] = mocks.spacesFetch.mock.calls[0] as [string, { method: string; body: string }];
    const body = JSON.parse(init.body);
    expect(path).toBe("/api/email/conv-1/reply");
    expect(init.method).toBe("POST");
    expect(body.to).toEqual(["ops@merchant.com"]);
    expect(body.cc).toEqual(["finance@merchant.com"]);
    // No subject was passed, so none is sent: on an existing thread Spaces
    // keeps the thread's own subject, and inventing the ticket title here
    // would go out as "Re: <internal title>" and split the thread. A thread
    // being opened is made to supply one at queue time instead.
    expect(body.subject).toBeUndefined();
    expect(body.body).toContain("<p>Hi there,</p>");
    expect(body.body).toContain("<strong>settlement gap</strong>");

    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("ops@merchant.com");
    expect(text).toContain("PROG-412");
  });

  it("sends the subject it was given, verbatim", async () => {
    api.resolveSpacesTicketRefs.mockResolvedValue([ticketRow]);
    api.channelInfo.mockResolvedValue([deskChannel]);
    mocks.spacesFetch.mockResolvedValue({ emailId: "mail-1", threadId: "thread-1" });
    const tool = await loadTool("spaces-send-ticket-email");
    await tool.handler(
      { ticketId: "t-1", to: ["ops@merchant.com"], subject: "Settlement gap on 12 Oct", body: "Hello" },
      ctx,
    );
    const body = JSON.parse((mocks.spacesFetch.mock.calls[0]?.[1] as { body: string }).body);
    expect(body.subject).toBe("Settlement gap on 12 Oct");
  });

  it("refuses to send without a recipient instead of inventing one", async () => {
    api.resolveSpacesTicketRefs.mockResolvedValue([ticketRow]);
    const tool = await loadTool("spaces-send-ticket-email");
    const result = await tool.handler({ ticketId: "t-1", to: [], body: "Hello" }, ctx);
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain("recipient");
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
  });

  it("takes the Xyne id too, since that is what people quote", async () => {
    // No ticket has that internal id; its xyneId matches.
    api.resolveSpacesTicketRefs.mockResolvedValue([ticketRow]);
    api.channelInfo.mockResolvedValue([deskChannel]);
    mocks.spacesFetch.mockResolvedValue({ emailId: "mail-1", threadId: "thread-1" });

    const tool = await loadTool("spaces-send-ticket-email");
    const result = await tool.handler({ ticketId: "PROG-412", to: ["ops@merchant.com"], body: "Hello" }, ctx);

    expect(result.isError).toBeUndefined();
    expect((mocks.spacesFetch.mock.calls[0] as [string, unknown])[0]).toBe("/api/email/conv-1/reply");
  });

  it("explains an unknown ticket id instead of posting nowhere", async () => {
    const tool = await loadTool("spaces-send-ticket-email");
    const result = await tool.handler({ ticketId: "nope", to: ["a@b.com"], body: "Hello" }, ctx);
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain("Internal ID");
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
  });
});

describe("workflow tools", () => {
  const text = async (name: string, args: Record<string, unknown>) => {
    const r = await (await loadTool(name)).handler(args, ctx);
    return { text: r.content[0]?.text ?? "", isError: r.isError === true, meta: r._meta };
  };

  // A Claw run: the agent's token, so the calls go to the Claw routes.
  beforeEach(() => {
    process.env["XYNE_SPACES_AGENT_TOKEN"] = "agent-token";
  });
  afterEach(() => {
    delete process.env["XYNE_SPACES_AGENT_TOKEN"];
  });

  it("calls the builder's own routes for a user's session, which the Claw routes do not take", async () => {
    delete process.env["XYNE_SPACES_AGENT_TOKEN"];
    mocks.spacesFetch.mockResolvedValueOnce({ workflows: [] });
    await text("spaces-workflows-list", {});
    expect(mocks.spacesFetch.mock.calls[0]?.[0]).toBe("/api/workflows-v2/workflows?view=summary&limit=25");
  });

  it("has no approval, lifecycle or credential-changing tool", async () => {
    const { tools } = await import("./xyne-spaces-tools.js");
    const names = tools.map((t) => t.name).filter((n) => /^spaces-(workflow|flow)/.test(n)).join(" ");
    expect(names).toContain("spaces-workflow-save");
    expect(names).not.toMatch(/activate|approve|reject|resume|revoke|submit/);
    expect(names).not.toMatch(/credential-(update|replace|get)/);
  });

  it("stays a small set: one tool per job, for both kinds of workflow", async () => {
    const { tools } = await import("./xyne-spaces-tools.js");
    expect(tools.map((t) => t.name).filter((n) => /^spaces-(workflows-|workflow-(?!stats$)|flow-)/.test(n))).toHaveLength(11);
  });

  it("loads a field's choices through the options route, as a step by default", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ options: [{ value: "c1", label: "General" }] });
    expect((await text("spaces-workflow-schema", { kind: "options", type: "SEND_MESSAGE", field: "channelId", folderId: "f1" })).text).toContain("General");
    const [path, init] = mocks.spacesFetch.mock.calls[0] ?? [];
    expect(path).toBe("/api/workflows-v2/claw/schema/steps/SEND_MESSAGE/options");
    expect(JSON.parse((init as { body: string }).body)).toEqual({ field: "channelId", folderId: "f1" });
  });

  it("creates a folder, and moves one to the top level", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ id: "f9", name: "Ops" }).mockResolvedValueOnce({ updated: true });
    // Through the approval-gated save, which answers an approved call with its facts alone.
    const made = await text("spaces-workflow-save", { folder: { name: "Ops" } });
    expect(made.text).toContain("f9");
    expect(made.meta).toEqual({ facts: { id: "f9", kind: "workflow-folder" } });
    await text("spaces-workflow-save", { folder: { id: "f9", topLevel: true } });
    const [path, init] = mocks.spacesFetch.mock.calls[1] ?? [];
    expect(path).toBe("/api/workflows-v2/claw/folders/f9");
    expect(init).toEqual({ method: "PUT", body: JSON.stringify({ parentId: null }) });
  });

  it("names what a write made in its facts, the only part an approved call answers with", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ id: "w1", liveVersion: 1 }).mockResolvedValueOnce({ executionId: "e7" }).mockResolvedValueOnce({ name: "gh", credType: "pat", authType: "token", status: "ACTIVE" });
    expect((await text("spaces-workflow-run", { workflowId: "w1" })).meta).toEqual({ facts: { id: "e7", kind: "workflow-run" } });
    expect((await text("spaces-workflow-credential-create", { name: "gh", credType: "pat", values: { token: "x" } })).meta).toEqual({ facts: { id: "gh", kind: "workflow-credential" } });
  });

  it("reads run analytics from the metric's own route", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ topErrors: [] });
    await text("spaces-workflow-analytics", { metric: "top-errors", folderId: "f1" });
    expect(mocks.spacesFetch.mock.calls[0]?.[0]).toMatch(/^\/api\/workflows-v2\/claw\/analytics\/top-errors\?since=.+&folderId=f1&limit=5$/);
  });

  it("lists by name, reading the name out of metadata", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({
      workflows: [
        { id: "w1", status: "ACTIVE", eventType: "MANUAL", folderId: "f1", config: null, metadata: '{"name":"Triage"}', summary: null },
        { id: "w2", status: "DRAFT", eventType: "CRON", folderId: "f1", config: null, metadata: '{"name":"Other"}', summary: null },
      ],
    });
    const r = await text("spaces-workflows-list", { nameContains: "triage" });
    expect(r.text).toContain("w1 — Triage [ACTIVE]");
    expect(r.text).not.toContain("w2");
    expect(mocks.spacesFetch.mock.calls[0]?.[0]).toBe("/api/workflows-v2/claw/workflows?view=summary&limit=25");
  });

  it("scans on to the next page for a name that is not on the first", async () => {
    mocks.spacesFetch
      .mockResolvedValueOnce({ workflows: [{ id: "w1", status: "ACTIVE", eventType: "MANUAL", folderId: "f", config: null, metadata: '{"name":"A"}', summary: null }], nextCursor: "c2" })
      .mockResolvedValueOnce({ workflows: [{ id: "w2", status: "ACTIVE", eventType: "MANUAL", folderId: "f", config: null, metadata: '{"name":"Triage"}', summary: null }] });
    const r = await text("spaces-workflows-list", { nameContains: "triage" });
    expect(r.text).toContain("w2 — Triage");
    expect(mocks.spacesFetch.mock.calls[1]?.[0]).toContain("cursor=c2");
  });

  it("keeps a long run's detail to one budget and names the steps it leaves out", async () => {
    const steps = Array.from({ length: 60 }, (_, i) => ({ stepName: `s${i}`, status: "COMPLETED", executorType: "CODE", data: JSON.stringify({ out: "y".repeat(5000) }) }));
    mocks.spacesFetch.mockResolvedValueOnce({ id: "e1", workflowId: "w1", status: "COMPLETED", createdAt: "t", steps });
    const r = (await text("spaces-workflow-runs", { executionId: "e1" })).text;
    expect(r.length).toBeLessThan(60_000);
    expect(r).toContain("### s49 [COMPLETED]");
    expect(r).toContain("not shown (read one with stepName): s50 [COMPLETED]");
  });

  it("lists runs of a day: `to` as the cursor, stopping at the first run older than `from`, with end time and duration", async () => {
    const run = (id: string, status: string, createdAt: string, updatedAt: string) => ({ id, workflowId: "w1", workflowName: "Triage", status, createdAt, updatedAt });
    mocks.spacesFetch.mockResolvedValueOnce({
      items: [run("e3", "FAILED", "2026-12-14T10:00:00.000Z", "2026-12-14T10:00:30.000Z"), run("e2", "FAILED", "2026-12-13T23:00:00.000Z", "2026-12-13T23:00:01.000Z"), run("e1", "FAILED", "2026-12-13T18:00:00.000Z", "2026-12-13T18:00:01.000Z")],
      nextCursor: "older",
    });
    // A date alone is IST midnight, so 23:00 UTC on the 13th (04:30 IST on the 14th) is inside the day.
    const r = await text("spaces-workflow-runs", { status: "failed", from: "2026-12-14", to: "2026-12-15" });
    const cursor = Buffer.from(String(Date.parse("2026-12-14T18:30:00Z"))).toString("base64");
    expect(mocks.spacesFetch.mock.calls[0]?.[0]).toBe(`/api/workflows-v2/claw/executions?limit=25&status=FAILED&cursor=${encodeURIComponent(cursor)}`);
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(1);
    expect(r.text).toContain("2 run(s) (FAILED 2)");
    expect(r.text).toContain("e3 — Triage [FAILED] started 2026-12-14T15:30:00+05:30 · ended 2026-12-14T15:30:30+05:30 · took 30.0s");
    expect(r.text).toContain("e2 — Triage [FAILED] started 2026-12-14T04:30:00+05:30");
    expect(r.text).not.toContain("e1");
    expect(r.text).not.toContain("nextCursor");
  });

  it("refuses a status no run has, which the backend would answer with no runs", async () => {
    const r = await text("spaces-workflow-runs", { status: "SUCCESS" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("COMPLETED");
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
  });

  it("adds the runs of a window up: counts, success rate and durations of the finished ones", async () => {
    const run = (id: string, status: string, seconds: number) => ({ id, workflowId: "w1", workflowName: "Triage", status, createdAt: "2026-12-14T10:00:00.000Z", updatedAt: new Date(Date.parse("2026-12-14T10:00:00.000Z") + seconds * 1000).toISOString() });
    mocks.spacesFetch.mockResolvedValueOnce({ items: [run("e1", "COMPLETED", 10), run("e2", "COMPLETED", 20), run("e3", "FAILED", 60), run("e4", "RUNNING", 5)] });
    const r = await text("spaces-workflow-analytics", { metric: "runs", workflowId: "w1", from: "2026-12-14", to: "2026-12-15" });
    expect(mocks.spacesFetch.mock.calls[0]?.[0]).toContain("/executions?limit=200&workflowId=w1&cursor=");
    expect(r.text).toContain("total 4 · COMPLETED 2 · FAILED 1 · RUNNING 1");
    expect(r.text).toContain("success rate: 67% (COMPLETED of 3 finished)");
    expect(r.text).toContain("avg 30.0s · median 20.0s · p90 1.0m · min 10.0s · max 1.0m (3 finished)");
    expect(r.text).toContain("Runs started from 2026-12-14T00:00:00+05:30 to 2026-12-15T00:00:00+05:30");
    expect(r.text).toContain("- 2026-12-14: 4");
    expect(r.text).not.toContain("NOT THE WHOLE WINDOW");
  });

  it("reads and shows times in another zone when asked, and refuses one that is not a zone", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ items: [{ id: "e1", workflowId: "w1", status: "RUNNING", createdAt: "2026-12-14T10:00:00.000Z" }] });
    const r = await text("spaces-workflow-runs", { from: "2026-12-14T09:00", timeZone: "UTC" });
    expect(r.text).toContain("started 2026-12-14T10:00:00+00:00");
    expect((await text("spaces-workflow-runs", { timeZone: "Mars/Phobos" })).isError).toBe(true);
  });

  it("refuses an end date on a metric that always runs up to now", async () => {
    expect((await text("spaces-workflow-analytics", { metric: "summary", from: "1969-12-01", to: "1969-12-02" })).isError).toBe(true);
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
  });

  it("reads a whole config without clipping it", async () => {
    const config = { trigger: { type: "MANUAL" }, steps: [{ id: "a", type: "CODE", config: { code: "x".repeat(30_000) } }] };
    mocks.spacesFetch.mockResolvedValueOnce({ id: "w1", status: "DRAFT", eventType: "MANUAL", folderId: "f", metadata: '{"name":"N"}', summary: null, config: JSON.stringify(config) });
    expect((await text("spaces-workflow-get", { workflowId: "w1" })).text).toContain("x".repeat(30_000));
  });

  it("creates through POST /workflows with the folder and config", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ id: "w9", status: "DRAFT", metadata: '{"name":"N"}' });
    const config = { trigger: { type: "MANUAL" }, steps: [] };
    expect((await text("spaces-workflow-save", { name: "N", folderId: "f1", config })).text).toContain("Created workflow w9");
    const [path, init] = mocks.spacesFetch.mock.calls[0] ?? [];
    expect(path).toBe("/api/workflows-v2/claw/workflows");
    expect(JSON.parse((init as { body: string }).body)).toEqual({ name: "N", folderId: "f1", config });
  });

  it("refuses an update that changes nothing, without calling the backend", async () => {
    expect((await text("spaces-workflow-save", { workflowId: "w1" })).isError).toBe(true);
    expect(mocks.spacesFetch).not.toHaveBeenCalled();
  });

  it("shows a failing step's error first, even when its data is large", async () => {
    const data = JSON.stringify({ type: "CODE", input: "i".repeat(5000), error: "boom at step" });
    mocks.spacesFetch.mockResolvedValueOnce({ id: "e1", workflowId: "w1", status: "FAILED", createdAt: "t", steps: [{ stepName: "a", status: "FAILED", executorType: "CODE", data }, { stepName: "b", status: "OK", executorType: "CODE", data: "{}" }] });
    const r = await text("spaces-workflow-runs", { executionId: "e1", onlyFailedSteps: true });
    expect(r.text).toContain("ERROR: boom at step");
    expect(r.text).toContain("1 of 2 step(s) shown");
  });

  it("creates a credential by POST only, and never echoes the secret", async () => {
    mocks.spacesFetch.mockResolvedValueOnce({ name: "gh", credType: "pat", authType: "bearer", status: "ACTIVE" });
    const r = await text("spaces-workflow-credential-create", { name: "gh", credType: "pat", values: { token: "s3cr3t" } });
    expect(r.text).not.toContain("s3cr3t");
    expect((mocks.spacesFetch.mock.calls[0]?.[1] as { method: string }).method).toBe("POST");
  });

  it("returns a refusal as the tool's error, with the HTTP status", async () => {
    mocks.spacesFetch.mockRejectedValueOnce(Object.assign(new Error("Spaces API 409: name taken"), { status: 409 }));
    const r = await text("spaces-workflow-credential-create", { name: "gh", credType: "pat", values: { token: "x" } });
    expect(r.isError).toBe(true);
    expect(r.meta).toEqual({ httpStatus: 409 });
  });
});

describe("flow tools", () => {
  const record = (config: unknown) => ({ id: "w1", status: "DRAFT", metadata: '{"name":"Flow"}', config: JSON.stringify(config) });
  const call = async (name: string, args: Record<string, unknown>) => (await loadTool(name)).handler(args, ctx);

  it("creates from the template and answers with its screens", async () => {
    mocks.spacesFetch.mockImplementationOnce(async (_p: string, init: { body: string }) => record(JSON.parse(init.body).config));
    const r = await call("spaces-workflow-save", { name: "Flow", folderId: "f1", conversational: { title: "Support" } });
    expect(r.isError).toBeUndefined();
    expect(r.content[0]?.text).toContain("Support");
    expect(JSON.parse(mocks.spacesFetch.mock.calls[0]?.[1].body).metadata).toEqual(createConversationalFlow().metadata);
  });

  it("adds a screen and saves only the new config, with PUT", async () => {
    mocks.spacesFetch.mockResolvedValueOnce(record(createConversationalFlow({ title: "Support" }).config));
    mocks.spacesFetch.mockImplementationOnce(async (_p: string, init: { body: string }) => record(JSON.parse(init.body).config));
    const r = await call("spaces-flow-edit", { workflowId: "w1", action: "screen.add", title: "Billing", parent: "start", type: "message" });
    expect(r.isError).toBeUndefined();
    expect(r.content[0]?.text).toContain("Billing");
    const put = mocks.spacesFetch.mock.calls[1]?.[1];
    expect(put.method).toBe("PUT");
    expect(Object.keys(JSON.parse(put.body))).toEqual(["config"]);
  });

  it("shows a flow too large to read as an outline, and the screens asked for in full", async () => {
    const big = createConversationalFlow({ title: "Support", greeting: "g".repeat(50_000) }).config;
    mocks.spacesFetch.mockResolvedValueOnce(record(big)).mockResolvedValueOnce(record(big));
    const outline = (await call("spaces-workflow-get", { workflowId: "w1" })).content[0]?.text ?? "";
    expect(outline).toContain("- start — ");
    expect(outline.length).toBeLessThan(2000);
    const one = (await call("spaces-workflow-get", { workflowId: "w1", screenIds: ["start"] })).content[0]?.text ?? "";
    expect(one).toContain("## start — ");
    expect(one).toContain("g".repeat(1000));
  });

  it("changes one thing about a lookup and keeps the rest, never showing a header's value", async () => {
    let stored: unknown = createConversationalFlow({ title: "Support" }).config;
    // Two edits: each a read, then a PUT of the new config.
    for (let i = 0; i < 4; i++)
      mocks.spacesFetch.mockImplementationOnce(async (_p: string, init?: { method?: string; body: string }) => {
        if (init?.method === "PUT") stored = JSON.parse(init.body).config;
        return record(stored);
      });
    const added = await call("spaces-flow-edit", { workflowId: "w1", action: "call.add", screenId: "start", title: "Ride", request: { method: "GET", url: "https://a.test/one", headers: { token: "s3cr3t-value" } } });
    const callId = /Made: call ([^\s.]+)/.exec(added.content[0]?.text ?? "")?.[1];
    const r = await call("spaces-flow-edit", { workflowId: "w1", action: "call.set", callId, request: { url: "https://a.test/two" } });
    expect(r.content[0]?.text).toContain("Ride GET https://a.test/two");
    expect(r.content[0]?.text).toContain("headers token");
    expect(r.content[0]?.text).not.toContain("s3cr3t-value");
    expect(JSON.stringify(stored)).toContain("s3cr3t-value");
    expect(added._meta).toEqual({ facts: { id: `call ${callId}`, kind: "made in the flow" } });
    // Dropping the last header removes it, and a long literal query value is not shown.
    mocks.spacesFetch.mockImplementation(async (_p: string, init?: { method?: string; body: string }) => {
      if (init?.method === "PUT") stored = JSON.parse(init.body).config;
      return record(stored);
    });
    const dropped = await call("spaces-flow-edit", { workflowId: "w1", action: "call.set", callId, request: { url: "https://a.test/two?api_key=sk_live_0123456789&limit=10&id={{trigger.context.rideId}}", headers: { token: null } } });
    expect(JSON.stringify(stored)).not.toContain("s3cr3t-value");
    expect(JSON.stringify(stored)).not.toContain('"token"');
    expect(dropped.content[0]?.text).toContain("https://a.test/two?api_key=…&limit=10&id={{trigger.context.rideId}}");
    // A value of the wrong type is refused, not saved as given.
    expect((await call("spaces-flow-edit", { workflowId: "w1", action: "screen.set-says", promptId: "ask_start", says: "Hello" })).isError).toBe(true);
    expect((await call("spaces-flow-edit", { workflowId: "w1", action: "option.set-way-back", screenId: "start", on: "false" })).isError).toBe(true);
    mocks.spacesFetch.mockReset();
  });

  it("shows an option's condition, so it can be read before it is changed", async () => {
    const when = { variable: "{{trigger.context.plan}}", operator: "exists" };
    let stored: unknown = createConversationalFlow({ title: "Support" }).config;
    for (let i = 0; i < 4; i++)
      mocks.spacesFetch.mockImplementationOnce(async (_p: string, init?: { method?: string; body: string }) => {
        if (init?.method === "PUT") stored = JSON.parse(init.body).config;
        return record(stored);
      });
    await call("spaces-flow-edit", { workflowId: "w1", action: "option.add", promptId: "ask_start", label: "Finish", screen: "done" });
    const r = await call("spaces-flow-edit", { workflowId: "w1", action: "option.set-condition", promptId: "ask_start", index: 0, when });
    expect(r.content[0]?.text).toContain(`when ${JSON.stringify(when)}`);
  });

  it("starts a conversation only through the approved run tool, and reads its turns without one", async () => {
    const turn = {
      conversationId: "c1",
      turnId: "t1",
      status: "awaiting_reply",
      messages: [{ role: "assistant", source: "flow", text: "How can I help?" }],
      reply: { options: [{ id: "o1", label: "Billing", kind: "next" }], text: { allowed: true } },
      events: [],
    };
    // Nothing published yet: the conversation runs the draft.
    mocks.spacesFetch.mockResolvedValueOnce({ id: "w1", liveVersion: null }).mockResolvedValue(turn);
    // The start answers an approved call with the conversation's id alone.
    const started = await call("spaces-workflow-run", { action: "start-conversation", workflowId: "w1", context: { plan: "pro" } });
    expect(started._meta).toEqual({ facts: { id: "c1", kind: "workflow-conversation" } });
    expect(mocks.spacesFetch.mock.calls[1]?.[0]).toContain("/conversations?draft=1");
    expect(JSON.parse(mocks.spacesFetch.mock.calls[1]?.[1].body)).toEqual({ stream: false, workflowId: "w1", context: { plan: "pro" } });
    // Reading the open turn: the conversation's id and nothing else.
    const r = (await call("spaces-flow-converse", { conversationId: "c1" })).content[0]?.text ?? "";
    expect(r).toContain("conversation c1 [awaiting_reply] turnId=t1");
    expect(r).toContain("choice o1 — Billing");
    expect(JSON.parse(mocks.spacesFetch.mock.calls[2]?.[1].body)).toEqual({ stream: false, conversationId: "c1" });
    // Converse cannot start one, and an answer without its turn would be ignored by the backend: both refused here.
    expect((await call("spaces-flow-converse", { workflowId: "w1" })).isError).toBe(true);
    expect((await call("spaces-flow-converse", { conversationId: "c1", choice: "o1" })).isError).toBe(true);
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(3);
    mocks.spacesFetch.mockReset();
  });

  it("refuses a workflow that is not a conversational flow, saving nothing", async () => {
    mocks.spacesFetch.mockResolvedValueOnce(record({ trigger: { type: "MANUAL" }, steps: [] }));
    expect((await call("spaces-flow-edit", { workflowId: "w1", action: "screen.rename", screenId: "x", title: "y" })).isError).toBe(true);
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(1);
  });

  it("returns the SDK's own message for a bad edit, saving nothing", async () => {
    mocks.spacesFetch.mockResolvedValueOnce(record(createConversationalFlow().config));
    const r = await call("spaces-flow-edit", { workflowId: "w1", action: "screen.rename", screenId: "nope", title: "y" });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toContain("nope");
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a non-integer index instead of moving an option to the top", async () => {
    mocks.spacesFetch.mockResolvedValueOnce(record(createConversationalFlow().config));
    const r = await call("spaces-flow-edit", { workflowId: "w1", action: "option.move", promptId: "p", from: 0, toIndex: "x" });
    expect(r.isError).toBe(true);
    expect(r.content[0]?.text).toContain("whole number");
    expect(mocks.spacesFetch).toHaveBeenCalledTimes(1);
  });
});
