/** A draft agent's prompt: off its card, on its request, and what approval gives the agent it makes. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const DRAFT = "⟦text:t_000000000000000000000001⟧";
const PROMPT = "⟦text:t_000000000000000000000002⟧";

const m = vi.hoisted(() => ({
  request: {} as Record<string, unknown>,
  agents: new Map<string, Record<string, unknown>>(),
  created: vi.fn(),
  removed: vi.fn(async () => undefined),
  reverted: vi.fn(async () => undefined),
  copy: vi.fn(),
  store: vi.fn(),
  version: vi.fn(async () => undefined),
}));

vi.mock("../repositories/index.js", () => ({
  agentRequestRepository: {
    findById: async () => m.request,
    claimPendingAgentCreate: async () => ({ count: 1 }),
    recordAgentCreateResult: async () => undefined,
    revertAgentCreateToPending: m.reverted,
  },
  agentRepository: {
    findBySlug: async () => null,
    findById: async (id: string) => m.agents.get(id) ?? null,
    listVisible: async () => [],
    create: m.created,
    delete: m.removed,
    createAndActivatePromptVersion: m.version,
  },
  skillRepository: {},
}));
vi.mock("../routes/tools.js", () => ({ buildAvailableToolsCatalog: async () => ({ subagents: [], integrations: [], customGroups: [] }) }));
vi.mock("./connector-availability.js", () => ({ availableServerTypesSafe: async () => new Set() }));
vi.mock("./audit.js", () => ({ writeAuditLog: async () => undefined }));
vi.mock("../middleware/agent-acl.js", () => ({ isAgentAdmin: async () => false }));
vi.mock("./data-plane.js", async (original) => ({
  ...(await original<typeof import("./data-plane.js")>()),
  ensureText: async () => ({ id: "t_000000000000000000000001" }),
  copyText: m.copy,
  storeText: m.store,
  deleteTexts: async () => undefined,
}));

const { draftPromptOf, parseAgentDraftEdits, resolveAgentDraft } = await import("./agent-card.js");
const { storedValueOk } = await import("../db.js");
const { withoutDraftPrompt } = await import("./transit.js");

const rowId = `c${"0".repeat(24)}`;
const sealed = { box: { keyId: "k1", epk: "e", sealed: "s" }, deviceSignature: "a.b.c" };

beforeEach(() => {
  vi.clearAllMocks();
  m.agents.clear();
  m.created.mockImplementation(async (d: { id?: string }) => ({ id: d.id ?? "agent-1" }));
  m.copy.mockResolvedValue({ id: "t_2", marker: PROMPT });
  m.store.mockResolvedValue({ id: "t_2", marker: PROMPT });
  m.request = {
    id: "req-1", orgId: "org-1", requesterId: "user-1", requestType: "agent_create", status: "pending",
    proposedContent: JSON.stringify({ name: "Digest", slug: "digest", systemPrompt: DRAFT, tools: [] }),
  };
});

describe("approving a draft", () => {
  it("gives the agent tools and providers only, whatever config the draft names", async () => {
    m.request["proposedContent"] = JSON.stringify({ name: "Digest", slug: "digest", systemPrompt: DRAFT, tools: [], planModePrompt: PROMPT, config: { planModePrompt: PROMPT } });
    expect(await resolveAgentDraft("req-1", "user-1", "approve")).toMatchObject({ ok: true, status: "approved" });
    const { config } = m.created.mock.calls[0]![0] as { config: Record<string, unknown> };
    expect(Object.keys(config)).toEqual(["tools", "revision"]);
    expect(JSON.stringify(config)).not.toContain("⟦text:");
  });

  it("copies the draft's text when its prompt was not retyped", async () => {
    const result = await resolveAgentDraft("req-1", "user-1", "approve", undefined, undefined, parseAgentDraftEdits({ name: "Daily digest" }));
    expect(result).toMatchObject({ ok: true, status: "approved" });
    expect(m.copy).toHaveBeenCalledOnce();
    expect(m.store).not.toHaveBeenCalled();
    expect(result.ok && result.identity).not.toHaveProperty("systemPrompt");
  });

  it("makes the agent with the row a retyped prompt was sealed for, and stores the box as it came", async () => {
    const result = await resolveAgentDraft("req-1", "user-1", "approve", undefined, undefined, parseAgentDraftEdits({ id: rowId, systemPrompt: sealed }));
    expect(result).toMatchObject({ ok: true, status: "approved" });
    expect(m.created.mock.calls[0]![0]).toMatchObject({ id: rowId, systemPrompt: "" });
    expect(m.copy).not.toHaveBeenCalled();
    expect(m.store).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1" }, "agent-prompt", { orgId: "org-1", agentId: rowId }, sealed);
  });

  it("leaves the draft pending when a retyped prompt comes as text", async () => {
    const result = await resolveAgentDraft("req-1", "user-1", "approve", undefined, undefined, parseAgentDraftEdits({ systemPrompt: "Be brief" }));
    expect(result).toMatchObject({ ok: false, code: 400, retryable: true });
    expect(m.created).not.toHaveBeenCalled();
  });

  it("shows no prompt on a declined card, or on one decided before", async () => {
    const declined = await resolveAgentDraft("req-1", "user-1", "reject");
    m.request["status"] = "approved";
    const replayed = await resolveAgentDraft("req-1", "user-1", "approve");
    for (const r of [declined, replayed]) expect(r.ok && r.identity).not.toHaveProperty("systemPrompt");
  });
});

describe("a draft whose description is sealed", () => {
  const draft = (edits?: ReturnType<typeof parseAgentDraftEdits>) => {
    m.request["proposedContent"] = JSON.stringify({ name: "Digest", slug: "digest", description: `sealed:r_${"a".repeat(24)}`, systemPrompt: DRAFT, tools: [] });
    return resolveAgentDraft("req-1", "user-1", "approve", undefined, undefined, edits);
  };

  it("makes the agent with the description the approver's browser sent", async () => {
    await draft(parseAgentDraftEdits({ description: "A daily digest" }));
    expect(m.created.mock.calls[0]![0]).toMatchObject({ description: "A daily digest" });
  });

  it("makes it without one, and says so, when none came", async () => {
    const outcome = await draft();
    expect(m.created.mock.calls[0]![0]).toMatchObject({ description: "" });
    expect(JSON.stringify(outcome)).toContain("Add it on the agent's page.");
  });
});

describe("draftPromptOf", () => {
  it("is the draft's marker until there is an agent, then the agent's", async () => {
    expect(await draftPromptOf(m.request as never)).toBe(DRAFT);
    m.agents.set("agent-1", { id: "agent-1", systemPrompt: PROMPT });
    expect(await draftPromptOf({ ...m.request, resultAgentId: "agent-1" } as never)).toBe(PROMPT);
  });

  it("is nothing for another kind of request", async () => {
    expect(await draftPromptOf({ ...m.request, requestType: "clone" } as never)).toBeNull();
  });
});

describe("a stored agent card", () => {
  const card = (variant: string, agent: object) => ({
    screenId: "agent-card-req-1",
    components: [{ id: "agent", type: "agent", props: { variant, phase: "pending", agent: { name: "Digest", slug: "digest", ...agent } } }],
  });
  const ok = (flow: unknown) => storedValueOk("ChatMessage", "uiFlows", [flow]);

  it("is refused while a draft holds a prompt", () => {
    expect(ok(card("draft", { systemPrompt: "Be brief" }))).toBe(false);
    expect(ok(card("draft", { systemPrompt: "" }))).toBe(true);
    expect(ok(card("draft", {}))).toBe(true);
    expect(ok(card("profile", { systemPrompt: "Be brief" }))).toBe(true);
  });

  it("loses only the prompt when it is written again", () => {
    expect(withoutDraftPrompt(card("draft", { systemPrompt: "Be brief" }))).toEqual(card("draft", {}));
    const profile = card("profile", { systemPrompt: "Be brief" });
    expect(withoutDraftPrompt(profile)).toBe(profile);
  });
});
