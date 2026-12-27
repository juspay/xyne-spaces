/**
 * The texts in an agent's config on PUT /agents/:slug, PATCH /agents/:slug/design-system and
 * POST /agents: the row gets markers, whatever the caller sent.
 */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : anything),
    apply: () => anything,
  });
  const stub = (extra: Record<string, unknown> = {}) =>
    new Proxy(extra, {
      has: (t, k) => k !== "then" && (k in t || typeof k === "string"),
      get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : anything),
    });
  return {
    stub,
    agent: {} as Record<string, unknown> & { config: Record<string, unknown> },
    skills: vi.fn(),
    service: undefined as string | undefined,
    save: vi.fn(),
    /** Runs between the check at the start of a save and its write. */
    meanwhile: undefined as (() => void) | undefined,
    /** The row as a read after the save finds it. */
    later: undefined as Record<string, unknown> | undefined,
    storeText: vi.fn(),
    deleteTexts: vi.fn(async (..._args: unknown[]) => 1),
  };
});

const write = async (data: Record<string, unknown>) => {
  m.save(structuredClone(data));
  m.agent = { ...m.agent, ...data } as typeof m.agent;
  return m.agent;
};
vi.mock("../repositories/index.js", () => m.stub({
  agentRepository: {
    findBySlug: vi.fn(async (slug: string) => (slug === m.agent["slug"] ? m.agent : null)),
    findById: vi.fn(async () => m.agent),
    findByIdWithSkills: vi.fn(async () => m.later ?? m.agent),
    deleteAllSkills: m.skills,
    replaceCollections: m.skills,
    create: vi.fn(async (data: Record<string, unknown>) => write({ id: "agent-new", orgId: "org-1", ...data })),
    update: vi.fn(async (_slug: string, _org: string, data: Record<string, unknown>) => write(data)),
    createAndActivatePromptVersion: vi.fn(async () => undefined),
  },
  agentShareRepository: { findByAgentAndUser: vi.fn(async () => null) },
}));
vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async () => {
        const edit = m.meanwhile;
        m.meanwhile = undefined;
        edit?.();
        return m.agent;
      }),
      // As Postgres does it: nothing is written when the row changed since it was read.
      updateMany: vi.fn(async ({ where, data }: { where: { updatedAt?: unknown }; data: Record<string, unknown> }) => {
        if (where.updatedAt !== m.agent["updatedAt"]) return { count: 0 };
        await write({ ...data, updatedAt: Number(m.agent["updatedAt"] ?? 0) + 1 });
        return { count: 1 };
      }), delete: vi.fn(async () => undefined) },
    tool: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("../middleware/agent-acl.js", () => m.stub({
  getRequesterId: () => "user-1",
  getOrgId: () => "org-1",
  isAgentAdmin: vi.fn(async () => false),
  isRequestAgentAdmin: vi.fn(async () => false),
}));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../lib/service-assertion.js", () => m.stub({ callerService: () => m.service }));
vi.mock("../lib/data-plane.js", async (original) => ({ ...(await original<typeof import("../lib/data-plane.js")>()), storeText: m.storeText, deleteTexts: m.deleteTexts }));
vi.mock("../agent-proactivity/card.js", async (original) => ({ ...(await original<typeof import("../agent-proactivity/card.js")>()), refreshRoutingCard: vi.fn(async () => undefined) }));
vi.mock("../lib/new-agent-tool-defaults.js", () => m.stub({ DEFAULT_NEW_AGENT_TOOL_SOURCES: [], mergeNewAgentToolDefaults: (config: Record<string, unknown> | undefined) => ({ ...(config ?? {}) }) }));
for (const path of [
  "../acl/policies/agent-run.js", "../acl/policies/agent.js", "../acl/policies/org.js", "../acl/policies/spaces-target.js", "../awakening/lifecycle.js",
  "../crypto.js", "../lib/admin-org-scope.js", "../lib/agent-draft-card.js", "../lib/agent-grants.js", "../lib/agent-run-health.js", "../lib/audit.js",
  "../lib/claude-creds.js", "../lib/claude-models-credential.js", "../lib/codex-creds.js", "../lib/llm-endpoints.js", "../lib/local-harness.js",
  "../lib/mcp-connection-relay.js", "../lib/mcp-credential-vault.js", "../lib/model-credential-flows.js", "../lib/model-settings-audit.js",
  "../lib/org-scoped-slugs.js", "../lib/provider-credential-scope.js", "../lib/provider-credential-verify.js",
  "../lib/safe-fetch.js", "../lib/spaces-agent-client.js", "../lib/spaces-api.js", "../lib/spaces-bot.js", "../lib/spaces-db.js", "../lib/spaces-kb.js",
  "../lib/subagent-resolver.js", "../lib/users-jit.js", "../redis.js", "../services/agent-index/index.js", "../tool-sync.js", "./tools.js",
]) {
  vi.doMock(path, () => m.stub());
}

