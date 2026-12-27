/**
 * The files of a message sent to an agent, in the real app-event handler (webhook.ts): one run's files
 * stay within UploadBudget (lib/run-files.ts), and the run's context names the ones left out. And a mention
 * of a person with their Digital Twin on, which starts nothing.
 */
import type { Request, Response } from "express";
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const MB = 1024 * 1024;
const m = vi.hoisted(() => ({
  refs: false,
  bodyBytes: 0,
  fetched: [] as Array<{ file: string; max: number | undefined }>,
  started: [] as Array<Record<string, any>>,
  gate: vi.fn(async () => true),
  written: [] as string[],
}));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.internal",
    xyneClawUrl: "http://claw.local",
    spacesInternalUrl: "http://spaces.invalid",
    encryptionKey: randomBytes(16).toString("hex"),
    sessionSigningKey: randomBytes(32).toString("hex"),
    spacesDelegationPublicKeys: {},
    runRecoveryMaxRetries: 0,
    attachmentDownloadTimeoutMs: 5_000,
    get runAttachmentRefs() { return m.refs; },
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));
// Every table and Redis command answers "nothing there".
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => new Proxy({}, { get: () => async () => null }) } }));
vi.mock("../db.js", () => ({
  prisma: new Proxy({}, { get: (_t, table) => new Proxy({}, { get: (_m, op) => async () => (/^(create|upsert|update)/.test(String(op)) && m.written.push(`${String(table)}.${String(op)}`), null) }) }),
}));
vi.mock("../services/twinMentionIntake.js", () => ({ twinGateAllowsDispatch: m.gate }));
vi.mock("../lib/twin-limiter.js", () => ({ acquireTwinSlot: async () => "twin-slot", renameTwinSlot: async () => {}, releaseTwinSlot: async () => {} }));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x }, PrismaClient: class MockPrismaClient {} }));
vi.mock("../repositories/index.js", () => {
  const agent = async () => ({ id: "ag-1", slug: "helper", orgId: "org-1", name: "Helper", config: {}, skills: [] });
  return {
    agentRepository: { findBySlug: agent, findBySlugWithRelations: agent },
    userRepository: { findById: async (id: string) => ({ id, orgId: "org-1", digitalTwinEnabled: true, digitalTwinRespondPolicy: "learned" }) },
    userAgentConfigRepository: {}, userProviderCredentialsRepository: {}, agentProviderCredentialsRepository: {},
    agentShareRepository: {}, agentRunRepository: {}, chatMessageRepository: {}, agentChainWorkflowRepository: {},
    activeGoalRepository: {}, experimentRepository: {}, agentRequestRepository: {},
  };
});
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: async () => "user-1", userIdAliasesFor: async (id: string) => [id],
  spacesUserIdForClawUser: async () => null, orgIdForSpacesUser: async () => null, ensureUserExists: async () => null,
}));
vi.mock("../lib/spaces-bot.js", () => ({ botUserIdFor: async () => "bot-1", botBearer: async () => "bot", spacesBotUrl: (p: string) => `http://spaces.invalid${p}` }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveUserSpacesAuth: async () => null, resolveAgentSpacesAuth: async () => ({ workspaceId: "ws-1" }), clawAgentIdForSlug: async () => null }));
vi.mock("../surfaces/spaces/agent-progress.js", () => ({ emitAgentProgressDone: async () => {}, emitAgentProgressWorking: async () => {} }));
vi.mock("../surfaces/spaces/post-message.js", async (importOriginal) => ({ ...(await importOriginal<object>()), postAgentMessage: async () => ({ messageId: "m-1" }) }));
vi.mock("../lib/webhook-commands/index.js", () => ({ handleWebhookCommands: async (c: { userText: string }) => ({ kind: "run", task: c.userText, pendingGoalStart: null }) }));
vi.mock("../lib/conversation-gate.js", () => ({ claimOrQueue: async () => ({ kind: "run", slotToken: "slot" }) }));
vi.mock("../lib/provider-resolution.js", () => ({ resolveProvidersForDispatch: async () => ({ runtimeProviderOrder: [], providerConfigs: {}, subagentProviderMode: "inherit" }) }));
vi.mock("../lib/local-harness.js", () => ({ resolveLocalHarnessTarget: async () => undefined, dispatchLocalHarnessRun: vi.fn(), pinnedModelForProvider: vi.fn() }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: async () => false }));
vi.mock("../lib/pr-binding-context.js", () => ({ listConversationPrBindings: async () => [], prBindingsContextBlock: () => "" }));
vi.mock("./servers.js", () => ({ isVisibleToUser: () => true, parseConnectorMeta: () => ({}) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: () => ({}) }));
vi.mock("../services/storageService.js", () => ({ gcsService: { uploadFile: async () => undefined } }));
vi.mock("../lib/start-run.js", () => ({
  startRun: async ({ body }: { body: Record<string, any> }) => (m.started.push(body), { ok: true, sessionId: "sess-1" }),
}));
vi.mock("../lib/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  internalFetch: async (url: string, _init: unknown, opts?: { maxResponseBytes?: number }) => {
    m.fetched.push({ file: url.split("/").pop()!, max: opts?.maxResponseBytes });
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(m.bodyBytes) };
  },
}));

