import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";

/**
 * Drives the real chatProjectRepository against an in-memory prisma that runs
 * the real ACL backstop (acl/memory-db.testkit.ts), so the owner and org scope
 * these routes depend on is genuinely exercised rather than stubbed out. Each
 * request runs as a user principal, the way requireAuth sets it.
 *
 * `../repositories/index.js` is replaced with just the one repository: the real
 * barrel pulls ~30 modules, some of which reach config.ts and die on a missing
 * ENCRYPTION_KEY at import.
 */

const state = vi.hoisted(() => ({
  projects: [] as Array<Record<string, any>>,
  items: [] as Array<Record<string, any>>,
  messages: [] as Array<Record<string, any>>,
  knowledge: [] as Array<Record<string, any>>,
  attachments: [] as Array<Record<string, any>>,
}));

// The memory db reads and writes these arrays, so tests seed and inspect them directly.
const tables = vi.hoisted(() => ({
  get ChatProject() { return state.projects; },
  set ChatProject(v) { state.projects = v; },
  get ChatProjectItem() { return state.items; },
  set ChatProjectItem(v) { state.items = v; },
  get ChatMessage() { return state.messages; },
  set ChatMessage(v) { state.messages = v; },
  get ChatProjectKnowledge() { return state.knowledge; },
  set ChatProjectKnowledge(v) { state.knowledge = v; },
  get ChatAttachment() { return state.attachments; },
  set ChatAttachment(v) { state.attachments = v; },
}));

vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(tables as never, {
    ChatProjectItem: [["conversationId", "userId"]],
    ChatProjectKnowledge: [["projectId", "type", "refId"]],
  }, { ChatProject: [["ChatProjectItem", "projectId"]] });
  return { prisma: db.client };
});

vi.mock("../repositories/index.js", async () => {
  const actual = await vi.importActual<typeof import("../repositories/chatProjectRepository.js")>(
    "../repositories/chatProjectRepository.js",
  );
  const knowledge = await vi.importActual<
    typeof import("../repositories/chatProjectKnowledgeRepository.js")
  >("../repositories/chatProjectKnowledgeRepository.js");
  return {
    chatProjectRepository: actual.chatProjectRepository,
    chatProjectKnowledgeRepository: knowledge.chatProjectKnowledgeRepository,
    chatAttachmentRepository: (
      await vi.importActual<typeof import("../repositories/chatAttachmentRepository.js")>(
        "../repositories/chatAttachmentRepository.js",
      )
    ).chatAttachmentRepository,
    isChatProjectKnowledgeType: knowledge.isChatProjectKnowledgeType,
    DuplicateKnowledgeError: knowledge.DuplicateKnowledgeError,
  };
});

vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  createTraceId: () => "trace",
}));

import { runAs, type Principal } from "../acl/principal.js";
const { MARKER, storeText } = vi.hoisted(() => {
  const MARKER = `⟦text:t_${"a".repeat(24)}⟧`;
  return { MARKER, storeText: vi.fn(async () => ({ marker: MARKER })) };
});
vi.mock("../lib/data-plane.js", () => ({ storeText }));
// texts.ts's TextInput; its textSource without the service lookup (a browser's string is refused there).
vi.mock("./texts.js", async () => {
  const { z } = await import("zod");
  return {
    TextInput: z.union([z.string(), z.object({ box: z.record(z.string(), z.unknown()), deviceSignature: z.string() }).strict()]),
    textSource: (req: Request, input: unknown) => ({
      source: typeof input === "string" ? { plain: input, reason: req.headers["x-platform"] === "mobile" ? "mobile" : "agent-create-api" } : input,
    }),
  };
});

import { prisma } from "../db.js";

const CANONICAL = "user-canonical";
const SPACES_ALIAS = "user-spaces-alias";
const ORG = "org-1";

interface CallOptions {
  platform?: string;
  userId?: string | null;
  spacesUserId?: string;
  orgId?: string | null;
  body?: Record<string, unknown>;
}

