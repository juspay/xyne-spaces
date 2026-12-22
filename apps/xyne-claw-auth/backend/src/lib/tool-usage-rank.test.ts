import { describe, expect, it, vi } from "vitest";

vi.mock("../repositories/agentRunRepository.js", () => ({
  agentRunRepository: { toolsUsedSince: vi.fn(), toolsUsedSinceInOrg: vi.fn() },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }));

import { currentPrincipal, grantsFor, runAs } from "../acl/principal.js";
import { agentRunRepository } from "../repositories/agentRunRepository.js";
import { createToolUsageRankCache, rankToolsByRuns, TOOL_USAGE_RANK_LIMIT, TOOL_USAGE_WINDOW_MS, toolUsageRankFor, wantsToolUsageRank } from "./tool-usage-rank.js";

describe("tool usage rank cache", () => {
  it("asks for the last 7 days and caches per agent for an hour", async () => {
    let t = 1_000_000_000_000;
    const load = vi.fn().mockResolvedValue(["sandbox-run", "webfetch"]);
    const cache = createToolUsageRankCache(load, () => t);
    expect(await cache.lookup("xyne-spaces-architect", "org1")).toEqual(["sandbox-run", "webfetch"]);
    expect(load).toHaveBeenCalledWith("xyne-spaces-architect", "org1", new Date(t - TOOL_USAGE_WINDOW_MS), TOOL_USAGE_RANK_LIMIT);
    t += 59 * 60 * 1000;
    await cache.lookup("xyne-spaces-architect", "org1");
    expect(load).toHaveBeenCalledTimes(1);
    t += 2 * 60 * 1000;
    await cache.lookup("xyne-spaces-architect", "org1");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps agents and orgs apart", async () => {
    const load = vi.fn(async (slug: string, org: string) => [`${org}/${slug}`]);
    const cache = createToolUsageRankCache(load);
    expect(await cache.lookup("a", "o1")).toEqual(["o1/a"]);
    expect(await cache.lookup("a", "o2")).toEqual(["o2/a"]);
    expect(await cache.lookup("b", "o1")).toEqual(["o1/b"]);
  });

  it("shares one query between concurrent run starts", async () => {
    let release!: (v: string[]) => void;
    const load = vi.fn(() => new Promise<string[]>((r) => (release = r)));
    const cache = createToolUsageRankCache(load);
    const both = Promise.all([cache.lookup("a", "o"), cache.lookup("a", "o")]);
    release(["x"]);
    expect(await both).toEqual([["x"], ["x"]]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("runs without a rank when the query fails, and keeps a stale rank when it has one", async () => {
    let t = 0;
    const load = vi.fn().mockResolvedValueOnce(["old"]).mockRejectedValue(new Error("db down"));
    const cache = createToolUsageRankCache(load, () => t);
    expect(await createToolUsageRankCache(vi.fn().mockRejectedValue(new Error("db down"))).lookup("a", "o")).toEqual([]);
    expect(await cache.lookup("a", "o")).toEqual(["old"]);
    t += 2 * 60 * 60 * 1000;
    expect(await cache.lookup("a", "o")).toEqual(["old"]);
  });

  it("gives up on a slow query instead of holding the run start", async () => {
    vi.useFakeTimers();
    try {
      const cache = createToolUsageRankCache(() => new Promise<string[]>(() => {}));
      const pending = cache.lookup("a", "o");
      await vi.advanceTimersByTimeAsync(1600);
      expect(await pending).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("which runs need the usage rank", () => {
  it("follows the agent's switch", () => {
    expect(wantsToolUsageRank({ active_tool_cap: true }, undefined)).toBe(true);
    expect(wantsToolUsageRank({ subagent_read_tools: true }, undefined)).toBe(false);
    expect(wantsToolUsageRank(undefined, undefined)).toBe(false);
  });

  it("defaults on for orchestrators unless the agent or the run says otherwise", () => {
    expect(wantsToolUsageRank(undefined, undefined, "orchestrator")).toBe(true);
    expect(wantsToolUsageRank(undefined, undefined, "standard")).toBe(false);
    expect(wantsToolUsageRank({ active_tool_cap: false }, undefined, "orchestrator")).toBe(false);
    expect(wantsToolUsageRank(undefined, "-active_tool_cap", "orchestrator")).toBe(false);
  });

  it("lets a per-run spec win over the agent's switch", () => {
    expect(wantsToolUsageRank({ active_tool_cap: true }, "none")).toBe(false);
    expect(wantsToolUsageRank({ active_tool_cap: true }, "all,-active_tool_cap")).toBe(false);
    expect(wantsToolUsageRank(undefined, "all")).toBe(true);
    expect(wantsToolUsageRank(undefined, "+active_tool_cap")).toBe(true);
    expect(wantsToolUsageRank({ active_tool_cap: true }, "jev_tool_sift")).toBe(true);
  });
});

describe("rankToolsByRuns", () => {
  it("counts each tool once per run, most-used first", () => {
    const runs = [
      ["sandbox-run", "sandbox-run", "webfetch"],
      ["sandbox-run", "grafana-query-logs"],
      ["grafana-query-logs"],
      ["grafana-query-logs", "webfetch"],
    ];
    expect(rankToolsByRuns(runs, 10)).toEqual(["grafana-query-logs", "sandbox-run", "webfetch"]);
  });

  it("breaks ties alphabetically and applies the limit", () => {
    const runs = [["zeta", "alpha", "mid"], ["alpha", "mid"], ["zeta"]];
    expect(rankToolsByRuns(runs, 2)).toEqual(["alpha", "mid"]);
  });

  it("ignores empty names and returns nothing for no runs", () => {
    expect(rankToolsByRuns([["", "webfetch"]], 10)).toEqual(["webfetch"]);
    expect(rankToolsByRuns([], 10)).toEqual([]);
  });
});

describe("toolUsageRankFor", () => {
  it("falls back to the org's most-used tools when the agent has no runs yet", async () => {
    vi.mocked(agentRunRepository.toolsUsedSince).mockResolvedValueOnce([]);
    vi.mocked(agentRunRepository.toolsUsedSinceInOrg).mockResolvedValueOnce([["read", "todo-write"], ["read"]]);
    expect(await toolUsageRankFor("brand-new-orchestrator", "org-fallback")).toEqual(["read", "todo-write"]);
  });

  it("keeps the agent's own rank when it has one", async () => {
    vi.mocked(agentRunRepository.toolsUsedSince).mockResolvedValueOnce([["webfetch"]]);
    const inOrg = vi.mocked(agentRunRepository.toolsUsedSinceInOrg);
    inOrg.mockClear();
    expect(await toolUsageRankFor("busy-agent", "org-own")).toEqual(["webfetch"]);
    expect(inOrg).not.toHaveBeenCalled();
  });
});

describe("whose runs the shared rank counts", () => {
  it("the agent's in its org, whoever's run asks: never only that person's, never another org's", async () => {
    const seen: unknown[] = [];
    const record = async () => {
      const p = currentPrincipal();
      seen.push([p?.kind === "run" ? [p.userId, p.orgId, p.agentSlug] : p, grantsFor("AgentRun")]);
      return [];
    };
    vi.mocked(agentRunRepository.toolsUsedSince).mockImplementationOnce(record);
    vi.mocked(agentRunRepository.toolsUsedSinceInOrg).mockImplementationOnce(record);
    const asker = { kind: "user", userId: "u1", ids: ["u1"], orgId: "org-rank" } as const;
    const left = await runAs(asker, async () => { await toolUsageRankFor("agent-rank", "org-rank"); return grantsFor("AgentRun"); });
    expect(seen).toEqual([
      [["agent", "org-rank", "agent-rank"], [{ orgId: "org-rank", agentSlug: "agent-rank" }]],
      [["agent", "org-rank", "*"], [{ orgId: "org-rank" }]],
    ]);
    // Nothing opens for the person whose run asked.
    expect(left).toEqual([]);
  });
});