const { default: exported, ...rest } = (await import("./agents.js")) as Record<string, unknown>;
const router = (rest["agentsRouter"] ?? exported) as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void };
const { errorMiddleware } = await import("../lib/http.js");

function call(method: string, url: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve) => {
    let status = 200;
    const req = { method, url, originalUrl: url, headers: {}, query: {}, body } as unknown as Request;
    const res = {
      status: (code: number) => ((status = code), res),
      setHeader: () => res,
      json: (payload: Record<string, unknown>) => (resolve({ status, body: payload }), res),
    } as unknown as Response;
    router.handle(req, res, (err) => errorMiddleware(err, req, res, () => resolve({ status: 404, body: {} })));
  });
}

const id = (c: string) => `t_${c.repeat(24)}`;
const marker = (c: string) => `⟦text:${id(c)}⟧`;
const sealed = { box: { keyId: "k", epk: "e", sealed: "s" }, deviceSignature: "a.b.c", base: 2 };
const trigger = { id: "one", toolName: "kb-search", skillSlug: "Cite", when: "after", prompt: marker("b") };
const config = { revision: "r1", planMode: true, planModePrompt: marker("a"), skillTriggers: [trigger], outputFormat: { type: "markdown", template: marker("c") } };
const saved = () => (m.save.mock.lastCall?.[0] as { config?: Record<string, unknown> } | undefined)?.config;
/** `settings` with a revision of their own: every change makes a new one. */
const anew = (settings: Record<string, unknown>) => ({ ...settings, revision: expect.stringMatching(/^(?!r1$).+$/) });
const signed = (c: string, key: string) => ({ texts: [{ id: id(c), kind: "agent-setting", slot: `agents/agent-1/setting/${key}`, version: 1 }], deviceSignature: "d.e.f" });
const CHANGED = { status: 409, body: { error: "These settings changed since you opened them. Reload the page and try again.", code: "text-changed" } };

beforeEach(() => {
  vi.clearAllMocks();
  m.storeText.mockReset();
  m.service = undefined;
  m.meanwhile = undefined;
  m.later = undefined;
  m.agent = { updatedAt: 1, id: "agent-1", orgId: "org-1", slug: "helper", name: "Helper", description: "", scope: "personal", ownerUserId: "user-1", enabled: true, kbScope: "COLLECTIONS", systemPrompt: marker("d"), config };
});