/** The principal requireAuth would set: the person's ids and their org. */
function principalFor(options: CallOptions): Principal | undefined {
  if (options.userId === null) return undefined;
  const userId = options.userId ?? CANONICAL;
  const ids = [userId, ...(options.spacesUserId ? [options.spacesUserId] : [])];
  return { kind: "user", userId, ids, orgId: options.orgId === null ? undefined : options.orgId ?? ORG };
}

/** Run outside a request as the default caller, for the exported helpers. */
const asCaller = <T>(fn: () => Promise<T>): Promise<T> => runAs(principalFor({ spacesUserId: SPACES_ALIAS })!, fn);

async function requestJson(
  method: string,
  url: string,
  options: CallOptions = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const { chatProjectsRouter } = await import("./chat-projects.js");

  const send = () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let statusCode = 200;
    const req = {
      method,
      url,
      originalUrl: url,
      headers: options.platform ? { "x-platform": options.platform } : {},
      body: options.body ?? {},
      query: {},
    } as unknown as Request;

    const res = {
      status(code: number) { statusCode = code; return this; },
      setHeader() { return this; },
      json(payload: Record<string, any>) { resolve({ status: statusCode, body: payload }); return this; },
      // A 204 answers with no body, so it ends the response rather than
      // sending JSON.
      end() { resolve({ status: statusCode, body: {} }); return this; },
    } as unknown as Response;

    (chatProjectsRouter as unknown as {
      handle: (req: Request, res: Response, next: (err?: unknown) => void) => void;
    }).handle(req, res, (err?: unknown) => {
      if (err) reject(err);
      else resolve({ status: 404, body: { success: false, error: "no route" } });
    });
  });
  const principal = principalFor(options);
  return principal ? runAs(principal, send) : send();
}

