import { describe, expect, it, vi } from "vitest";
import { mdToMrkdwn } from "xyne-claw-shared";
import { formatActionDescription } from "./write-card-render.js";

vi.mock("./agent-update-card.js", () => ({ buildAgentUpdateCardFlow: vi.fn() }));
vi.mock("./flow-card-delivery.js", () => ({ postFlowCard: vi.fn() }));

describe("approval details", () => {
  it.each(["user-send-message", "spaces-create-ticket", "spaces-send-ticket-email", "spaces-schedule-call", "spaces-memory-create", "create-skill"])("lists additional parameters on %s", (tool) => {
    const text = formatActionDescription(tool, { extra: "value", enabled: false, count: 0, clear: null });
    for (const key of ["extra", "enabled", "count", "clear"]) expect(text).toContain(`**${key}:**`);
    expect(text).toContain("value");
  });

  it("shows call recipients, destination and exact times", () => {
    const params = { title: "Planning", startsAt: "2026-03-28T10:00:00Z", endsAt: "2026-03-28T11:00:00Z", channelId: "ch-1", targetUserIds: ["user-a", "user-b"] };
    const text = formatActionDescription("spaces-schedule-call", params);
    for (const value of Object.values(params).flat()) expect(text).toContain(value);
  });

  it.each(["spaces-create-bulk-tickets", "spaces-update-bulk-tickets"])("lists defaults and every ticket on %s", (tool) => {
    const tickets = Array.from({ length: 26 }, (_, i) => ({
      ticketId: `id-${i}`, title: `item-${i}`, description: "x".repeat(250), tags: [`tag-${i}`], extra: `field-${i}`,
    }));
    const text = formatActionDescription(tool, { tickets, defaultStage: "Review", other: "batch" });
    for (const value of ["Review", "batch", "id-25", "item-25", "tag-25", "field-25", "250 characters"]) expect(text).toContain(value);
    expect(text).not.toContain("x".repeat(250));
  });

  it("shows the full length of shortened values", () => {
    const text = formatActionDescription("user-send-message", { content: "x".repeat(350), extra: "y".repeat(20_001) });
    expect(text).toContain("350 characters");
    expect(text).toContain("20001 characters");
  });

  it("closes a shortened message before the next field", () => {
    const content = "```js\n" + "x".repeat(310) + "\n```";
    const text = formatActionDescription("user-send-message", { content, extra: "next" });
    expect(text).toContain("````\n" + content.slice(0, 300) + "\n````\n");
    expect(mdToMrkdwn(text)).toContain("\n*extra:* `next`");
  });

  it("preserves a three-backtick line and subsequent literal text inside a longer fence", () => {
    const body = "first\n```\n**literal**";
    const text = formatActionDescription("spaces-send-ticket-email", { body, ticketId: "t1" });
    expect(mdToMrkdwn(text)).toContain("````\n" + body + "\n````\n*ticketId:* `t1`");
  });

  it("labels bulk defaults and puts short lists and custom fields on individual lines", () => {
    const text = formatActionDescription("spaces-create-bulk-tickets", {
      defaultTags: ["a", "b"], tickets: [{ title: "One", dynamicFields: { Region: "East", Team: "QA" } }],
    });
    expect(text).toContain("Defaults for tickets that omit the corresponding field");
    expect(text).toContain("**defaultTags:** `a, b`");
    expect(text).toContain("**Region:** `East`\n**Team:** `QA`");
  });
});
