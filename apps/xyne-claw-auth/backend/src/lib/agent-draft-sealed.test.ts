/** A drafted agent's sealed free text: what its request and its card hold. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const id = (n: number) => `r_${String(n).padStart(24, "0")}`;
const ref = (n: number) => `⟦ref:${id(n)}⟧`;
const DRAFT = "⟦text:t_000000000000000000000001⟧";

const m = vi.hoisted(() => ({ put: vi.fn(), content: [] as string[] }));
vi.mock("../db.js", () => ({ prisma: { agentRequest: { update: async ({ data }: { data: { proposedContent: string } }) => void m.content.push(data.proposedContent) } } }));
vi.mock("../repositories/index.js", () => ({ agentRepository: { findBySlug: async () => null, listVisible: async () => [] }, skillRepository: {} }));
vi.mock("../repositories/agentRequestRepository.js", () => ({
  agentRequestRepository: { supersedeAndCreateAgentCreate: async (d: { proposedContent: string }) => { m.content.push(d.proposedContent); return { request: { id: "req-1" }, supersededCount: 0, supersededIds: [] }; } },
}));
vi.mock("../routes/tools.js", () => ({ buildAvailableToolsCatalog: async () => ({ subagents: [], integrations: [], customGroups: [] }) }));
vi.mock("./connector-availability.js", () => ({ availableServerTypesSafe: async () => new Set() }));
vi.mock("./data-plane.js", async (original) => ({
  ...(await original<typeof import("./data-plane.js")>()),
  putText: m.put,
  heldOwnerOfRun: async (run: { orgId: string; userId: string; agentSlug: string; conversationId: string }) => ({ orgId: run.orgId, userId: run.userId, agentId: `id-of-${run.agentSlug}`, conversationId: run.conversationId }),
}));

const { createAgentDraftRequest, prepareAgentDraftCard } = await import("./agent-card-render.js");

const spec = { name: "Triage", slug: "triage", tools: [] };
const at = { agentSlug: "helper", orgId: "o1", userId: "u1", conversationId: "conv-1", channelId: "", spacesAppId: "" };
const owner = { orgId: "o1", userId: "u1", agentId: "id-of-helper", conversationId: "conv-1" };

beforeEach(() => { vi.clearAllMocks(); m.content.length = 0; m.put.mockResolvedValue({ marker: DRAFT }); });

describe("prepareAgentDraftCard", () => {
  it("moves a proposed prompt to its draft unread, and shows the rest sealed", async () => {
    const card = await prepareAgentDraftCard({ ...spec, description: ref(1), systemPrompt: ref(2), summary: ref(3) } as never, at);
    if (!card.ok) throw new Error(card.message);
    expect(m.put.mock.calls[0]![1].source).toEqual({ call: { tool: "propose-agent", systemPrompt: ref(2), owner } });
    expect(JSON.parse(m.content.at(-1)!)).toMatchObject({ description: `sealed:${id(1)}`, summary: `sealed:${id(3)}`, systemPrompt: DRAFT });
    expect(JSON.stringify(card.flow)).toContain(`sealed:${id(1)}`);
    expect(JSON.stringify(card.flow)).not.toContain("⟦ref:");
    expect(card.leadIn).toContain(ref(3));
  });

  it("takes a create-agent action's card texts the same way", async () => {
    const card = await prepareAgentDraftCard({ ...spec, description: `sealed:${id(1)}`, systemPrompt: `sealed:${id(2)}`, summary: `sealed:${id(3)}` } as never, at);
    if (!card.ok) throw new Error(card.message);
    expect(m.put.mock.calls[0]![1].source).toEqual({ call: { tool: "create-agent", systemPrompt: `sealed:${id(2)}`, owner } });
    expect(card.leadIn).toContain(ref(3));
  });

  it("takes them from its run's conversation when it is posted in another", async () => {
    const card = await prepareAgentDraftCard({ ...spec, description: ref(1), systemPrompt: ref(2) } as never, { ...at, runConversationId: "run-conv" });
    if (!card.ok) throw new Error(card.message);
    expect(m.put.mock.calls[0]![1].source).toMatchObject({ call: { owner: { ...owner, conversationId: "run-conv" } } });
    expect(card.flow.data).toMatchObject({ conversationId: "conv-1", runConversationId: "run-conv" });
  });

  it("never stores a sealed prompt as the text of one", async () => {
    await createAgentDraftRequest({ ...spec, description: "", systemPrompt: ref(2) } as never, "u1", "o1").catch(() => undefined);
    expect(m.put.mock.calls[0]![1].source).toEqual({ call: { tool: "propose-agent", systemPrompt: ref(2), owner: undefined } });
  });

  it("stores a prompt that came as text as one", async () => {
    await prepareAgentDraftCard({ ...spec, description: "Sorts", systemPrompt: "You sort tickets." } as never, at);
    expect(m.put.mock.calls[0]![1].source).toEqual({ plain: "You sort tickets.", reason: "agent-builder" });
  });
});