describe("chat project routes", () => {
  beforeEach(() => {
    state.projects = [
      { id: "proj-theirs", ownerUserId: "user-other", orgId: ORG, name: "Theirs", icon: null, instructions: "", instructionsEnabled: true, spacesProjectId: null, defaultAgentSlug: null, sortOrder: 0 },
      { id: "proj-otherorg", ownerUserId: CANONICAL, orgId: "org-2", name: "Other org", icon: null, instructions: "", instructionsEnabled: true, spacesProjectId: null, defaultAgentSlug: null, sortOrder: 0 },
    ];
    state.items = [];
    state.messages = [
      { conversationId: "conv-1", userId: CANONICAL, agentSlug: "assistant" },
      { conversationId: "conv-1", userId: CANONICAL, agentSlug: "researcher" },
    ];
    state.knowledge = [];
    state.attachments = [
      { id: "att-1", uploaderUserId: CANONICAL, orgId: ORG, url: "chat-attachments/org-1/att-1.pdf", mimeType: "application/pdf", size: 2048, originalFilename: "Spec.pdf" },
      { id: "att-theirs", uploaderUserId: "user-other", orgId: ORG, url: "chat-attachments/org-1/att-theirs.pdf", mimeType: "application/pdf", size: 99, originalFilename: "Theirs.pdf" },
    ];
    vi.clearAllMocks();
  });

  describe("project knowledge", () => {
    const addProject = (): void => {
      state.projects.push({
        id: "proj-mine",
        ownerUserId: CANONICAL,
        orgId: ORG,
        name: "Mine",
        icon: null,
        instructions: "",
        instructionsEnabled: true,
        spacesProjectId: null,
        defaultAgentSlug: null,
        sortOrder: 1,
      });
    };

    const FILE_ITEM = { type: "file", refId: "att-1", title: "Spec.pdf" };

    it("attaches, lists and detaches an item", async () => {
      addProject();

      const created = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: FILE_ITEM,
      });
      expect(created.status).toBe(201);
      expect(created.body["data"]).toMatchObject({
        projectId: "proj-mine",
        type: "file",
        refId: "att-1",
        storagePath: "chat-attachments/org-1/att-1.pdf",
      });

      const listed = await requestJson("GET", "/chat/projects/proj-mine/knowledge");
      expect(listed.status).toBe(200);
      expect(listed.body["data"]).toHaveLength(1);

      const id = created.body["data"]["id"] as string;
      const removed = await requestJson("DELETE", `/chat/projects/proj-mine/knowledge/${id}`);
      expect(removed.status).toBe(204);

      const after = await requestJson("GET", "/chat/projects/proj-mine/knowledge");
      expect(after.body["data"]).toHaveLength(0);
    });

    it("stamps orgId from the project row, never from the request body", async () => {
      addProject();

      const created = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: { ...FILE_ITEM, orgId: "org-attacker" },
      });

      expect(created.status).toBe(201);
      expect(state.knowledge[0]!["orgId"]).toBe(ORG);
    });

    it("answers 409 when the same item is attached twice", async () => {
      addProject();
      await requestJson("POST", "/chat/projects/proj-mine/knowledge", { body: FILE_ITEM });

      const again = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: FILE_ITEM,
      });

      expect(again.status).toBe(409);
      expect(state.knowledge).toHaveLength(1);
    });

    it("resolves a file's storage path from the attachment row, ignoring the request", async () => {
      addProject();

      const created = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: {
          ...FILE_ITEM,
          storagePath: "local-harness-sessions/user-other/conv-9/claude.jsonl",
          mimeType: "text/evil",
          size: -1,
        },
      });

      expect(created.status).toBe(201);
      expect(created.body["data"]).toMatchObject({
        storagePath: "chat-attachments/org-1/att-1.pdf",
        mimeType: "application/pdf",
        size: 2048,
      });
    });

    it("answers 404 for a file the caller does not own", async () => {
      addProject();

      const got = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: { type: "file", refId: "att-theirs", title: "Theirs" },
      });

      expect(got.status).toBe(404);
      expect(state.knowledge).toHaveLength(0);
    });

    it("answers 404 for a file id that does not exist", async () => {
      addProject();

      const got = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: { type: "file", refId: "att-nope", title: "Ghost" },
      });

      expect(got.status).toBe(404);
    });

    it("refuses more than the per-project item cap", async () => {
      addProject();
      state.knowledge = Array.from({ length: 50 }, (_, i) => ({
        id: `know-${i}`,
        projectId: "proj-mine",
        orgId: ORG,
        type: "channel",
        refId: `chan-${i}`,
      }));

      const got = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: { type: "channel", refId: "chan-extra", title: "One too many" },
      });

      expect(got.status).toBe(400);
      expect(got.body["error"]).toMatch(/at most 50/);
    });

    it("rejects an unknown type", async () => {
      addProject();

      const got = await requestJson("POST", "/chat/projects/proj-mine/knowledge", {
        body: { type: "spreadsheet", refId: "x", title: "X" },
      });

      expect(got.status).toBe(400);
    });

    it("answers 404 for another user's project", async () => {
      const listed = await requestJson("GET", "/chat/projects/proj-theirs/knowledge");
      const created = await requestJson("POST", "/chat/projects/proj-theirs/knowledge", {
        body: FILE_ITEM,
      });

      expect(listed.status).toBe(404);
      expect(created.status).toBe(404);
      expect(state.knowledge).toHaveLength(0);
    });

    it("answers 404 for a project in another org", async () => {
      const got = await requestJson("GET", "/chat/projects/proj-otherorg/knowledge");
      expect(got.status).toBe(404);
    });

    it("will not detach an item belonging to a different project", async () => {
      addProject();
      await requestJson("POST", "/chat/projects/proj-mine/knowledge", { body: FILE_ITEM });
      const id = state.knowledge[0]!["id"] as string;

      state.projects.push({
        id: "proj-second",
        ownerUserId: CANONICAL,
        orgId: ORG,
        name: "Second",
        icon: null,
        instructions: "",
        instructionsEnabled: true,
        spacesProjectId: null,
        defaultAgentSlug: null,
        sortOrder: 2,
      });

      const got = await requestJson("DELETE", `/chat/projects/proj-second/knowledge/${id}`);

      expect(got.status).toBe(404);
      expect(state.knowledge).toHaveLength(1);
    });
  });

  describe("full CRUD lifecycle", () => {
    it("creates, lists, reads, updates and deletes", async () => {
      const created = await requestJson("POST", "/chat/projects", {
        platform: "mobile",
        body: {
          name: "  Research  ",
          icon: "flask",
          instructions: "Cite sources.",
          instructionsEnabled: true,
          spacesProjectId: "spaces-proj-9",
          defaultAgentSlug: "assistant",
        },
      });
      expect(created.status).toBe(201);
      // The text is put at the data plane; the column holds its marker.
      expect(storeText).toHaveBeenCalledWith(
        { orgId: ORG, userId: CANONICAL },
        "project-instructions",
        { orgId: ORG, projectId: created.body["data"]["id"], ownerUserId: CANONICAL },
        { plain: "Cite sources.", reason: "mobile" },
        { base: undefined },
      );
      expect(created.body["data"]).toMatchObject({
        name: "Research",
        icon: "flask",
        instructions: MARKER,
        instructionsEnabled: true,
        spacesProjectId: "spaces-proj-9",
        defaultAgentSlug: "assistant",
        ownerUserId: CANONICAL,
        orgId: ORG,
        chatCount: 0,
      });
      const id = created.body["data"]["id"] as string;

      const listed = await requestJson("GET", "/chat/projects");
      expect(listed.status).toBe(200);
      expect(listed.body["data"].map((p: any) => p.id)).toEqual([id]);

      const fetched = await requestJson("GET", `/chat/projects/${id}`);
      expect(fetched.status).toBe(200);
      expect(fetched.body["data"]).toMatchObject({ id, conversationIds: [], chatCount: 0 });

      const patched = await requestJson("PATCH", `/chat/projects/${id}`, {
        body: { name: "Research v2", instructionsEnabled: false },
      });
      expect(patched.status).toBe(200);
      expect(patched.body["data"]).toMatchObject({ name: "Research v2", instructionsEnabled: false });
      // A PATCH writes only what it was sent.
      expect(patched.body["data"]["instructions"]).toBe(MARKER);

      const deleted = await requestJson("DELETE", `/chat/projects/${id}`);
      expect(deleted.status).toBe(200);
      expect(deleted.body["data"]).toMatchObject({ id, deleted: true });

      expect((await requestJson("GET", `/chat/projects/${id}`)).status).toBe(404);
    });

    it("reports chat counts on the list", async () => {
      const created = await requestJson("POST", "/chat/projects", { body: { name: "Counted" } });
      const id = created.body["data"]["id"] as string;
      state.items.push(
        { conversationId: "conv-1", userId: CANONICAL, projectId: id, orgId: ORG },
        { conversationId: "conv-2", userId: CANONICAL, projectId: id, orgId: ORG },
      );

      const listed = await requestJson("GET", "/chat/projects");
      expect(listed.body["data"][0]).toMatchObject({ id, chatCount: 2 });
    });

    it("reorders the caller's projects", async () => {
      const a = (await requestJson("POST", "/chat/projects", { body: { name: "A" } })).body["data"]["id"];
      const b = (await requestJson("POST", "/chat/projects", { body: { name: "B" } })).body["data"]["id"];

      const reordered = await requestJson("PUT", "/chat/projects/reorder", {
        body: { projectIds: [b, a] },
      });
      expect(reordered.status).toBe(200);
      expect(reordered.body["data"]).toEqual({ reordered: 2 });

      const listed = await requestJson("GET", "/chat/projects");
      expect(listed.body["data"].map((p: any) => p.id)).toEqual([b, a]);
    });

    it("does not read 'reorder' as a project id", async () => {
      const got = await requestJson("PUT", "/chat/projects/reorder", { body: { projectIds: [] } });
      expect(got.status).toBe(200);
    });
  });

  describe("owner isolation", () => {
    it("returns 404, not 403, when reading another user's project", async () => {
      const got = await requestJson("GET", "/chat/projects/proj-theirs");
      expect(got.status).toBe(404);
      expect(got.body["error"]).toBe("Not found");
    });

    it("lets neither a same-org user nor another org's user touch A's project knowledge", async () => {
      state.projects.push({ id: "proj-a", ownerUserId: CANONICAL, orgId: ORG, name: "A", sortOrder: 0 });
      state.knowledge.push({ id: "know-a", projectId: "proj-a", orgId: ORG, type: "file", refId: "att-1", title: "Spec.pdf" });
      for (const intruder of [{ userId: "user-b" }, { userId: "user-c", orgId: "org-2" }]) {
        expect((await requestJson("GET", "/chat/projects/proj-a/knowledge", intruder)).status).toBe(404);
        const added = await requestJson("POST", "/chat/projects/proj-a/knowledge", {
          ...intruder,
          body: { type: "channel", refId: "ch-1", title: "Channel" },
        });
        expect(added.status).toBe(404);
        expect((await requestJson("DELETE", "/chat/projects/proj-a/knowledge/know-a", intruder)).status).toBe(404);
      }
      expect(state.knowledge.map((k) => k["id"])).toEqual(["know-a"]);
    });

    it("refuses filing another person's attachment into one's own project", async () => {
      state.projects.push({ id: "proj-b", ownerUserId: "user-b", orgId: ORG, name: "B", sortOrder: 0 });
      const got = await requestJson("POST", "/chat/projects/proj-b/knowledge", {
        userId: "user-b",
        body: { type: "file", refId: "att-1", title: "A's file" },
      });
      expect(got.status).toBe(404);
      expect(state.knowledge).toEqual([]);
    });

    it("returns 404, not 403, when patching another user's project", async () => {
      const got = await requestJson("PATCH", "/chat/projects/proj-theirs", { body: { name: "hijacked" } });
      expect(got.status).toBe(404);
      expect(state.projects.find((p) => p["id"] === "proj-theirs")?.["name"]).toBe("Theirs");
    });

    it("returns 404, not 403, when deleting another user's project", async () => {
      const got = await requestJson("DELETE", "/chat/projects/proj-theirs");
      expect(got.status).toBe(404);
      expect(state.projects.some((p) => p["id"] === "proj-theirs")).toBe(true);
    });

    it("never lists another user's project", async () => {
      const listed = await requestJson("GET", "/chat/projects");
      expect(listed.body["data"]).toEqual([]);
    });

    it("hides the caller's own project in another org", async () => {
      expect((await requestJson("GET", "/chat/projects/proj-otherorg")).status).toBe(404);
    });

    it("skips unowned ids in a reorder instead of failing the request", async () => {
      const mine = (await requestJson("POST", "/chat/projects", { body: { name: "Mine" } })).body["data"]["id"];
      const got = await requestJson("PUT", "/chat/projects/reorder", {
        body: { projectIds: ["proj-theirs", mine] },
      });
      expect(got.status).toBe(200);
      expect(got.body["data"]).toEqual({ reordered: 1 });
      expect(state.projects.find((p) => p["id"] === "proj-theirs")?.["sortOrder"]).toBe(0);
    });
  });

  describe("deleting a project preserves its chats", () => {
    it("drops membership rows and leaves every chat message in place", async () => {
      const id = (await requestJson("POST", "/chat/projects", { body: { name: "Doomed" } })).body["data"]["id"];
      state.items.push({ conversationId: "conv-1", userId: CANONICAL, projectId: id, orgId: ORG });

      const deleted = await requestJson("DELETE", `/chat/projects/${id}`);
      expect(deleted.status).toBe(200);

      expect(state.items.some((i) => i["projectId"] === id)).toBe(false);
      // The chat itself survives and falls back to the main list.
      expect(state.messages.filter((m) => m["conversationId"] === "conv-1")).toHaveLength(2);
    });
  });

  describe("verified id aliases", () => {
    it("lists a project owned under the Spaces alias", async () => {
      state.projects.push({
        id: "proj-alias", ownerUserId: SPACES_ALIAS, orgId: ORG, name: "Alias-owned",
        icon: null, instructions: "", instructionsEnabled: true, spacesProjectId: null,
        defaultAgentSlug: null, sortOrder: 0,
      });

      const listed = await requestJson("GET", "/chat/projects", { spacesUserId: SPACES_ALIAS });
      expect(listed.body["data"].map((p: any) => p.id)).toEqual(["proj-alias"]);
    });

    it("counts membership rows held under either id", async () => {
      const id = (await requestJson("POST", "/chat/projects", { body: { name: "Mixed" } })).body["data"]["id"];
      state.items.push(
        { conversationId: "conv-a", userId: CANONICAL, projectId: id, orgId: ORG },
        { conversationId: "conv-b", userId: SPACES_ALIAS, projectId: id, orgId: ORG },
      );

      const listed = await requestJson("GET", "/chat/projects", { spacesUserId: SPACES_ALIAS });
      expect(listed.body["data"][0]).toMatchObject({ chatCount: 2 });
    });

    it("writes a new project under the canonical id, not the alias", async () => {
      const created = await requestJson("POST", "/chat/projects", {
        spacesUserId: SPACES_ALIAS,
        body: { name: "Owned" },
      });
      expect(created.body["data"]["ownerUserId"]).toBe(CANONICAL);
    });
  });

  describe("identity and org context", () => {
    it("refuses a request with no principal", async () => {
      expect((await requestJson("GET", "/chat/projects", { userId: null })).status).toBe(403);
    });

    it("refuses a person with no org", async () => {
      expect((await requestJson("GET", "/chat/projects", { orgId: null })).status).toBe(400);
    });
  });

  describe("validation", () => {
    it("requires a name on create", async () => {
      const got = await requestJson("POST", "/chat/projects", { body: { icon: "flask" } });
      expect(got.status).toBe(400);
      expect(got.body["error"]).toBe("name is required");
    });

    it("rejects a blank name", async () => {
      expect((await requestJson("POST", "/chat/projects", { body: { name: "   " } })).status).toBe(400);
    });

    it("rejects an over-long name", async () => {
      const got = await requestJson("POST", "/chat/projects", { body: { name: "x".repeat(121) } });
      expect(got.status).toBe(400);
    });

    it("makes a sealed project with the intake's row id, and needs one", async () => {
      const sealed = { box: { keyId: "k" }, deviceSignature: "sig" };
      expect((await requestJson("POST", "/chat/projects", { body: { name: "Sealed", instructions: sealed } })).status).toBe(400);
      const id = `c${"b".repeat(24)}`;
      const got = await requestJson("POST", "/chat/projects", { body: { id, name: "Sealed", instructions: sealed } });
      expect(got.status).toBe(201);
      expect(got.body["data"]).toMatchObject({ id, instructions: MARKER });
      expect(storeText).toHaveBeenLastCalledWith(expect.anything(), "project-instructions", expect.objectContaining({ projectId: id }), sealed, { base: undefined });
    });

    it("rejects instructions over the cap", async () => {
      const got = await requestJson("POST", "/chat/projects", {
        body: { name: "Big", instructions: "x".repeat(10_001) },
      });
      expect(got.status).toBe(400);
    });

    it("rejects a non-boolean instructionsEnabled", async () => {
      const got = await requestJson("POST", "/chat/projects", {
        body: { name: "Bad", instructionsEnabled: "yes" },
      });
      expect(got.status).toBe(400);
    });

    it("rejects an empty PATCH", async () => {
      const id = (await requestJson("POST", "/chat/projects", { body: { name: "P" } })).body["data"]["id"];
      const got = await requestJson("PATCH", `/chat/projects/${id}`, { body: {} });
      expect(got.status).toBe(400);
      expect(got.body["error"]).toBe("No updatable fields supplied");
    });

    it("clears a nullable field when sent empty", async () => {
      const id = (await requestJson("POST", "/chat/projects", {
        body: { name: "P", icon: "flask" },
      })).body["data"]["id"];
      const got = await requestJson("PATCH", `/chat/projects/${id}`, { body: { icon: "" } });
      expect(got.status).toBe(200);
      expect(got.body["data"]["icon"]).toBeNull();
    });

    it("rejects a reorder payload that is not an array of ids", async () => {
      const got = await requestJson("PUT", "/chat/projects/reorder", { body: { projectIds: "nope" } });
      expect(got.status).toBe(400);
    });
  });
});

