import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

/**
 * Write access is the org-level analogue of the agent rule: creator or org
 * admin. Reads are org-wide. Anything belonging to another
 * org must read as missing (404), never as forbidden (403) — a 403 would confirm
 * the id exists.
 */

const state = vi.hoisted(() => ({
  systems: [] as Array<Record<string, any>>,
  pins: [] as Array<Record<string, any>>,
  messages: [] as Array<{ conversationId: string; userId: string }>,
  orgAdmins: new Set<string>(),
}));

const plane = vi.hoisted(() => ({ storeText: vi.fn(), deleteTexts: vi.fn(async (..._args: unknown[]) => 0) }));
vi.mock("../lib/data-plane.js", async (original) => {
  const real = await original<typeof import("../lib/data-plane.js")>();
  return {
    ...real,
    storeText: plane.storeText,
    deleteNamedTexts: async (actor: unknown, columns: string[], signature?: string) => void (await plane.deleteTexts(actor, columns.filter(Boolean), signature)),
  };
});

vi.mock("../repositories/index.js", () => ({
  DESIGN_SYSTEM_SOURCES: ["manual", "url", "screenshot", "repo", "file", "library"],
  chatMessageRepository: {
    forConversation: vi.fn(async (conversationId: string) =>
      state.messages.filter((m) => m.conversationId === conversationId),
    ),
  },
  designSystemRepository: {
    listByOrg: vi.fn(async (orgId: string) => state.systems.filter((s) => s["orgId"] === orgId)),
    findById: vi.fn(
      async (id: string, orgId: string) =>
        structuredClone(state.systems.find((s) => s["id"] === id && s["orgId"] === orgId) ?? null),
    ),
    create: vi.fn(async (orgId: string, createdBy: string, input: Record<string, any>) => {
      const row: Record<string, any> = {
        id: `ds-${state.systems.length + 1}`,
        orgId,
        createdBy,
        version: 1,
        source: input["source"] ?? "manual",
        designMd: input["designMd"] ?? "",
        tokensCss: input["tokensCss"] ?? "",
        ...input,
      };
      state.systems.push(row);
      return row;
    }),
    update: vi.fn(async (id: string, orgId: string, input: Record<string, any>) => {
      const row = state.systems.find((s) => s["id"] === id && s["orgId"] === orgId);
      if (!row) return null;
      for (const [key, value] of Object.entries(input)) {
        if (value !== undefined) row[key] = value;
      }
      return row;
    }),
    setTexts: vi.fn(async (id: string, texts: Record<string, string>) => Object.assign(state.systems.find((s) => s["id"] === id)!, texts)),
    remove: vi.fn(async (id: string, orgId: string) => {
      const index = state.systems.findIndex((s) => s["id"] === id && s["orgId"] === orgId);
      if (index < 0) return false;
      state.systems.splice(index, 1);
      return true;
    }),
    pinConversation: vi.fn(
      async (conversationId: string, designSystemId: string, orgId: string, setByUserId: string) => {
        const row = { conversationId, designSystemId, orgId, setByUserId };
        state.pins = state.pins.filter((p) => p["conversationId"] !== conversationId).concat(row);
        return row;
      },
    ),
    unpinConversation: vi.fn(async (conversationId: string) => {
      const before = state.pins.length;
      state.pins = state.pins.filter((p) => p["conversationId"] !== conversationId);
      return state.pins.length < before;
    }),
  },
}));

vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: (req: Request) => req.headers["x-user-id"],
  getOrgId: (req: Request) => req.headers["x-org-id"],
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.orgAdmins.has(`${userId}|${orgId}`)),
}));

vi.mock("../middleware/pin-user-id-param.js", () => ({
  getRequesterAliases: (req: Request) => [req.headers["x-user-id"]].filter(Boolean),
}));

// Conversation ownership is the conversation area's policy; here "has a turn in it".
vi.mock("../acl/policies/conversation.js", () => ({
  write: vi.fn(async (p: { ids: readonly string[] }, id: string) =>
    state.messages.some((m) => m.conversationId === id && p.ids.includes(m.userId)),
  ),
  read: vi.fn(() => true),
}));

vi.mock("../lib/audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  createTraceId: () => "trace",
}));

interface CallOptions {
  userId?: string | null;
  orgId?: string | null;
  body?: Record<string, unknown>;
}