const { webhookRouter } = await import("./webhook.js");
const { runAs } = await import("../acl/principal.js");

const image = (n: number, fileSize?: number) => ({ attachmentId: `att-${n}`, fileName: `photo-${n}.png`, mimeType: "image/png", fileUrl: "", ...(fileSize === undefined ? {} : { fileSize }) });

/** Sends an event to agent `slug`, to the route's own handler, as its sender. */
async function deliver(slug: string, eventType: string, more: object): Promise<void> {
  const layer = webhookRouter.stack.find((l) => l.route?.path === "/app/:appId")!;
  const handler = layer.route!.stack.at(-1)!.handle as unknown as (req: Request, res: Response) => Promise<void>;
  const principal = { kind: "user" as const, userId: "user-1", ids: ["user-1"], orgId: "org-1" };
  const payload = { userId: "spaces-1", channelId: "chan-1", conversationId: "conv-1", messageId: "msg-1", workspaceId: "ws-1", cleanContent: "Sent a message", ...more };
  const res = {
    locals: { clawAgentRow: { id: "ag-1", slug, name: "Helper", orgId: "org-1", spacesAppId: "app-1", isDefault: false }, spacesEvent: { workspaceId: "ws-1" } },
    status() { return this; }, json() { return this; },
  } as unknown as Response;
  await runAs(principal, () => handler({ body: { eventType, payload }, headers: {}, params: { appId: "app-1" } } as unknown as Request, res));
}

/** Sends the message to the agent and returns what the run was started with. */
async function send(attachments: unknown[]): Promise<Record<string, any>> {
  await deliver("helper", "APP_MENTIONED", { attachments });
  expect(m.started).toHaveLength(1);
  return m.started[0]!;
}

beforeEach(() => void Object.assign(m, { refs: false, bodyBytes: 0, fetched: [], started: [], written: [] }));

describe("a mention of a person whose Digital Twin is on", () => {
  it("starts no check, no run and no row, while a message to the twin itself starts one", async () => {
    await deliver("digital-twin", "USER_MENTIONED", { mentionedUserIds: ["spaces-2"] });
    expect(m.gate).not.toHaveBeenCalled();
    expect([m.started, m.written]).toEqual([[], []]);
    await deliver("digital-twin", "APP_MENTIONED", {});
    expect(m.started).toHaveLength(1);
  });
});

describe("the files of a message sent to an agent", () => {
  it("fetches the images that fit in 35 MB together, and names the others in the run's context", async () => {
    m.bodyBytes = 20 * MB;
    const run = await send([1, 2, 3, 4].map((n) => image(n, 20 * MB)));
    expect(m.fetched).toEqual([{ file: "att-1", max: 35 * MB }]);
    expect(run["attachments"].map((a: { fileName: string }) => a.fileName)).toEqual(["photo-1.png"]);
    expect(run["context"]).toContain("3 attachment(s) (photo-2.png, photo-3.png, photo-4.png)");
  });

  it("fetches a file of unreported size with the room left as its limit, and leaves it out when it is larger", async () => {
    m.bodyBytes = 20 * MB;
    const run = await send([image(1), image(2)]);
    expect(m.fetched).toEqual([{ file: "att-1", max: 35 * MB }, { file: "att-2", max: 15 * MB }]);
    expect(run["attachments"]).toHaveLength(1);
    expect(run["context"]).toContain("1 attachment(s) (photo-2.png)");
  });

  it("keeps the files put in storage within 250 MB together", async () => {
    Object.assign(m, { refs: true, bodyBytes: 100 * MB });
    const run = await send([image(1, 100 * MB), image(2, 100 * MB), image(3, 100 * MB), image(4, 50 * MB + 1)]);
    expect(m.fetched).toEqual([{ file: "att-1", max: 100 * MB }, { file: "att-2", max: 100 * MB }]);
    expect(run["attachments"]).toHaveLength(2);
    expect(run["context"]).toContain("2 attachment(s) (photo-3.png, photo-4.png)");
  });
});