describe("PUT /agents/:slug", () => {
  it("keeps every text when the save only flips a switch", async () => {
    expect((await call("PUT", "/helper", { config: { ...config, planTracking: false } })).status).toBe(200);
    expect(saved()).toEqual(anew({ ...config, planTracking: false }));
    expect(m.storeText).not.toHaveBeenCalled();
  });

  it("stores a changed text and deletes the removed ones on the signature the save brings", async () => {
    m.storeText.mockResolvedValueOnce({ marker: marker("a") });
    const res = await call("PUT", "/helper", { config: { revision: "r1", planMode: true, planModePrompt: sealed }, textDelete: signed("b", "trigger.one") });
    expect(res.status).toBe(200);
    expect(saved()).toEqual(anew({ planMode: true, planModePrompt: marker("a") }));
    expect(m.storeText).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1" }, "agent-setting", { orgId: "org-1", agentId: "agent-1", key: "planModePrompt" }, { box: sealed.box, deviceSignature: "a.b.c" }, { base: 2 });
    expect(m.deleteTexts).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1" }, [id("c"), id("b")], signed("b", "trigger.one"));
  });

  it("saves nothing for readable text, another text's marker or a text that is too long", async () => {
    for (const [body, status] of [
      [{ ...config, planModePrompt: "Plan first." }, 400],
      [{ ...config, outputFormat: { type: "markdown", template: "# T" } }, 400],
      [{ ...config, skillTriggers: [{ ...trigger, prompt: "Cite." }] }, 400],
      [{ ...config, planModePrompt: marker("b") }, 409],
    ] as const) {
      expect((await call("PUT", "/helper", { config: body })).status).toBe(status);
    }
    const { DataPlaneError } = await import("../lib/data-plane.js");
    m.storeText.mockRejectedValueOnce(new DataPlaneError(413, "refused", "text-too-long"));
    expect(await call("PUT", "/helper", { config: { revision: "r1", outputFormat: { type: "markdown", template: sealed } } })).toMatchObject({ status: 400, body: { error: "outputFormat.template is too large (max 16KB)" } });
    expect(m.save).not.toHaveBeenCalled();
  });

  it("refuses a setting that isn't in the list, by its name", async () => {
    expect(await call("PUT", "/helper", { config: { ...config, notes: "a" } })).toMatchObject({ status: 400, body: { error: "notes is not a recognized setting" } });
    expect(await call("PUT", "/helper/chain-config/user-1", { chainConfig: { onComplete: { triggerAgent: "a" } } })).toMatchObject({ status: 400, body: { error: "chain.onComplete is not a recognized setting" } });
    expect(m.save).not.toHaveBeenCalled();
  });

  it("takes a service's text as the data plane's to store", async () => {
    m.service = "xyne-spaces";
    m.storeText.mockResolvedValueOnce({ marker: marker("a") });
    expect((await call("PUT", "/helper", { config: { ...config, planModePrompt: "Plan first." } })).status).toBe(200);
    expect(m.storeText.mock.calls[0]![3]).toEqual({ plain: "Plan first.", reason: "agent-create-api" });
    expect(saved()).toEqual(anew(config));
  });

  it("refuses a save made on older settings, before it stores a text", async () => {
    const { revision: _r, ...bare } = config;
    for (const body of [{ ...config, revision: "r0", planModePrompt: sealed }, bare]) expect(await call("PUT", "/helper", { config: body, systemPrompt: sealed })).toMatchObject(CHANGED);
    expect(m.storeText).not.toHaveBeenCalled();
    expect(m.save).not.toHaveBeenCalled();
  });

  it("refuses a save when the settings change before its write", async () => {
    m.meanwhile = () => void (m.agent = { ...m.agent, updatedAt: 2, config: { ...config, revision: "r2", provider: "claude" } });
    expect(await call("PUT", "/helper", { config: { ...config, planTracking: false } })).toMatchObject(CHANGED);
    expect(m.save).not.toHaveBeenCalled();
    expect(m.deleteTexts).not.toHaveBeenCalled();
  });

  it("stores no text of a save that is refused for another reason", async () => {
    const reminder = { id: "r-1", label: "", content: sealed, enabled: true };
    for (const other of [{ systemPrompt: "" }, { systemPrompt: "   " }, { systemPrompt: "Readable." }, { systemPrompt: sealed, promptNote: "Readable." }, { config: { ...config, promptInjections: [reminder], notes: "a" } }]) {
      expect((await call("PUT", "/helper", { config: { ...config, promptInjections: [reminder] }, skills: [], ...other })).status).toBe(400);
    }
    expect(m.storeText).not.toHaveBeenCalled();
    expect(m.save).not.toHaveBeenCalled();
    expect(m.skills).not.toHaveBeenCalled();
  });

  it("leaves the settings and their revision alone when none changed", async () => {
    expect((await call("PUT", "/helper", { name: "Helper 2", config })).status).toBe(200);
    expect(m.save.mock.calls).toEqual([[{ name: "Helper 2" }]]);
  });

  it("answers with the settings it wrote, or left, when others are stored by the time it reads the row", async () => {
    m.later = { ...m.agent, config: { revision: "r9", planMode: false } };
    const reply = async (body: Record<string, unknown>) => (await call("PUT", "/helper", body)).body["data"];
    expect(await reply({ name: "Helper 2" })).toMatchObject({ config });
    expect(await reply({ config })).toMatchObject({ config });
    expect(await reply({ config: { ...config, planTracking: false } })).toMatchObject({ config: anew({ ...config, planTracking: false }) });
  });

  it("keeps the routing card that was written since the page was opened", async () => {
    const generated = { text: "Reviews contracts." };
    m.agent.config = { ...config, proactivity: { enabled: true, generated } };
    expect((await call("PUT", "/helper", { config: { ...config, planTracking: false, proactivity: { enabled: true, generated: { text: "Old." } } } })).status).toBe(200);
    expect(saved()!["proactivity"]).toEqual({ enabled: true, generated });
  });
});

