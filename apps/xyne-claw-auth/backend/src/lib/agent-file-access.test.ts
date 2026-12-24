import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";
import type { AgentFile } from "./agent-file-access.js";

type Message = { id: string; conversationId: string; agentSlug: string; role: string; userId: string };
type Item = {
  conversationId: string;
  refService: string;
  refId: string;
  latestVersionRef: string | null;
  status: string;
  createdByUserId: string;
};
type Run = { chatMessageId: string; triggerSource: string };

const state = vi.hoisted(() => ({
  messages: [] as Message[],
  items: [] as Item[],
  runs: [] as Run[],
  spacesAccess: new Map<string, "ok" | "denied" | "unknown">(),
  files: [] as AgentFile[],
}));

vi.mock("./users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => null) }));
vi.mock("./panel-signals.js", () => ({ signalArtifacts: vi.fn() }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("./conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0] : undefined),
  checkConversationAccess: vi.fn(
    async (conversationId: string, userId: string) => state.spacesAccess.get(`${conversationId}|${userId}`) ?? "denied",
  ),
}));
vi.mock("../db.js", () => ({
  prisma: {
    conversation: { findUnique: vi.fn(async () => null) },
    chatAttachment: {
      findFirst: vi.fn(async (args: { where: { id: string; uploaderUserId: { in: string[] } } }) =>
        state.files.find((f) => f.id === args.where.id && args.where.uploaderUserId.in.includes(f.uploaderUserId)) ?? null,
      ),
      findUnique: vi.fn(async (args: { where: { id: string } }) => state.files.find((f) => f.id === args.where.id) ?? null),
    },
    chatMessage: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => state.messages.find((m) => m.id === args.where.id) ?? null),
      findFirst: vi.fn(async (args: { where: { conversationId: string; userId: { in: string[] } } }) => {
        const hit = state.messages.find(
          (m) => m.conversationId === args.where.conversationId && args.where.userId.in.includes(m.userId),
        );
        return hit ? { id: hit.id } : null;
      }),
    },
    conversationArtifact: {
      findFirst: vi.fn(
        async (args: {
          where: {
            conversationId: { in: string[] };
            refService: string;
            createdByUserId: string;
            OR: Array<{ refId?: string; latestVersionRef?: string }>;
          };
        }) => {
          const { where } = args;
          const hit = state.items.find(
            (item) =>
              where.conversationId.in.includes(item.conversationId) &&
              item.refService === where.refService &&
              item.status !== "DELETED" &&
              item.createdByUserId === where.createdByUserId &&
              where.OR.some(
                (match) =>
                  (match.refId !== undefined && match.refId === item.refId) ||
                  (match.latestVersionRef !== undefined && match.latestVersionRef === item.latestVersionRef),
              ),
          );
          return hit ? { id: "item" } : null;
        },
      ),
    },
    agentRun: {
      findFirst: vi.fn(async (args: { where: { chatMessageId: string; triggerSource: string } }) =>
        state.runs.find((r) => r.chatMessageId === args.where.chatMessageId && r.triggerSource === args.where.triggerSource)
          ? { id: "run" }
          : null,
      ),
    },
  },
}));

const THREAD = "3f1c2a7e-9b4d-4e8a-a1c2-5d6e7f8a9b0c";
const DM = "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const OWNER = "owner-claw";
const file: AgentFile = { id: "att-1", chatMessageId: "msg-1", uploaderUserId: OWNER, postedToThreadAt: new Date("2026-12-23T10:00:00Z") };

function request(userId: string, spacesUserId?: string): Principal {
  return { kind: "user", userId, ids: [userId, ...(spacesUserId ? [spacesUserId] : [])], orgId: "org-1" };
}

async function mayRead(p: Principal, target = file): Promise<boolean> {
  state.files = [target];
  const { read } = await import("../acl/policies/attachment.js");
  const { runAs } = await import("../acl/principal.js");
  return runAs(p, () => read(p, target.id));
}

function postedInThread(conversationId = THREAD, overrides: Partial<Message> = {}): void {
  state.messages.push({ id: "msg-1", conversationId, agentSlug: "xyne", role: "assistant", userId: OWNER, ...overrides });
}

function listedInPanel(overrides: Partial<Item> = {}): void {
  state.items.push({
    conversationId: THREAD,
    refService: "CLAW",
    refId: "att-1",
    latestVersionRef: "att-1",
    status: "ACTIVE",
    createdByUserId: OWNER,
    ...overrides,
  });
}

function member(conversationId: string, spacesUserId: string, verdict: "ok" | "denied" | "unknown" = "ok"): void {
  state.spacesAccess.set(`${conversationId}|${spacesUserId}`, verdict);
}

