import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));

const { agentOwnedRunAgent, ownTextOnly, ratingComment, runsRouter } = await import("./runs.js");
const { agentRunRepository } = await import("../repositories/index.js");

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

describe("a rating's comment (ratingComment)", () => {
  const sent = (body: Record<string, unknown>) => ratingComment({ body, headers: { "x-user-id": "u1" } } as never);

  it("none is null, a text is taken, and anything else is told apart from none", () => {
    expect(sent({})).toBeNull();
    expect(sent({ comment: null })).toBeNull();
    expect(sent({ comment: "good" })).toBe("good");
    expect(sent({ comment: { box: "not a box" } })).toBeUndefined();
    expect(sent({ comment: 5 })).toBeUndefined();
  });
});

describe("rating a run (both routes)", () => {
  it("answers 400 to a comment that isn't a text, and writes no rating", async () => {
    const writes = [vi.spyOn(agentRunRepository, "rate"), vi.spyOn(agentRunRepository, "rateByChatMessageId")];
    const layers = runsRouter.stack as unknown as Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }>;
    for (const path of ["/by-message/:chatMessageId/rate", "/:sessionId/rate"]) {
      const answered: unknown[] = [];
      const res = { status: (code: number) => (answered.push(code), res), json: (body: unknown) => answered.push(body) };
      const req = { body: { rating: "up", comment: { box: "not a box" } }, headers: { "x-user-id": "u1" }, params: { chatMessageId: "m1", sessionId: "s1" } };
      await layers.find((l) => l.route?.path === path)!.route!.stack.at(-1)!.handle(req, res);
      expect(answered, path).toEqual([400, { success: false, error: "comment must be a text" }]);
    }
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });
});
