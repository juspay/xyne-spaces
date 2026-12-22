import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));

const { agentOwnedRunAgent, ownTextOnly } = await import("./runs.js");

const row = (userId: string, agentSlug: string) => ({ userId, agentSlug, task: "secret", sessionId: `${userId}-${agentSlug}` });

describe("by-agent run text (ownTextOnly)", () => {
  it("a person's run keeps the text of their own runs only", () => {
    const out = ownTextOnly([row("a", "helper"), row("b", "helper")], ["a"]);
    expect(out.map((r) => r.task)).toEqual(["secret", null]);
  });

  it("an agent-owned run keeps text only for its own agent's agent-owned runs", () => {
    const p = { kind: "run" as const, userId: "agent", ids: ["agent"], orgId: "org-1", sessionId: "s", agentSlug: "helper" };
    const own = agentOwnedRunAgent(p);
    expect(ownTextOnly([row("agent", "helper")], ["agent"], own)[0]).toHaveProperty("task", "secret");
    expect(ownTextOnly([row("agent", "other")], ["agent"], own)[0]?.task).toBeNull();
    expect(ownTextOnly([row("agent", "other")], ["agent"], agentOwnedRunAgent({ ...p, agentSlug: undefined }))[0]?.task).toBeNull();
    expect(agentOwnedRunAgent({ ...p, userId: "a", ids: ["a"] })).toBeUndefined();
  });
});
