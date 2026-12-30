/** A pull request's card: what its binding keeps, and how a git host's event updates the card. */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  row: null as Record<string, any> | null,
  sealed: [] as Array<{ owner: unknown; text: string }>,
  sent: [] as Array<{ path: string; body: Record<string, any>; runId?: string | null }>,
  ctx: {} as Record<string, unknown>,
  warned: [] as string[],
  logged: [] as unknown[],
}));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid", selfUrl: "http://claw.invalid", xyneClawUrl: "http://claw.local",
    spacesInternalUrl: "http://spaces.invalid", frontendUrl: "http://claw.invalid/",
    encryptionKey: randomBytes(16).toString("hex"), sessionSigningKey: randomBytes(32), actionSigningKey: randomBytes(32),
    spacesDelegationPublicKeys: {},
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: (...a: unknown[]) => void (m.warned.push(String(a[0])), m.logged.push(a)), info: (...a: unknown[]) => void m.logged.push(a), debug: (...a: unknown[]) => void m.logged.push(a) }),
  createTraceId: () => "trace",
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, set: async () => "OK", del: async () => 1 }) } }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: { findUnique: async () => ({ id: "ag-1" }) },
    agentWidgetBinding: {
      upsert: async ({ create }: { create: Record<string, unknown> }) => void (m.row = { id: "b-1", ...create }),
      findFirst: async () => m.row,
      update: async ({ data }: { data: Record<string, unknown> }) => void Object.assign(m.row!, data),
    },
  },
}));
vi.mock("../repositories/index.js", () => ({
  agentRepository: { findBySpacesAppId: async () => ({ id: "ag-1", orgId: "org-1" }) },
  userRepository: {}, userAgentConfigRepository: {}, agentShareRepository: {}, agentRunRepository: {}, chatMessageRepository: {},
  agentChainWorkflowRepository: {}, activeGoalRepository: {}, experimentRepository: {}, agentRequestRepository: {},
}));
vi.mock("../lib/spaces-mapping.js", async (original) => ({ ...(await original<object>()), resolveWorkspaceOrg: async () => ({ kind: "active", orgId: "org-1" }) }));
vi.mock("../lib/session-context.js", async (original) => ({
  ...(await original<object>()),
  resolveSessionContext: async () => m.ctx,
  getSession: async () => m.ctx,
  setSession: async () => undefined,
}));
vi.mock("../lib/data-plane.js", async (original) => ({
  ...(await original<object>()),
  dataPlaneRunFor: async () => "run_1",
  sealHeld: async (owner: unknown, texts: string[]) =>
    texts.map((text) => (text === "" || text.startsWith("⟦ref:") ? text : `⟦ref:r_${String(m.sealed.push({ owner, text })).padStart(24, "0")}⟧`)),
}));
vi.mock("../lib/spaces-bot.js", () => ({ botUserIdFor: async () => "bot-1", botBearer: vi.fn(), spacesBotUrl: (p: string) => p }));
vi.mock("../surfaces/spaces/client.js", async (original) => ({
  ...(await original<object>()),
  spacesBot: async (path: string, opts: { body: Record<string, any>; runId?: string | null }) => {
    m.sent.push({ path, ...opts });
    return { messageId: "msg-1" };
  },
}));
vi.mock("./servers.js", () => ({ isVisibleToUser: () => true, parseConnectorMeta: () => ({}) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: () => ({}) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));

const { webhookRouter: router, doRenderPrCard, syncWebhookPrCard } = await import("./webhook.js");
const { storedValueOk } = await vi.importActual<typeof import("../db.js")>("../db.js");

const URL = "https://git.example/acme/app/pull/7";
const TITLE = "Fix the login page";
const DESC = "Restores the redirect";
const render = () => doRenderPrCard("s-1", { provider: "github", status: "created", title: TITLE, desc: DESC, url: URL, repo: "acme/app", number: 7 });
const event = (over: object) => syncWebhookPrCard({ provider: "github", status: "created", prUrl: URL, title: TITLE, ...over }, "ws-1", undefined);
const card = () => (m.sent.at(-1)!.body["flowJSON"] ?? m.sent.at(-1)!.body["flow"]).components[0].props;

beforeEach(async () => {
  Object.assign(m, {
    row: null, sealed: [], sent: [], warned: [], logged: [],
    ctx: { responseMode: "conversation", channelId: "ch-1", conversationId: "conv-1", bot: { clawAgentId: "ag-1", workspaceId: "ws-1" }, agentSlug: "coder", agentOrgId: "org-1", senderId: "user-1", spacesAppId: "app-1", spacesAppUserId: "bot-1" },
  });
  await render();
});

describe("a pull request card's binding", () => {
  it("keeps the title and description as markers, sealed for the run's owner", () => {
    expect(card()).toMatchObject({ title: TITLE, desc: DESC });
    expect(m.sent[0]!.runId).toBe("run_1");
    expect(m.sealed.map((s) => s.text)).toEqual([TITLE, DESC]);
    expect(m.sealed[0]!.owner).toEqual({ orgId: "org-1", userId: "user-1", agentId: "ag-1", conversationId: "conv-1" });
    expect(m.row!["data"]).toMatchObject({ url: URL, repo: "acme/app", number: 7, ownerUserId: "user-1" });
    expect(JSON.stringify(m.row)).not.toMatch(/login page|redirect/);
    expect(storedValueOk("AgentWidgetBinding", "data", m.row!["data"])).toBe(true);
  });

  it("is refused with a plain title or description", () => {
    expect(storedValueOk("AgentWidgetBinding", "data", { ...m.row!["data"], title: TITLE })).toBe(false);
    expect(storedValueOk("AgentWidgetBinding", "data", { ...m.row!["data"], desc: DESC })).toBe(false);
  });
});

describe("a git host's event", () => {
  it("changes nothing when the card already shows its status and title", async () => {
    expect(await event({})).toEqual({ outcome: "skipped", reason: "dedup-same-status" });
    expect(m.sent).toHaveLength(1);
  });

  it("shows a new status with the event's texts, and keeps the stored ones", async () => {
    const before = m.row!["data"];
    expect(await event({ status: "merged", desc: DESC })).toEqual({ outcome: "updated" });
    expect(card()).toMatchObject({ title: TITLE, desc: DESC, status: "merged" });
    expect(m.row).toMatchObject({ status: "merged", data: before });
    expect(await event({ status: "merged", desc: DESC })).toMatchObject({ outcome: "skipped" });
  });

  it("shows a new description once, and stores it sealed", async () => {
    const desc = "Keeps the return address";
    expect(await event({ desc })).toEqual({ outcome: "updated" });
    expect(card()).toMatchObject({ title: TITLE, desc });
    expect(m.sealed.at(-1)).toEqual({ owner: m.sealed[0]!.owner, text: desc });
    expect(JSON.stringify(m.row)).not.toContain("return address");
    expect(storedValueOk("AgentWidgetBinding", "data", m.row!["data"])).toBe(true);
    expect(await event({ desc })).toMatchObject({ outcome: "skipped" });
  });

  it("updates the card without a description when it brings none", async () => {
    expect(await event({ status: "merged" })).toEqual({ outcome: "updated" });
    expect(card()).toMatchObject({ title: TITLE, status: "merged" });
    expect(card()).not.toHaveProperty("desc");
    expect(m.row!["data"]).not.toHaveProperty("desc");
    expect(await event({ status: "merged" })).toMatchObject({ outcome: "skipped" });
    // The next event that brings one shows it again.
    expect(await event({ status: "merged", desc: DESC })).toEqual({ outcome: "updated" });
    expect(card()["desc"]).toBe(DESC);
  });

  it("shows a new title once, and stores it sealed", async () => {
    const title = "Fix the sign-in page";
    expect(await event({ title })).toEqual({ outcome: "updated" });
    expect(card()["title"]).toBe(title);
    expect(m.sealed.at(-1)!.text).toBe(title);
    expect(JSON.stringify(m.row)).not.toContain("sign-in");
    expect(storedValueOk("AgentWidgetBinding", "data", m.row!["data"])).toBe(true);
    expect(await event({ title })).toMatchObject({ outcome: "skipped" });
  });

  it("never posts a marker: an event with no title updates nothing", async () => {
    expect(await syncWebhookPrCard({ provider: "github", status: "merged", prUrl: URL }, "ws-1", undefined)).toEqual({ outcome: "skipped", reason: "event-has-no-title" });
    expect(await event({ status: "merged" })).toEqual({ outcome: "updated" });
    expect(JSON.stringify(m.sent)).not.toContain("⟦");
  });
});

describe("the event route", () => {
  const post = (body: unknown) => {
    const layers = (router as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => unknown }> } }> }).stack;
    return layers.find((l) => l.route?.path === "/pr-event")!.route!.stack.at(-1)!.handle({ body, query: { workspaceId: "ws-1" }, headers: {} }, { json: () => undefined });
  };

  it("shows the description of one it can read, cut to 10,000 characters, and logs none of its texts", async () => {
    const send = async (description?: unknown) => {
      const before = m.logged.length;
      await post({ provider: "github", status: "merged", prUrl: URL, title: TITLE, description });
      await vi.waitFor(() => expect(m.logged.slice(before).some((l) => /→/.test(String(l)))).toBe(true));
    };
    await send(`  ${DESC}\n`);
    expect(card()["desc"]).toBe(DESC);
    const long = "Keeps it. ".repeat(999) + "12345678";
    await send(`${long} \u{1F600} and more`);
    expect(card()["desc"]).toBe(long);
    const sent = m.sent.length;
    await send(`${long} \u{1F600} and other words past the cut`);
    for (const none of ["", "  ", null, 7, undefined]) await send(none);
    expect(m.sent).toHaveLength(sent);
    expect(JSON.stringify(m.row)).not.toMatch(/Keeps it|redirect|login page/);
    expect(JSON.stringify(m.logged)).not.toMatch(/Keeps it|redirect|login page/);
  });

  it("logs an event it can't read by the fields missing or wrong, with no value of it", async () => {
    await post({ provider: "github", status: "half-open", title: TITLE });
    await post({ provider: 7, status: "merged", prUrl: URL, title: TITLE, desc: DESC });
    await post(undefined);
    expect(m.warned).toEqual([
      "[webhook/pr-event] rejected payload: status wrong, prUrl missing",
      "[webhook/pr-event] rejected payload: provider wrong",
      "[webhook/pr-event] rejected payload: body missing",
    ]);
    expect(m.sent).toHaveLength(1);
  });
});
