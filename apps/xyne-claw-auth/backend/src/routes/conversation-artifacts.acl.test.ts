import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

/**
 * Artifact routes against an in-memory prisma running the real ACL backstop
 * (acl/memory-db.testkit.ts): each request runs as the user principal
 * requireAuth would set, and the guard's policies (acl/policies/
 * conversation-artifact.ts) decide what opens beyond the person's own rows.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, any>>>,
  // Spaces-side ACL: `${conversationId}|${spacesUserId}` pairs that may access.
  spacesAccess: new Set<string>(),
  accessChecks: [] as Array<{ conversationId: string; userId: string }>,
  panelCommands: [] as Array<Record<string, unknown>>,
  preference: null as string | null,
  workspaceId: "ws-1" as string | null,
}));

vi.mock("../lib/panel-focus.js", () => ({
  readPanelCommands: vi.fn(async () => state.panelCommands),
  readThreadPreference: vi.fn(async () => state.preference),
}));
vi.mock("../lib/spaces-db.js", () => ({
  getWorkspaceIdForUser: vi.fn(async () => state.workspaceId),
  requestWorkspaceHint: () => undefined,
}));

vi.mock("../lib/users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => undefined) }));
vi.mock("../lib/panel-signals.js", () => ({ signalArtifacts: vi.fn() }));
// A rename is held text: sealed for the artifact's creator, agent and conversation.
vi.mock("../lib/data-plane.js", () => ({
  heldOwnerOfRun: async (run: { agentSlug: string }) => ({ ...run, agentId: run.agentSlug === "helper" ? "ag-1" : undefined }),
  sealHeld: async (_owner: unknown, texts: string[]) => texts.map((t) => `sealed(${t})`),
}));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0] : undefined),
  checkConversationAccess: vi.fn(async (conversationId: string, userId: string) => {
    state.accessChecks.push({ conversationId, userId });
    return state.spacesAccess.has(`${conversationId}|${userId}`) ? "ok" : "denied";
  }),
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;

const ORG = "org-1";

interface Caller { userId?: string | null; spacesUserId?: string; orgId?: string }

function principalFor(caller: Caller): Principal | undefined {
  if (caller.userId === null) return undefined;
  const userId = caller.userId ?? "user-a";
  return {
    kind: "user",
    userId,
    ids: [userId, ...(caller.spacesUserId ? [caller.spacesUserId] : [])],
    orgId: caller.orgId ?? ORG,
  };
}

async function requestJson(
  method: string,
  url: string,
  options: Caller & { body?: Record<string, unknown> } = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const { conversationArtifactsRouter } = await import("./conversation-artifacts.js");
  const send = () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let statusCode = 200;
    const req = {
      method,
      url,
      originalUrl: url,
      headers: {},
      body: options.body ?? {},
      // A bare Router has no query parser (the app adds it), so parse here.
      query: Object.fromEntries(new URL(url, "http://test").searchParams),
    } as unknown as Request;
    const res = {
      status(code: number) { statusCode = code; return this; },
      setHeader() { return this; },
      json(payload: Record<string, any>) { resolve({ status: statusCode, body: payload }); return this; },
    } as unknown as Response;
    (conversationArtifactsRouter as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => {
        if (err) reject(err);
        else resolve({ status: 404, body: {} });
      });
  });
  const p = principalFor(options);
  return p ? runAs(p, send) : send();
}

const artifact = (over: Record<string, unknown>) => ({
  id: "art-1",
  conversationId: "cconv10000000000000000000",
  kind: "CANVAS",
  refService: "SPACES",
  refId: "cv-1",
  url: null,
  provider: null,
  latestVersionRef: null,
  title: "A's canvas",
  status: "ACTIVE",
  pinned: false,
  createdByUserId: "user-a",
  orgId: ORG,
  createdAt: new Date(0),
  ...over,
});

describe("conversation artifact route authorization", () => {
  beforeEach(() => {
    state.tables = {
      ConversationArtifact: [artifact({})],
      // A and B both wrote in thread cconv10000000000000000000; A owns it.
      Conversation: [{ id: "cconv10000000000000000000", ownerUserId: "user-a", orgId: ORG, kind: "thread" }],
      ChatMessage: [
        { id: "m1", conversationId: "cconv10000000000000000000", userId: "user-a", orgId: ORG, agentSlug: "helper", createdAt: new Date(1) },
        { id: "m2", conversationId: "cconv10000000000000000000", userId: "user-b", orgId: ORG, agentSlug: "helper", createdAt: new Date(2) },
      ],
      ArtifactComment: [],
      User: [],
    };
    // Spaces admits both writers to the thread (a thread follows conversation.read).
    state.spacesAccess = new Set(["cconv10000000000000000000|user-a", "cconv10000000000000000000|user-b"]);
    state.accessChecks = [];
    state.panelCommands = [];
    state.preference = null;
    state.workspaceId = "ws-1";
    vi.clearAllMocks();
  });

  it("lists Claw files and uploads with their type, size and whether a thumbnail exists", async () => {
    const claw = { kind: "FILE", refService: "CLAW" };
    state.tables["ConversationArtifact"] = [
      artifact({ ...claw, id: "art-pdf", refId: "att-pdf", title: "report.pdf" }),
      artifact({ ...claw, id: "art-zip", refId: "att-zip", title: "bundle.zip" }),
      artifact({ ...claw, id: "art-gone", refId: "att-gone", title: "missing.png" }),
      artifact({ ...claw, id: "art-upload", kind: "UPLOAD", refId: "att-upload", title: "photo.png" }),
      artifact({ id: "art-spaces", kind: "UPLOAD", refService: "SPACES", refId: "att-upload", title: "photo.png" }),
    ];
    state.tables["ChatAttachment"] = [
      { id: "att-pdf", metadata: null, mimeType: "application/pdf", size: 2048, thumbnailUrl: "chat-attachments/a/report.pdf_thumb.jpg" },
      { id: "att-zip", metadata: null, mimeType: "application/zip", size: 99, thumbnailUrl: null },
      { id: "att-upload", metadata: null, mimeType: "image/png", size: 500, thumbnailUrl: "chat-attachments/a/photo.png_thumb.jpg" },
    ];
    const listed = await requestJson("GET", "/?conversationId=cconv10000000000000000000");
    const byId = Object.fromEntries(listed.body["artifacts"].map((a: Record<string, unknown>) => [a["id"], a]));
    expect(byId["art-pdf"]).toMatchObject({ mimeType: "application/pdf", size: 2048, hasThumbnail: true });
    expect(byId["art-zip"]).toMatchObject({ mimeType: "application/zip", size: 99, hasThumbnail: false });
    expect(byId["art-gone"]).not.toHaveProperty("hasThumbnail");
    expect(byId["art-upload"]).toMatchObject({ mimeType: "image/png", size: 500, hasThumbnail: true });
    expect(byId["art-spaces"]).not.toHaveProperty("mimeType");
    expect(JSON.stringify(listed.body)).not.toContain("_thumb.jpg");
  });

  it("names a build's app only to people the app lets in, and keeps the file either way", async () => {
    const builds = ["private", "shared", "archived", "elsewhere"];
    state.tables["ConversationArtifact"] = builds.map((name) =>
      artifact({ id: `art-${name}`, kind: "FILE", refService: "CLAW", refId: `att-${name}`, title: `${name}.tsx` }),
    );
    state.tables["ChatAttachment"] = builds.map((name) => ({
      id: `att-${name}`,
      metadata: { reactArtifact: { appId: `app-${name}`, versionId: `ver-${name}`, title: name } },
      mimeType: "application/json",
      size: 10,
      thumbnailUrl: null,
    }));
    const app = { orgId: ORG, ownerUserId: "user-a", workspaceId: "ws-1", visibility: "WORKSPACE", isArchived: false };
    state.tables["ArtifactApp"] = [
      { ...app, id: "app-private", visibility: "PRIVATE" },
      { ...app, id: "app-shared" },
      { ...app, id: "app-archived", isArchived: true },
      { ...app, id: "app-elsewhere", workspaceId: "ws-2" },
    ];
    const appsFor = async (userId: string): Promise<Record<string, unknown>> => {
      const listed = await requestJson("GET", "/?conversationId=cconv10000000000000000000", { userId });
      expect(listed.body["artifacts"]).toHaveLength(builds.length);
      return Object.fromEntries(
        listed.body["artifacts"].map((a: Record<string, any>) => [a["id"], a["app"]?.appId ?? null]),
      );
    };
    expect(await appsFor("user-a")).toEqual({
      "art-private": "app-private",
      "art-shared": "app-shared",
      "art-archived": null,
      "art-elsewhere": "app-elsewhere",
    });
    expect(await appsFor("user-b")).toEqual({
      "art-private": null,
      "art-shared": "app-shared",
      "art-archived": null,
      "art-elsewhere": null,
    });
    state.workspaceId = null;
    expect(Object.values(await appsFor("user-b")).every((appId) => appId === null)).toBe(true);
  });

  it("sends the thread's panel commands and preference to a member who can read it", async () => {
    state.panelCommands = [{ home: true }, { closeTab: "Plan" }];
    state.preference = "open";
    const listed = await requestJson("GET", "/?conversationId=cconv10000000000000000000", { userId: "user-b" });
    expect(listed.body["commands"]).toEqual([{ home: true }, { closeTab: "Plan" }]);
    expect(listed.body["preference"]).toBe("open");
  });

  it("keeps the thread's panel commands and preference from a user Spaces denies", async () => {
    state.panelCommands = [{ home: true }, { closeTab: "Plan" }];
    state.preference = "open";
    const listed = await requestJson("GET", "/?conversationId=cconv10000000000000000000", { userId: "user-e" });
    expect(listed.status).toBe(200);
    expect(listed.body["artifacts"]).toEqual([]);
    expect(listed.body).not.toHaveProperty("commands");
    expect(listed.body).not.toHaveProperty("preference");
  });

  it("keeps a removed member who once posted to their own items", async () => {
    state.spacesAccess.delete("cconv10000000000000000000|user-b");
    state.tables["ConversationArtifact"]!.push(artifact({ id: "art-own", refId: "pv-3", createdByUserId: "user-b" }));
    state.panelCommands = [{ home: true }];
    const listed = await requestJson("GET", "/?conversationId=cconv10000000000000000000", { userId: "user-b" });
    expect(listed.body["artifacts"].map((a: { id: string }) => a.id)).toEqual(["art-own"]);
    expect(listed.body).not.toHaveProperty("commands");
    expect((await requestJson("GET", "/art-1", { userId: "user-b" })).status).toBe(404);
    expect((await requestJson("GET", "/art-own", { userId: "user-b" })).status).toBe(200);
  });

  it("lets a participant GET an artifact they did not create", async () => {
    const got = await requestJson("GET", "/art-1", { userId: "user-b" });
    expect(got.status).toBe(200);
    expect(got.body["artifact"]).toMatchObject({ id: "art-1", title: "A's canvas" });
    expect(got.body["artifact"].openRef).toEqual({ kind: "CANVAS", service: "SPACES", refId: "cv-1" });
  });

  it("404s a PATCH from a participant who did not create the artifact, and changes nothing", async () => {
    const patched = await requestJson("PATCH", "/art-1", { userId: "user-b", body: { title: "hijacked" } });
    expect(patched.status).toBe(404);
    expect(state.tables["ConversationArtifact"]![0]!["title"]).toBe("A's canvas");
  });

  it("lets the creator PATCH their own artifact", async () => {
    const patched = await requestJson("PATCH", "/art-1", { userId: "user-a", body: { title: "Renamed", pinned: true } });
    expect(patched.status).toBe(200);
    expect(state.tables["ConversationArtifact"]![0]).toMatchObject({ title: "sealed(Renamed)", pinned: true });
    expect(patched.body["artifact"]).toMatchObject({ agentSlug: "helper" });
  });

  it("refuses a rename it has no agent to seal for, and stores nothing", async () => {
    state.tables["ChatMessage"] = [];
    expect((await requestJson("PATCH", "/art-1", { userId: "user-a", body: { title: "Renamed" } })).status).toBe(409);
    expect(state.tables["ConversationArtifact"]![0]!["title"]).toBe("A's canvas");
  });

  it("404s a GET and a PATCH from someone outside the conversation", async () => {
    expect((await requestJson("GET", "/art-1", { userId: "user-c" })).status).toBe(404);
    expect((await requestJson("PATCH", "/art-1", { userId: "user-c", body: { pinned: true } })).status).toBe(404);
    expect(state.tables["ConversationArtifact"]![0]!["pinned"]).toBe(false);
  });

  it("404s another org's user even when Spaces would let them in", async () => {
    state.spacesAccess.add("conv-1|user-c");
    expect((await requestJson("GET", "/art-1", { userId: "user-c", orgId: "org-2" })).status).toBe(404);
    const listed = await requestJson("GET", "/?conversationId=conv-1", { userId: "user-c", orgId: "org-2" });
    expect(listed.body["artifacts"]).toEqual([]);
  });

  it("refuses a request with no principal", async () => {
    expect((await requestJson("PATCH", "/art-1", { userId: null, body: { pinned: true } })).status).toBe(403);
  });

  it("lists by ref only what the caller may read", async () => {
    const asB = await requestJson("GET", "/by-ref?service=SPACES&refId=cv-1", { userId: "user-b" });
    expect(asB.body["artifacts"].map((a: { id: string }) => a.id)).toEqual(["art-1"]);
    const asC = await requestJson("GET", "/by-ref?service=SPACES&refId=cv-1", { userId: "user-c" });
    expect(asC.body["artifacts"]).toEqual([]);
  });

  describe("comments", () => {
    beforeEach(() => {
      state.tables["ArtifactComment"] = [
        { id: "cm-a", artifactId: "art-1", conversationId: "cconv10000000000000000000", orgId: ORG, userId: "user-a", body: "A's note", resolved: false, byAgent: false, createdAt: new Date(0) },
      ];
    });

    it("lets a participant comment, but not resolve someone else's comment", async () => {
      const added = await requestJson("POST", "/art-1/comments", { userId: "user-b", body: { body: "B here" } });
      expect(added.status).toBe(201);
      const resolved = await requestJson("PATCH", "/art-1/comments/cm-a", { userId: "user-b", body: { resolved: true } });
      expect(resolved.status).toBe(404);
      expect(state.tables["ArtifactComment"]![0]!["resolved"]).toBe(false);
    });

    it("stores the comment and its quoted passage sealed, and says where to open them", async () => {
      const added = await requestJson("POST", "/art-1/comments", { userId: "user-b", body: { body: "B here", anchor: { quote: "the passage", line: 3 } } });
      expect(added.body["comment"]).toMatchObject({ body: "sealed(B here)", anchor: { quote: "sealed(the passage)", line: 3 }, agentSlug: "helper", conversationId: "cconv10000000000000000000" });
      expect(state.tables["ArtifactComment"]![1]).toMatchObject({ body: "sealed(B here)", anchor: { quote: "sealed(the passage)" } });
    });

    it("lets the artifact's creator resolve any comment on it", async () => {
      const own = state.tables["ArtifactComment"]!;
      own.push({ ...own[0]!, id: "cm-b", userId: "user-b" });
      expect((await requestJson("PATCH", "/art-1/comments/cm-b", { userId: "user-a", body: { resolved: true } })).status).toBe(200);
      expect(own[1]!["resolved"]).toBe(true);
    });

    it("404s an outsider's comment read and write", async () => {
      expect((await requestJson("GET", "/art-1/comments", { userId: "user-c" })).status).toBe(404);
      expect((await requestJson("POST", "/art-1/comments", { userId: "user-c", body: { body: "hi" } })).status).toBe(404);
      expect(state.tables["ArtifactComment"]).toHaveLength(1);
    });
  });

  describe("collaborators who have not posted (XYNE-66344)", () => {
    beforeEach(() => {
      state.tables["ConversationArtifact"]!.push(
        artifact({ id: "art-thread", conversationId: "cthread100000000000000000", refId: "pv-1", kind: "PREVIEW", title: "Owner's preview" }),
        artifact({ id: "art-chat", conversationId: "chat-abc", refId: "pv-2", kind: "PREVIEW", title: "Owner's direct-chat preview" }),
      );
      state.tables["Conversation"]!.push(
        { id: "cthread100000000000000000", ownerUserId: "user-a", orgId: ORG, kind: "thread" },
        { id: "chat-abc", ownerUserId: "user-a", orgId: ORG, kind: "direct" },
      );
    });

    it("lists the owner's artifacts to a channel member who has never posted", async () => {
      state.spacesAccess.add("cthread100000000000000000|spaces-d");
      const listed = await requestJson("GET", "/?conversationId=cthread100000000000000000", { userId: "user-d", spacesUserId: "spaces-d" });
      expect(listed.status).toBe(200);
      expect(listed.body["artifacts"].map((a: { id: string }) => a.id)).toEqual(["art-thread"]);
      // Spaces' ACL is keyed by the workspace-scoped id, which is one of the person's ids.
      expect(state.accessChecks).toContainEqual({ conversationId: "cthread100000000000000000", userId: "spaces-d" });
    });

    it("lets that member GET the artifact, but not PATCH it", async () => {
      state.spacesAccess.add("cthread100000000000000000|spaces-d");
      expect((await requestJson("GET", "/art-thread", { userId: "user-d", spacesUserId: "spaces-d" })).status).toBe(200);
      const patched = await requestJson("PATCH", "/art-thread", { userId: "user-d", spacesUserId: "spaces-d", body: { title: "hijacked" } });
      expect(patched.status).toBe(404);
    });

    it("hides the artifacts from a user Spaces denies", async () => {
      const listed = await requestJson("GET", "/?conversationId=cthread100000000000000000", { userId: "user-e", spacesUserId: "spaces-e" });
      expect(listed.body["artifacts"]).toEqual([]);
      expect((await requestJson("GET", "/art-thread", { userId: "user-e", spacesUserId: "spaces-e" })).status).toBe(404);
    });

    it("does not consult Spaces for direct chats", async () => {
      state.spacesAccess.add("chat-abc|spaces-d");
      const listed = await requestJson("GET", "/?conversationId=chat-abc", { userId: "user-d", spacesUserId: "spaces-d" });
      expect(listed.body["artifacts"]).toEqual([]);
      expect(state.accessChecks).toEqual([]);
    });
  });
});
