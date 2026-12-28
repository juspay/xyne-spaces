import { describe, expect, it, vi } from "vitest";
import type { AppPrismaClient } from "../db.js";
import { AGENT_RUN_USER } from "./agent-owned-run.js";
import {
  resolveCallableAgentsForRun,
  resolveCallableAgentSpecForOrchestratorCall,
  resolveOrchestratorCallableAgentsForRun,
} from "./callable-agent-resolver.js";

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn() }) }));
vi.mock("../middleware/agent-acl.js", () => ({ isOrgAdmin: async () => true }));
vi.mock("./subagent-resolver.js", () => ({}));
vi.mock("./agent-provider-config.js", () => ({
  resolveAgentProviderConfigs: async () => ({ providerOrder: [], providerConfigs: {} }),
}));

const callee = {
  id: "target", slug: "target", name: "Target", enabled: true, scope: "global", skills: [],
  config: { privacy: { mode: "whitelist", whitelist: ["alice"] } },
};
const open = { ...callee, id: "open", slug: "open", config: {} };
const personal = { ...callee, id: "personal", slug: "personal", scope: "personal" };
const db = {
  user: { findUnique: async () => ({ orgId: "org" }) },
  agent: {
    findUnique: async ({ where }: { where: { orgId_slug: { slug: string } } }) =>
      where.orgId_slug.slug === "caller" ? { id: "caller", orgId: "org", enabled: true, delegationTier: "orchestrator" } : callee,
    findFirst: async () => ({ id: callee.id }),
    findMany: async ({ where, select }: { where: { scope?: unknown }; select?: { config?: boolean } }) => {
      if (!where.scope) return [callee, open];
      expect(select?.config).toBe(true);
      return where.scope === "global" ? [open, callee] : [personal];
    },
  },
  agentDelegationGrant: { findMany: async () => [callee, open, personal].map((a) => ({ calleeAgentId: a.id })) },
} as unknown as AppPrismaClient;

describe("delegated invocation", () => {
  it.each([["alice", true], ["bob", false], [AGENT_RUN_USER, true]] as const)("selects callees for %s", async (runningUserId, allowed) => {
    const opts = { runningUserId, isAdmin: true };
    const standard = await resolveCallableAgentsForRun(db, "caller", ["target", "open"], "org", opts);
    const routed = await resolveOrchestratorCallableAgentsForRun(db, "caller", "org", opts);
    expect(standard.map((s) => s.slug).sort()).toEqual(allowed ? ["open", "target"] : ["open"]);
    expect(routed.map((s) => s.slug).sort()).toEqual(allowed ? ["open", "personal", "target"] : ["open"]);
  });

  it("checks the current global agent list at call time", async () => {
    const resolve = (userId: string) => resolveCallableAgentSpecForOrchestratorCall(db, { callerSlug: "caller", calleeSlug: "target", userId });
    expect(await resolve("bob")).toMatchObject({ status: 403 });
    expect(await resolve("alice")).toMatchObject({ spec: { slug: "target" } });
  });
});
