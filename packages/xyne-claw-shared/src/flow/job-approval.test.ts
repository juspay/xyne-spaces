import { describe, expect, it } from "vitest";
import { buildScheduledJobApprovalFlow } from "./builder.js";
import { JOB_CARD_ID, scheduledJobOnCard, visibleText } from "./job-approval.js";

const params = {
  scheduledJobId: "job-1", creatorUserId: "u1", scheduleSummary: "Once", postsTo: "a reply in this thread", agentId: "ag-1", agentSlug: "helper",
};

describe("a scheduled job's card", () => {
  it("holds the exact task and context, in the part the dashboard draws itself", () => {
    const task = "Digest\n```then this\n<userid:u1:and that> <https://a.example|https://b.example>";
    const flow = buildScheduledJobApprovalFlow({ ...params, task, context: "&amp; more", label: "Daily\n*Schedule:* never" });
    expect(scheduledJobOnCard(flow, "schedule-approve")).toEqual({ agentId: "ag-1", jobId: "job-1", task, context: "&amp; more", label: "Daily\n*Schedule:* never" });
    expect(scheduledJobOnCard(flow, "schedule-decline")).toBeNull();
    expect(flow.components.filter((c) => c.id === JOB_CARD_ID)).toHaveLength(1);
    const summary = flow.components.find((c) => c.id === "summary")!.props as { content: string };
    expect(summary.content.split("\n")[0]).toBe("*Job:* Daily Schedule: never");
  });

  it("isn't read from a card with two tasks", () => {
    const flow = buildScheduledJobApprovalFlow({ ...params, task: "digest" });
    expect(scheduledJobOnCard({ ...flow, components: [...flow.components, ...flow.components] }, "schedule-approve")).toBeNull();
  });
});

describe("visibleText", () => {
  it("writes out what doesn't show and leaves the rest", () => {
    const plain = "a\n\tb \u{1f469}\u200d\u{1f4bb} \u2764\ufe0f\u200d\u{1f525} \u{1f44d}\u{1f3fd} 1\ufe0f\u20e3 नमस्ते क्\u200dष 한국어";
    expect(visibleText(plain)).toBe(plain);
    for (const c of "\u200d\u3164\u115f\uffa0\u2800\u034f\ufe0f") expect(visibleText(`a${c}b`)).toBe(`a\\u{${c.codePointAt(0)!.toString(16)}}b`);
    expect(visibleText("a\ufe0f\u200db")).toBe("a\\u{fe0f}\\u{200d}b");
    expect(visibleText("१\u200d")).toBe("१\\u{200d}");
    expect(visibleText("a\u202eb\u{e0041}\u{e0100}\u200b")).toBe("a\\u{202e}b\\u{e0041}\\u{e0100}\\u{200b}");
  });
});