const ALIASES = [CANONICAL, SPACES_ALIAS];
const load = () => import("./chat-projects.js");

describe("prepareProjectMove", () => {
  /** Validate then perform — the order the route now uses, so a rejected
   *  project never reaches a write. */
  const runMove = async (args: {
    conversationId: string;
    ownerUserId: string;
    ownerOrgId: string;
    aliases: string[];
    projectId: string | null;
  }) => {
    const { prepareProjectMove } = await load();
    return asCaller(async () => {
      const move = await prepareProjectMove(args);
      if (move.status === "ok") {
        await move.apply();
      }
      return move;
    });
  };

  beforeEach(() => {
    state.projects = [
      { id: "proj-mine", ownerUserId: CANONICAL, orgId: ORG, name: "Mine", sortOrder: 0 },
      { id: "proj-theirs", ownerUserId: "user-other", orgId: ORG, name: "Theirs", sortOrder: 0 },
      { id: "proj-otherorg", ownerUserId: CANONICAL, orgId: "org-2", name: "Elsewhere", sortOrder: 0 },
    ];
    state.items = [];
    vi.clearAllMocks();
  });

  it("files a chat into a project the caller owns", async () => {
    const result = await runMove({
      conversationId: "conv-1", ownerUserId: CANONICAL, ownerOrgId: ORG,
      aliases: ALIASES, projectId: "proj-mine",
    });

    expect(result).toMatchObject({ status: "ok", projectId: "proj-mine" });
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      conversationId: "conv-1", userId: CANONICAL, projectId: "proj-mine",
    });
  });

  it("writes nothing until apply is called", async () => {
    const { prepareProjectMove } = await load();
    const move = await asCaller(() => prepareProjectMove({
      conversationId: "conv-1", ownerUserId: CANONICAL, ownerOrgId: ORG,
      aliases: ALIASES, projectId: "proj-mine",
    }));

    expect(move.status).toBe("ok");
    // The route runs the title and pin writes between prepare and apply. If
    // validating also wrote, a later rejection would leave a half-applied
    // PATCH — which is what let a bad project id save a title and then 404.
    expect(state.items).toHaveLength(0);

    if (move.status === "ok") {
      await asCaller(() => move.apply());
    }
    expect(state.items).toHaveLength(1);
  });

  it("stamps the item's orgId from the project row", async () => {
    await runMove({
      conversationId: "conv-1", ownerUserId: CANONICAL, ownerOrgId: ORG,
      aliases: ALIASES, projectId: "proj-mine",
    });
    const project = state.projects.find((p) => p["id"] === "proj-mine");
    expect(state.items[0]?.["orgId"]).toBe(project?.["orgId"]);
  });

  it("writes membership under the conversation's own id, not the first alias", async () => {
    await runMove({
      conversationId: "conv-1", ownerUserId: SPACES_ALIAS, ownerOrgId: ORG,
      aliases: ALIASES, projectId: "proj-mine",
    });
    expect(state.items[0]?.["userId"]).toBe(SPACES_ALIAS);
  });

  it("sweeps a row filed earlier under the other alias, leaving one", async () => {
    state.items = [{ conversationId: "conv-1", userId: SPACES_ALIAS, projectId: "proj-mine", orgId: ORG }];
    await runMove({
      conversationId: "conv-1", ownerUserId: CANONICAL, ownerOrgId: ORG,
      aliases: ALIASES, projectId: "proj-mine",
    });
    expect(state.items.filter((i) => i["conversationId"] === "conv-1")).toHaveLength(1);
  });

  it("unfiles on null and writes nothing", async () => {
    state.items = [{ conversationId: "conv-1", userId: CANONICAL, projectId: "proj-mine", orgId: ORG }];
    const result = await runMove({
      conversationId: "conv-1", ownerUserId: CANONICAL, ownerOrgId: ORG,
      aliases: ALIASES, projectId: null,
    });

    expect(result).toMatchObject({ status: "ok", projectId: null });
    expect(state.items).toHaveLength(0);
  });

  it("refuses a project owned by someone else and files nothing", async () => {
    const result = await runMove({
      conversationId: "conv-1", ownerUserId: CANONICAL, ownerOrgId: ORG,
      aliases: ALIASES, projectId: "proj-theirs",
    });

    expect(result).toEqual({ status: "project-not-found" });
    expect(state.items).toHaveLength(0);
  });

  it("refuses a project in another org", async () => {
    const result = await runMove({
      conversationId: "conv-1", ownerUserId: CANONICAL, ownerOrgId: ORG,
      aliases: ALIASES, projectId: "proj-otherorg",
    });

    expect(result).toEqual({ status: "project-not-found" });
    expect(state.items).toHaveLength(0);
  });
});