describe("who can open an agent file", () => {
  beforeAll(async () => {
    await import("../acl/policies/attachment.js");
    await import("../acl/principal.js");
  }, 60_000);

  beforeEach(() => {
    state.messages = [];
    state.items = [];
    state.runs = [];
    state.spacesAccess = new Map();
    state.files = [];
    vi.clearAllMocks();
  });

  it("always lets the uploader open their own file, by either id form", async () => {
    expect(await mayRead(request(OWNER))).toBe(true);
    expect(await mayRead(request("other-claw-id", OWNER))).toBe(true);
  });

  it("lets a thread member open a file the agent posted publicly in that thread", async () => {
    postedInThread();
    listedInPanel();
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(true);
  });

  it("keeps a file private until its post to the thread has gone through", async () => {
    postedInThread();
    listedInPanel();
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"), { ...file, postedToThreadAt: null })).toBe(false);
    expect(await mayRead(request(OWNER), { ...file, postedToThreadAt: null })).toBe(true);
  });

  it("matches specs and diffs by their version file", async () => {
    postedInThread();
    listedInPanel({ refId: "local:diff-1", latestVersionRef: "att-1" });
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(true);
  });

  it("accepts a post made on a branch of the thread", async () => {
    postedInThread(`${THREAD}__branch__b1`);
    listedInPanel();
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(true);
  });

  it("keeps a digital-twin draft private to its owner", async () => {
    postedInThread(THREAD, { agentSlug: "digital-twin" });
    listedInPanel();
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
    expect(await mayRead(request(OWNER))).toBe(true);
  });

  it("keeps automation results private", async () => {
    postedInThread();
    listedInPanel();
    state.runs.push({ chatMessageId: "msg-1", triggerSource: "automation" });
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
  });

  it("keeps a person's own upload private", async () => {
    postedInThread(THREAD, { role: "user" });
    listedInPanel();
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
  });

  it("never opens files from a private Ask AI chat or a non-chat run", async () => {
    for (const conversationId of ["chat-1234", "app_9", "a2a_9", "scheduled_9"]) {
      state.messages = [];
      state.items = [];
      postedInThread(conversationId);
      listedInPanel({ conversationId });
      member(conversationId, "teammate-spaces");
      expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
    }
  });

  it("does not follow a panel item that points at a file posted in another conversation", async () => {
    postedInThread("chat-private");
    listedInPanel({ conversationId: THREAD });
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
  });

  it("refuses a member of another channel", async () => {
    postedInThread();
    listedInPanel();
    member("other-thread", "outsider-spaces");
    expect(await mayRead(request("outsider", "outsider-spaces"))).toBe(false);
  });

  it("refuses a removed member and a user from another workspace", async () => {
    postedInThread();
    listedInPanel();
    member(THREAD, "removed-spaces", "denied");
    member(THREAD, "other-org-spaces", "denied");
    expect(await mayRead(request("removed", "removed-spaces"))).toBe(false);
    expect(await mayRead(request("other-org", "other-org-spaces"))).toBe(false);
  });

  it("lets DM participants in and keeps everyone else out", async () => {
    const dm = DM;
    postedInThread(dm);
    listedInPanel({ conversationId: dm });
    member(dm, "dm-peer-spaces");
    expect(await mayRead(request("dm-peer", "dm-peer-spaces"))).toBe(true);
    expect(await mayRead(request("stranger", "stranger-spaces"))).toBe(false);
  });

  it("refuses a removed member who once posted in the thread", async () => {
    postedInThread();
    listedInPanel();
    state.messages.push({ id: "msg-2", conversationId: THREAD, agentSlug: "", role: "user", userId: "removed" });
    member(THREAD, "removed-spaces", "denied");
    expect(await mayRead(request("removed", "removed-spaces"))).toBe(false);
  });

  it("refuses when Spaces cannot answer", async () => {
    postedInThread();
    listedInPanel();
    member(THREAD, "teammate-spaces", "unknown");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
  });

  it("refuses files that are not a live panel item made by the uploader", async () => {
    postedInThread();
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
    listedInPanel({ status: "DELETED" });
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
    state.items = [];
    listedInPanel({ createdByUserId: "someone-else" });
    expect(await mayRead(request("teammate", "teammate-spaces"))).toBe(false);
  });

  it("refuses files with no message", async () => {
    listedInPanel();
    member(THREAD, "teammate-spaces");
    expect(await mayRead(request("teammate", "teammate-spaces"), { ...file, chatMessageId: null })).toBe(false);
  });
});