describe("PATCH /agents/:slug/design-system", () => {
  it("stores the text, takes its marker back, and deletes it when cleared", async () => {
    m.storeText.mockResolvedValueOnce({ marker: marker("e") });
    expect((await call("PATCH", "/helper/design-system", { designSystem: sealed })).status).toBe(200);
    expect(saved()).toEqual(anew({ ...config, designSystem: marker("e") }));
    expect((await call("PATCH", "/helper/design-system", { designSystem: marker("e") })).status).toBe(200);
    expect((await call("PATCH", "/helper/design-system", { designSystem: "Blue." })).status).toBe(400);
    expect(saved()).toEqual(anew({ ...config, designSystem: marker("e") }));
    expect((await call("PATCH", "/helper/design-system", { designSystem: null, textDelete: signed("e", "designSystem") })).status).toBe(200);
    expect(saved()).toEqual(anew(config));
    expect(m.deleteTexts).toHaveBeenLastCalledWith({ orgId: "org-1", userId: "user-1" }, [id("e")], signed("e", "designSystem"));
  });

  it("keeps a setting that changed meanwhile", async () => {
    m.storeText.mockResolvedValueOnce({ marker: marker("e") });
    const read = m.agent;
    m.meanwhile = () => void (m.agent = { ...read, updatedAt: 2, config: { ...config, revision: "r2", provider: "claude" } });
    expect((await call("PATCH", "/helper/design-system", { designSystem: sealed })).status).toBe(200);
    expect(saved()).toEqual(anew({ ...config, provider: "claude", designSystem: marker("e") }));
  });
});

describe("POST /agents", () => {
  it("makes the row without its texts, then stores them", async () => {
    m.service = "xyne-spaces";
    m.storeText.mockResolvedValue({ marker: marker("a"), version: 1 });
    expect((await call("POST", "/", { slug: "new", name: "New", systemPrompt: "Help.", config: { planModePrompt: "Plan first." } })).status).toBe(201);
    expect(m.save.mock.calls.map(([data]) => (data as { config: unknown }).config)).toEqual([{ planModePrompt: "" }, { planModePrompt: marker("a") }].map(anew));
    // The row with its texts is another state than the one without.
    const [first, second] = m.save.mock.calls.map(([data]) => (data as { config: { revision: string } }).config.revision);
    expect(second).not.toBe(first);
  });
});