async function requestJson(
  method: string,
  url: string,
  options: CallOptions = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const { designSystemsRouter } = await import("./design-systems.js");
  const { HttpError } = await import("../lib/http.js");
  const { runAs } = await import("../acl/principal.js");
  // The auth gate's principal: the signed-in person in their session org (none when signed out).
  const userId = options.userId === null ? null : options.userId ?? "user-a";
  const orgId = options.orgId === null ? undefined : options.orgId ?? "org-1";
  const principal = userId ? { kind: "user" as const, userId, ids: [userId], orgId } : null;

  return await new Promise((resolve, reject) => {
    let statusCode = 200;
    const headers: Record<string, string> = {};
    if (options.userId !== null) headers["x-user-id"] = options.userId ?? "user-a";
    if (options.orgId !== null) headers["x-org-id"] = options.orgId ?? "org-1";

    const req = {
      method,
      url,
      originalUrl: url,
      headers,
      body: options.body ?? {},
      query: Object.fromEntries(new URL(url, "http://test").searchParams),
    } as unknown as Request;

    const res = {
      status(code: number) { statusCode = code; return this; },
      setHeader() { return this; },
      json(payload: Record<string, any>) { resolve({ status: statusCode, body: payload }); return this; },
    } as unknown as Response;

    const handle = () => (designSystemsRouter as unknown as {
      handle: (req: Request, res: Response, next: (err?: unknown) => void) => void;
    }).handle(req, res, (err?: unknown) => {
      // The bare router has no errorMiddleware mounted; mirror what it would do.
      if (err instanceof HttpError) {
        resolve({ status: err.status, body: { success: false, error: err.message } });
        return;
      }
      if (err) reject(err);
      else resolve({ status: 404, body: {} });
    });
    if (principal) runAs(principal, handle);
    else handle();
  });
}

const ROW = `c${"0".repeat(24)}`;
const MARKER = `⟦text:t_${"a".repeat(24)}⟧`;
const SEALED = { box: { keyId: "k", epk: "e", sealed: "s" }, deviceSignature: "a.b.c" };

// The first import of the router loads the whole module graph.
beforeAll(() => import("./design-systems.js"), 60_000);

