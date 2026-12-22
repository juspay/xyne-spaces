import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const state = vi.hoisted(() => ({
  artifacts: [] as Array<Record<string, any>>,
  messages: [] as Array<{ conversationId: string; userId: string }>,
  // Spaces-side ACL: `${conversationId}|${spacesUserId}` pairs that may access.
  spacesAccess: new Set<string>(),
  accessChecks: [] as Array<{ conversationId: string; userId: string }>,
  attachments: [] as Array<{ id: string; metadata: unknown; mimeType: string; size: number; thumbnailUrl: string | null }>,
  panelCommands: [] as Array<Record<string, unknown>>,
  preference: null as string | null,
  readAliases: [] as readonly string[],
  apps: [] as Array<{ id: string; ownerUserId: string; workspaceId: string; visibility: string; isArchived: boolean }>,
  workspaceId: "ws-1" as string | null,
}));

// Keep the suite hermetic: these modules pull in the generated Prisma client
// and Redis at import time, neither of which the ACL logic needs.
vi.mock("../lib/users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => null) }));
vi.mock("../lib/panel-signals.js", () => ({ signalArtifacts: vi.fn() }));
vi.mock("../lib/panel-focus.js", () => ({
  readPanelCommands: vi.fn(async (_conversationId: string, aliases: readonly string[]) => {
    state.readAliases = aliases;
    return state.panelCommands;
  }),
  readThreadPreference: vi.fn(async () => state.preference),
}));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0] : undefined),
  checkConversationAccess: vi.fn(async (conversationId: string, userId: string) => {
    state.accessChecks.push({ conversationId, userId });
    return state.spacesAccess.has(`${conversationId}|${userId}`) ? "ok" : "denied";
  }),
}));

vi.mock("../lib/spaces-db.js", () => ({
  getWorkspaceIdForUser: vi.fn(async () => state.workspaceId),
  requestWorkspaceHint: () => undefined,
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: (req: Request) => req.headers["x-user-id"],
  getOrgId: (req: Request) => req.headers["x-org-id"],
}));
vi.mock("../db.js", () => ({
  prisma: {
    conversationArtifact: {
      findUnique: vi.fn(async (args: { where: { id: string } }) =>
        state.artifacts.find((a) => a["id"] === args.where.id) ?? null,
      ),
      findMany: vi.fn(async (args: { where: { conversationId?: string; createdByUserId?: { in: string[] } } }) =>
        state.artifacts.filter((a) =>
          (!args.where.conversationId || a["conversationId"] === args.where.conversationId) &&
          (!args.where.createdByUserId || args.where.createdByUserId.in.includes(a["createdByUserId"])),
        ),
      ),
      update: vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = state.artifacts.find((a) => a["id"] === args.where.id);
        if (!row) throw new Error("not found");
        Object.assign(row, args.data);
        return row;
      }),
    },
    chatAttachment: {
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) =>
        state.attachments.filter((a) => args.where.id.in.includes(a.id)),
      ),
    },
    artifactApp: {
      findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) =>
        state.apps.filter((app) => args.where.id.in.includes(app.id)),
      ),
    },
    chatMessage: {
      findFirst: vi.fn(async (args: { where: { conversationId: string; userId: string | { in: string[] } } }) => {
        const candidates = typeof args.where.userId === "string" ? [args.where.userId] : args.where.userId.in;
        const hit = state.messages.find(
          (m) => m.conversationId === args.where.conversationId && candidates.includes(m.userId),
        );
        return hit ? { id: "msg-1" } : null;
      }),
    },
  },
}));