describe("resolveProjectScope", () => {
  beforeEach(() => {
    state.projects = [
      { id: "proj-mine", ownerUserId: CANONICAL, orgId: ORG, name: "Mine", sortOrder: 0 },
      { id: "proj-empty", ownerUserId: CANONICAL, orgId: ORG, name: "Empty", sortOrder: 1 },
      { id: "proj-theirs", ownerUserId: "user-other", orgId: ORG, name: "Theirs", sortOrder: 0 },
    ];
    state.items = [
      { conversationId: "conv-a", userId: CANONICAL, projectId: "proj-mine", orgId: ORG },
      { conversationId: "conv-b", userId: SPACES_ALIAS, projectId: "proj-mine", orgId: ORG },
      { conversationId: "conv-theirs", userId: "user-other", projectId: "proj-theirs", orgId: ORG },
    ];
    vi.clearAllMocks();
  });

  it("does not filter when no project is requested", async () => {
    const { resolveProjectScope } = await load();
    const got = await asCaller(() => resolveProjectScope({ projectParam: undefined, userIds: ALIASES, orgId: ORG }));
    expect(got).toEqual({ status: "ok", scope: undefined });
  });

  it("narrows to the project's chats, across both aliases", async () => {
    const { resolveProjectScope } = await load();
    const got = await asCaller(() => resolveProjectScope({ projectParam: "proj-mine", userIds: ALIASES, orgId: ORG }));

    expect(got.status).toBe("ok");
    const only = got.status === "ok" ? got.scope?.only ?? [] : [];
    expect([...only].sort()).toEqual(["conv-a", "conv-b"]);
  });

  it("returns an EMPTY only-set for an empty project, never undefined", async () => {
    const { resolveProjectScope } = await load();
    const got = await asCaller(() => resolveProjectScope({ projectParam: "proj-empty", userIds: ALIASES, orgId: ORG }));

    expect(got).toEqual({ status: "ok", scope: { only: [] } });
    // The distinction that matters: an empty project lists nothing, whereas
    // `undefined` would list the caller's entire history.
    const scope = got.status === "ok" ? got.scope : undefined;
    expect(scope?.only).toBeDefined();
  });

  it("excludes every filed chat for ?projectId=none", async () => {
    const { resolveProjectScope } = await load();
    const got = await asCaller(() => resolveProjectScope({ projectParam: "none", userIds: ALIASES, orgId: ORG }));

    expect(got.status).toBe("ok");
    const exclude = got.status === "ok" ? got.scope?.exclude ?? [] : [];
    expect([...exclude].sort()).toEqual(["conv-a", "conv-b"]);
  });

  it("excludes nothing for ?projectId=none when the user has filed nothing", async () => {
    state.items = [];
    const { resolveProjectScope } = await load();
    const got = await asCaller(() => resolveProjectScope({ projectParam: "none", userIds: ALIASES, orgId: ORG }));
    expect(got).toEqual({ status: "ok", scope: { exclude: [] } });
  });

  it("refuses another user's project id", async () => {
    const { resolveProjectScope } = await load();
    const got = await asCaller(() => resolveProjectScope({ projectParam: "proj-theirs", userIds: ALIASES, orgId: ORG }));
    expect(got).toEqual({ status: "project-not-found" });
  });

  it("refuses when no org could be resolved", async () => {
    const { resolveProjectScope } = await load();
    const got = await asCaller(() => resolveProjectScope({ projectParam: "proj-mine", userIds: ALIASES, orgId: undefined }));
    expect(got).toEqual({ status: "project-not-found" });
  });
});
