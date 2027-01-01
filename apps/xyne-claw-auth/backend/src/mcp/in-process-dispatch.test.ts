/** Which org and workspace a knowledge-base call is made in. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ agent: vi.fn(), auth: vi.fn(), userToken: vi.fn(async () => "user-token") }));
vi.mock("../db.js", () => ({ prisma: { agent: { findUnique: m.agent } } }));
vi.mock("../acl/identity.js", () => ({ storedRun: async () => ({ workspaceId: "ws-row" }) }));
vi.mock("../lib/spaces-request-auth.js", () => ({ runClawUserToken: m.userToken }));
vi.mock("../lib/users-jit.js", () => ({ spacesUserIdForClawUser: async (id: string) => id }));
vi.mock("../surfaces/spaces/user-auth.js", () => ({ resolveAgentSpacesAuth: m.auth }));

const { knowledgeBaseDispatch } = await import("./in-process-dispatch.js");
const { runAs } = await import("../acl/principal.js");

beforeEach(() => {
  vi.clearAllMocks();
  m.agent.mockResolvedValue({ id: "ag-1", kbScope: "USER", collections: [] });
  m.auth.mockImplementation(async ({ workspaceId }: { workspaceId?: string }) => ({ workspaceId: workspaceId ?? "ws-person", agentToken: "t" }));
});
const search = (userId: string, workspaceId: string | undefined = "ws-run") =>
  runAs({ kind: "run", userId, ids: [userId], orgId: "org-1", sessionId: "s1", agentSlug: "helper", ...(workspaceId ? { workspaceId } : {}) }, () =>
    knowledgeBaseDispatch(userId, "helper", "kb-search", "s1", undefined, "org-1"));

describe("knowledgeBaseDispatch", () => {
  it("serves an agent's own run as its bot, in the workspace the run was started in", async () => {
    expect(await search("agent")).toMatchObject({ tool: "kb-search", connector: { credentials: { inline: { workspaceId: "ws-run", agentToken: "t" } } } });
    expect(m.agent.mock.calls[0]![0].where).toEqual({ orgId_slug: { orgId: "org-1", slug: "helper" } });
    expect(m.userToken).not.toHaveBeenCalled();
  });

  it("finds a called agent's workspace by the run's row", async () => {
    expect(await search("agent", "")).toMatchObject({ connector: { credentials: { inline: { workspaceId: "ws-row" } } } });
  });

  it("serves a person's run as before: their workspace, and their own reads", async () => {
    expect(await search("user-1")).toMatchObject({ connector: { credentials: { inline: { workspaceId: "ws-person", clawUserToken: "user-token" } } } });
  });
});