describe("design system route authorization", () => {
  beforeEach(() => {
    state.systems = [
      { id: "ds-1", orgId: "org-1", name: "Acme", designMd: "# Acme", tokensCss: "", createdBy: "user-a", version: 1, source: "manual" },
      { id: "ds-2", orgId: "org-2", name: "Rival", designMd: "# Rival", tokensCss: "", createdBy: "user-z", version: 1, source: "manual" },
    ];
    state.pins = [];
    state.messages = [
      { conversationId: "conv-1", userId: "user-a" },
      { conversationId: "conv-1", userId: "user-b" },
    ];
    state.orgAdmins = new Set();
    vi.clearAllMocks();
  });

  it("requires an authenticated user", async () => {
    expect((await requestJson("GET", "/", { userId: null })).status).toBe(403);
  });

  it("refuses a person with no org", async () => {
    expect((await requestJson("GET", "/", { orgId: null })).status).toBe(404);
  });

  it("lists only the caller's org", async () => {
    const got = await requestJson("GET", "/", { userId: "user-b" });
    expect(got.status).toBe(200);
    expect(got.body["data"].map((s: Record<string, unknown>) => s["id"])).toEqual(["ds-1"]);
  });

  it("reads another org's system as missing, not forbidden", async () => {
    expect((await requestJson("GET", "/ds-2", { userId: "user-a" })).status).toBe(404);
  });

  it("lets any org member create, recording them as creator", async () => {
    const got = await requestJson("POST", "/", { userId: "user-b", body: { name: "New system" } });
    expect(got.status).toBe(201);
    expect(got.body["data"]).toMatchObject({ createdBy: "user-b", orgId: "org-1", source: "manual" });
  });

  it("stores a new system's sealed texts under the id they were sealed to, and keeps their markers", async () => {
    plane.storeText.mockResolvedValueOnce({ marker: MARKER });
    const got = await requestJson("POST", "/", { body: { id: ROW, name: "Sealed", designMd: SEALED } });
    expect(got.status).toBe(201);
    expect(plane.storeText).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-a" }, "design-system", { orgId: "org-1", designSystemId: ROW }, { box: SEALED.box, deviceSignature: "a.b.c" }, { base: undefined });
    expect(state.systems.at(-1)).toMatchObject({ id: ROW, designMd: MARKER, tokensCss: "" });
  });

  it("takes no readable text and leaves no row behind", async () => {
    for (const body of [{ id: ROW, name: "Plain", designMd: "# Plain" }, { id: ROW, name: "Plain", tokensCss: ":root{}" }, { name: "No id", designMd: SEALED }]) {
      expect((await requestJson("POST", "/", { body })).status).toBe(400);
    }
    expect((await requestJson("PATCH", "/ds-1", { body: { designMd: "# Plain" } })).status).toBe(400);
    expect(state.systems.map((s) => s["designMd"])).toEqual(["# Acme", "# Rival"]);
  });

  it("says when a design doc is over the cap, and leaves no row behind", async () => {
    const { DataPlaneError } = await import("../lib/data-plane.js");
    plane.storeText.mockRejectedValueOnce(new DataPlaneError(413, "refused", "text-too-long"));
    const got = await requestJson("POST", "/", { body: { id: ROW, name: "Too big", designMd: SEALED } });
    expect(got).toEqual({ status: 400, body: { success: false, error: "designMd must be at most 32,000 characters" } });
    expect(state.systems).toHaveLength(2);
  });

  it("deletes a cleared text, and a deleted system's, on the editor's signature", async () => {
    state.systems[0]!["designMd"] = MARKER;
    const signed = (kind: string) => ({ texts: [{ id: MARKER.slice(6, -1), kind, slot: `design_systems/ds-1/${kind}` }], deviceSignature: "a.b.c" });
    expect((await requestJson("PATCH", "/ds-1", { body: { designMd: "", textDelete: signed("design-system") } })).status).toBe(200);
    expect(state.systems[0]!["designMd"]).toBe("");
    state.systems[0]!["tokensCss"] = MARKER;
    expect((await requestJson("DELETE", "/ds-1", { body: { textDelete: signed("design-tokens") } })).status).toBe(200);
    expect(plane.deleteTexts.mock.calls.map((c) => c.slice(1))).toEqual([[[MARKER], signed("design-system")], [[MARKER], signed("design-tokens")]]);
  });

  it("rejects an unknown source", async () => {
    const got = await requestJson("POST", "/", { body: { name: "Bad", source: "figma" } });
    expect(got.status).toBe(400);
  });

  it("lets the creator edit their own system", async () => {
    const got = await requestJson("PATCH", "/ds-1", { userId: "user-a", body: { name: "Acme v2" } });
    expect(got.status).toBe(200);
    expect(state.systems[0]?.["name"]).toBe("Acme v2");
  });

  it("refuses an edit from another member of the same org", async () => {
    const got = await requestJson("PATCH", "/ds-1", { userId: "user-b", body: { name: "hijacked" } });
    expect(got.status).toBe(404);
    expect(state.systems[0]?.["name"]).toBe("Acme");
  });

  it("lets an org admin edit someone else's system", async () => {
    state.orgAdmins.add("user-b|org-1");
    const got = await requestJson("PATCH", "/ds-1", { userId: "user-b", body: { name: "Acme v3" } });
    expect(got.status).toBe(200);
  });

  it("refuses an admin of another org editing this org's system", async () => {
    state.orgAdmins.add("user-c|org-2");
    const got = await requestJson("PATCH", "/ds-1", { userId: "user-c", orgId: "org-2", body: { name: "Acme v4" } });
    expect(got.status).toBe(404);
    expect(state.systems[0]?.["name"]).toBe("Acme");
  });

  it("does not let an org admin reach into another org", async () => {
    state.orgAdmins.add("user-a|org-1");
    const got = await requestJson("PATCH", "/ds-2", { userId: "user-a", body: { name: "cross-org" } });
    expect(got.status).toBe(404);
    expect(state.systems[1]?.["name"]).toBe("Rival");
  });

  it("refuses a delete from a non-creator and keeps the row", async () => {
    const got = await requestJson("DELETE", "/ds-1", { userId: "user-b" });
    expect(got.status).toBe(404);
    expect(state.systems).toHaveLength(2);
  });

  it("lets the creator delete", async () => {
    const got = await requestJson("DELETE", "/ds-1", { userId: "user-a" });
    expect(got.status).toBe(200);
    expect(state.systems.map((s) => s["id"])).toEqual(["ds-2"]);
  });

  it("lets a conversation participant pin a system", async () => {
    const got = await requestJson("PUT", "/conversations/conv-1", {
      userId: "user-b",
      body: { designSystemId: "ds-1" },
    });
    expect(got.status).toBe(200);
    expect(state.pins).toHaveLength(1);
  });

  it("hides the conversation from someone with no turn in it", async () => {
    const got = await requestJson("PUT", "/conversations/conv-1", {
      userId: "user-outsider",
      body: { designSystemId: "ds-1" },
    });
    expect(got.status).toBe(404);
    expect(state.pins).toHaveLength(0);
  });

  it("refuses to pin another org's system", async () => {
    const got = await requestJson("PUT", "/conversations/conv-1", {
      userId: "user-a",
      body: { designSystemId: "ds-2" },
    });
    expect(got.status).toBe(404);
    expect(state.pins).toHaveLength(0);
  });

  it("hides one org's system from a person in another org", async () => {
    for (const [method, url] of [["GET", "/ds-1"], ["PATCH", "/ds-1"], ["DELETE", "/ds-1"]] as const) {
      expect((await requestJson(method, url, { userId: "user-c", orgId: "org-2", body: { name: "x" } })).status).toBe(404);
    }
    expect(state.systems.map((s) => s["name"])).toEqual(["Acme", "Rival"]);
  });

  it("unpins only for a participant", async () => {
    state.pins = [{ conversationId: "conv-1", designSystemId: "ds-1", orgId: "org-1", setByUserId: "user-a" }];

    expect((await requestJson("DELETE", "/conversations/conv-1", { userId: "user-outsider" })).status).toBe(404);
    expect(state.pins).toHaveLength(1);

    expect((await requestJson("DELETE", "/conversations/conv-1", { userId: "user-b" })).status).toBe(200);
    expect(state.pins).toHaveLength(0);
  });
});