async function requestJson(
  method: string,
  url: string,
  options: { userId?: string | null; spacesUserId?: string; body?: Record<string, unknown> } = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const { conversationArtifactsRouter } = await import("./conversation-artifacts.js");
  return await new Promise((resolve, reject) => {
    let statusCode = 200;
    const req = {
      method,
      url,
      originalUrl: url,
      headers: options.userId === null
        ? {}
        : {
            "x-user-id": options.userId ?? "user-a",
            ...(options.spacesUserId ? { "x-spaces-user-id": options.spacesUserId } : {}),
          },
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
}

describe("conversation artifact route authorization", () => {
  beforeEach(() => {
    state.artifacts = [
      {
        id: "art-1",
        conversationId: "conv-1",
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
        orgId: null,
      },
    ];
    state.messages = [
      { conversationId: "conv-1", userId: "user-a" },
      { conversationId: "conv-1", userId: "user-b" },
    ];
    state.spacesAccess = new Set();
    state.accessChecks = [];
    state.attachments = [];
    state.panelCommands = [];
    state.preference = null;
    state.apps = [];
    state.workspaceId = "ws-1";
    vi.clearAllMocks();
  });

  it("lists Claw files and uploads with their type, size and whether a thumbnail exists", async () => {
    const base = { ...state.artifacts[0], kind: "FILE", refService: "CLAW" };
    state.artifacts = [
      { ...base, id: "art-pdf", refId: "att-pdf", title: "report.pdf" },
      { ...base, id: "art-zip", refId: "att-zip", title: "bundle.zip" },
      { ...base, id: "art-gone", refId: "att-gone", title: "missing.png" },
      { ...base, id: "art-upload", kind: "UPLOAD", refId: "att-upload", title: "photo.png" },
      { ...base, id: "art-spaces", kind: "UPLOAD", refService: "SPACES", refId: "att-upload", title: "photo.png" },
    ];
    state.attachments = [
      { id: "att-pdf", metadata: null, mimeType: "application/pdf", size: 2048, thumbnailUrl: "chat-attachments/a/report.pdf_thumb.jpg" },
      { id: "att-zip", metadata: null, mimeType: "application/zip", size: 99, thumbnailUrl: null },
      { id: "att-upload", metadata: null, mimeType: "image/png", size: 500, thumbnailUrl: "chat-attachments/a/photo.png_thumb.jpg" },
    ];
    const listed = await requestJson("GET", "/?conversationId=conv-1");
    const byId = Object.fromEntries(listed.body["artifacts"].map((a: Record<string, unknown>) => [a["id"], a]));
    expect(byId["art-pdf"]).toMatchObject({ mimeType: "application/pdf", size: 2048, hasThumbnail: true });
    expect(byId["art-zip"]).toMatchObject({ mimeType: "application/zip", size: 99, hasThumbnail: false });
    expect(byId["art-gone"]).not.toHaveProperty("hasThumbnail");
    expect(byId["art-upload"]).toMatchObject({ mimeType: "image/png", size: 500, hasThumbnail: true });
    expect(byId["art-spaces"]).not.toHaveProperty("mimeType");
    expect(JSON.stringify(listed.body)).not.toContain("_thumb.jpg");
  });

  it("names a build's app only to people the app lets in, and keeps the file either way", async () => {
    const base = { ...state.artifacts[0], kind: "FILE", refService: "CLAW" };
    const builds = ["private", "shared", "archived", "elsewhere"];
    state.artifacts = builds.map((name) => ({ ...base, id: `art-${name}`, refId: `att-${name}`, title: `${name}.tsx` }));
    state.attachments = builds.map((name) => ({
      id: `att-${name}`,
      metadata: { reactArtifact: { appId: `app-${name}`, versionId: `ver-${name}`, title: name } },
      mimeType: "application/json",
      size: 10,
      thumbnailUrl: null,
    }));
    const app = { ownerUserId: "user-a", workspaceId: "ws-1", visibility: "WORKSPACE", isArchived: false };
    state.apps = [
      { ...app, id: "app-private", visibility: "PRIVATE" },
      { ...app, id: "app-shared" },
      { ...app, id: "app-archived", isArchived: true },
      { ...app, id: "app-elsewhere", workspaceId: "ws-2" },
    ];
    state.spacesAccess.add("conv-1|user-b");
    const appsFor = async (userId: string): Promise<Record<string, unknown>> => {
      const listed = await requestJson("GET", "/?conversationId=conv-1", { userId });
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

  it("lets a participant GET an artifact they did not create", async () => {
    state.spacesAccess.add("conv-1|user-b");
    const got = await requestJson("GET", "/art-1", { userId: "user-b" });
    expect(got.status).toBe(200);
    expect(got.body["artifact"]).toMatchObject({ id: "art-1", title: "A's canvas" });
    expect(got.body["artifact"].openRef).toEqual({ kind: "CANVAS", service: "SPACES", refId: "cv-1" });
  });

  it("refuses a PATCH from a participant who did not create the artifact", async () => {
    state.spacesAccess.add("conv-1|user-b");
    const patched = await requestJson("PATCH", "/art-1", { userId: "user-b", body: { title: "hijacked" } });
    expect(patched.status).toBe(403);
    expect(state.artifacts[0]?.["title"]).toBe("A's canvas");
  });

  it("lets the creator PATCH their own artifact", async () => {
    const patched = await requestJson("PATCH", "/art-1", { userId: "user-a", body: { title: "Renamed", pinned: true } });
    expect(patched.status).toBe(200);
    expect(state.artifacts[0]).toMatchObject({ title: "Renamed", pinned: true });
  });

  it("404s a GET and a PATCH from someone outside the conversation", async () => {
    expect((await requestJson("GET", "/art-1", { userId: "user-c" })).status).toBe(404);
    expect((await requestJson("PATCH", "/art-1", { userId: "user-c", body: { pinned: true } })).status).toBe(404);
  });

  it("401s an unauthenticated PATCH", async () => {
    expect((await requestJson("PATCH", "/art-1", { userId: null, body: { pinned: true } })).status).toBe(401);
  });

  describe("collaborators who have not posted (XYNE-66344)", () => {
    beforeEach(() => {
      state.artifacts.push({
        ...state.artifacts[0],
        id: "art-thread",
        conversationId: "thread-1",
        refId: "pv-1",
        kind: "PREVIEW",
        title: "Owner's preview",
        createdByUserId: "user-a",
      });
      state.artifacts.push({
        ...state.artifacts[0],
        id: "art-chat",
        conversationId: "chat-abc",
        refId: "pv-2",
        kind: "PREVIEW",
        title: "Owner's direct-chat preview",
        createdByUserId: "user-a",
      });
      state.messages.push({ conversationId: "thread-1", userId: "user-a" });
      state.messages.push({ conversationId: "chat-abc", userId: "user-a" });
    });

    it("lists the owner's artifacts to a channel member who has never posted", async () => {
      state.spacesAccess.add("thread-1|spaces-d");
      const listed = await requestJson("GET", "/?conversationId=thread-1", { userId: "user-d", spacesUserId: "spaces-d" });
      expect(listed.status).toBe(200);
      expect(listed.body["artifacts"].map((a: { id: string }) => a.id)).toEqual(["art-thread"]);
      // Spaces' ACL is keyed by the workspace-scoped id, not the canonical one.
      expect(state.accessChecks).toEqual([{ conversationId: "thread-1", userId: "spaces-d" }]);
    });

    it("lets that member GET and comment-read the artifact directly", async () => {
      state.spacesAccess.add("thread-1|spaces-d");
      expect((await requestJson("GET", "/art-thread", { userId: "user-d", spacesUserId: "spaces-d" })).status).toBe(200);
    });

    it("still refuses that member a PATCH — writes stay creator-only", async () => {
      state.spacesAccess.add("thread-1|spaces-d");
      const patched = await requestJson("PATCH", "/art-thread", {
        userId: "user-d",
        spacesUserId: "spaces-d",
        body: { title: "hijacked" },
      });
      expect(patched.status).toBe(403);
    });

    it("sends the thread's panel commands and preference to a member who can read it", async () => {
      state.spacesAccess.add("thread-1|spaces-d");
      state.panelCommands = [{ home: true }, { closeTab: "Plan" }];
      state.preference = "open";
      const listed = await requestJson("GET", "/?conversationId=thread-1", { userId: "user-d", spacesUserId: "spaces-d" });
      expect(listed.body["commands"]).toEqual([{ home: true }, { closeTab: "Plan" }]);
      expect(listed.body["preference"]).toBe("open");
      expect(state.readAliases).toEqual(expect.arrayContaining(["user-d"]));
    });

    it("keeps the thread's panel commands and preference from a user Spaces denies", async () => {
      state.panelCommands = [{ home: true }, { closeTab: "Plan" }];
      state.preference = "open";
      const listed = await requestJson("GET", "/?conversationId=thread-1", { userId: "user-e", spacesUserId: "spaces-e" });
      expect(listed.status).toBe(200);
      expect(listed.body["artifacts"]).toEqual([]);
      expect(listed.body).not.toHaveProperty("commands");
      expect(listed.body).not.toHaveProperty("preference");
    });

    it("hides the artifacts from a user Spaces denies", async () => {
      const listed = await requestJson("GET", "/?conversationId=thread-1", { userId: "user-e", spacesUserId: "spaces-e" });
      expect(listed.body["artifacts"]).toEqual([]);
      expect((await requestJson("GET", "/art-thread", { userId: "user-e", spacesUserId: "spaces-e" })).status).toBe(404);
    });

    it("keeps a removed member who once posted to their own items", async () => {
      state.messages.push({ conversationId: "thread-1", userId: "user-e" });
      state.artifacts.push({ ...state.artifacts[1], id: "art-own", refId: "pv-3", createdByUserId: "user-e" });
      state.panelCommands = [{ home: true }];
      const listed = await requestJson("GET", "/?conversationId=thread-1", { userId: "user-e", spacesUserId: "spaces-e" });
      expect(listed.body["artifacts"].map((a: { id: string }) => a.id)).toEqual(["art-own"]);
      expect(listed.body).not.toHaveProperty("commands");
      expect((await requestJson("GET", "/art-thread", { userId: "user-e", spacesUserId: "spaces-e" })).status).toBe(404);
      expect((await requestJson("GET", "/art-own", { userId: "user-e", spacesUserId: "spaces-e" })).status).toBe(200);
    });

    it("lets the owner of a direct chat read it without asking Spaces", async () => {
      const listed = await requestJson("GET", "/?conversationId=chat-abc", { userId: "user-a" });
      expect(listed.body["artifacts"].map((a: { id: string }) => a.id)).toEqual(["art-chat"]);
      expect(state.accessChecks).toEqual([]);
    });

    it("does not consult Spaces for direct chats, so they keep the posted-or-created rule", async () => {
      state.spacesAccess.add("chat-abc|spaces-d");
      const listed = await requestJson("GET", "/?conversationId=chat-abc", { userId: "user-d", spacesUserId: "spaces-d" });
      expect(listed.body["artifacts"]).toEqual([]);
      expect(state.accessChecks).toEqual([]);
    });

    it("falls back to x-user-id when requireAuth stamped no separate Spaces id (legacy ids)", async () => {
      state.spacesAccess.add("thread-1|user-d");
      const listed = await requestJson("GET", "/?conversationId=thread-1", { userId: "user-d" });
      expect(listed.body["artifacts"].map((a: { id: string }) => a.id)).toEqual(["art-thread"]);
      expect(state.accessChecks).toEqual([{ conversationId: "thread-1", userId: "user-d" }]);
    });
  });
});
