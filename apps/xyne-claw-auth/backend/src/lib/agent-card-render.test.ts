import { describe, expect, it, vi } from "vitest";
import { runAs } from "../acl/principal.js";
import { agentVisibleToUser } from "../repositories/agentRepository.js";
import { renderAgentProfileCard, renderAgentProfileListCard, renderAgentSummaryCard } from "./agent-card-render.js";

const agent = vi.hoisted(() => ({
  findFirst: vi.fn(async () => null),
  findMany: vi.fn(async ({ where }: { where: { slug?: { in: string[] }; OR?: { slug?: string }[] } }) =>
    where.slug?.in.includes("helper") && where.OR?.some((rule) => rule.slug === "helper") ? [{ slug: "helper", name: "Helper" }] : []),
  count: vi.fn(async () => 0),
}));
vi.mock("../db.js", () => ({ prisma: { agent } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn() }) }));
vi.mock("../repositories/index.js", () => ({}));
vi.mock("../repositories/agentRequestRepository.js", () => ({}));
vi.mock("../repositories/chatMessageRepository.js", () => ({}));
vi.mock("../routes/tools.js", () => ({}));
vi.mock("./data-plane.js", () => ({}));
vi.mock("./agent-card.js", () => ({}));
vi.mock("./flow-card-delivery.js", () => ({ postFlowCard: async (flow: unknown) => flow }));
vi.mock("../acl/policies/org.js", () => ({ agentAdmin: async () => false }));
vi.mock("../acl/identity.js", () => ({}));

describe("agent card visibility", () => {
  it("shows visible agents and the run’s agent", async () => {
    const id = { orgId: "org", userId: "alice", agentSlug: "helper", channelId: "ch", conversationId: "chat", spacesAppId: undefined };
    const viewer = { kind: "user" as const, userId: id.userId, orgId: id.orgId, ids: ["alice", "alias"] };
    const where = { orgId: id.orgId, ...agentVisibleToUser(viewer.ids) };
    const target = { kind: "spaces" as const, channelId: "ch", conversationId: "chat", spacesAppUserId: "bot", bot: { clawAgentId: "helper" } };
    await runAs(viewer, async () => {
      expect(await renderAgentProfileCard("first", id, target)).toBeNull();
      expect(await renderAgentProfileListCard(["second"], id, target)).toBeNull();
      expect(await renderAgentSummaryCard(id, target)).toBeNull();
    });
    const card = await runAs({ ...viewer, kind: "run", sessionId: "s", agentSlug: "helper" },
      () => renderAgentProfileListCard(["helper", "second"], id, target));
    expect(JSON.stringify(card)).toContain("Helper");
    expect(agent.findFirst).toHaveBeenCalledWith({ where: { ...where, slug: "first" } });
    expect(agent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...where, slug: { in: ["second"] } } }));
    expect(agent.count).toHaveBeenCalledWith({ where: { ...where, enabled: true } });
    expect(agent.count).toHaveBeenCalledWith({ where: { ...where, enabled: true, scope: "global" } });
    expect(agent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ...where, enabled: true } }));
  });
});
