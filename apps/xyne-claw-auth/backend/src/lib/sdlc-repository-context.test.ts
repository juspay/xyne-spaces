import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * resolveSdlcHubContextForUser — the server-side derivation a run depends on
 * instead of carrying an SDLC context in its body.
 *
 * It matters for the goal refire (XYNE-67486): the replay allowlist drops
 * `agentConfig`, which is only safe because prepareRun discards the stored
 * sdlcContext anyway and calls this with (userId, channelId, conversationId,
 * workspaceId). That made this the last untested assumption behind the
 * migration, and it had no test of its own.
 *
 * Only the two edges are stubbed — the Spaces access resolver and the Spaces
 * fetch. The argument handling, the early return, the URL it builds and its
 * failure behaviour all execute.
 */

const state = vi.hoisted(() => ({
  /** What resolveSpacesAccess answers. null ⇒ no usable access. */
  auth: { cookie: "c" } as unknown,
  /** What spacesFetch returns, or an Error it should throw. */
  response: { context: { repository: "owner/repo" } } as unknown,
}));

const probes = vi.hoisted(() => ({
  accessCalls: [] as Array<{ userId: string; workspaceId: unknown; caller: unknown }>,
  fetchCalls: [] as Array<{ path: string; auth: unknown }>,
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

vi.mock("../config.js", () => ({ CONFIG: { spacesApiUrl: "https://spaces.invalid", internalUrl: "http://claw.invalid" } }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull") }, PrismaClient: class {} }));
vi.mock("../repositories/index.js", () => ({
  agentRequestRepository: new Proxy({}, { get: () => vi.fn(async () => null) }),
}));
vi.mock("./audit.js", () => ({ writeAuditLog: vi.fn(async () => undefined) }));
vi.mock("./users-jit.js", () => ({ spacesUserIdForClawUser: vi.fn(async () => "spaces-u1") }));
vi.mock("./service-assertion.js", () => ({
  serviceAuthHeaders: vi.fn(() => ({})),
  serviceSigningConfigured: vi.fn(() => true),
}));

vi.mock("../surfaces/spaces/user-auth.js", () => ({
  resolveSpacesAccess: vi.fn(async (userId: string, workspaceId: unknown, _access: unknown, caller: unknown) => {
    probes.accessCalls.push({ userId, workspaceId, caller });
    return state.auth;
  }),
}));

vi.mock("xyne-claw-shared/mcp/xyne-spaces-client", () => ({
  spacesFetch: vi.fn(async (path: string, _opts: unknown, auth: unknown) => {
    probes.fetchCalls.push({ path, auth });
    if (state.response instanceof Error) throw state.response;
    return state.response;
  }),
  SpacesApiError: class SpacesApiError extends Error {},
}));

const { resolveSdlcHubContextForUser } = await import("./sdlc-repository-context.js");

beforeEach(() => {
  probes.accessCalls.length = 0;
  probes.fetchCalls.length = 0;
  state.auth = { cookie: "c" };
  state.response = { context: { repository: "owner/repo" } };
});

describe("it refuses to ask without the two ids that identify a hub thread", () => {
  it.each([
    ["no channelId", undefined, "conv-1"],
    ["empty channelId", "", "conv-1"],
    ["no conversationId", "c-1", undefined],
    ["empty conversationId", "c-1", ""],
  ])("returns undefined with %s", async (_label, channelId, conversationId) => {
    const ctx = await resolveSdlcHubContextForUser("u-1", channelId, conversationId, "ws-1");
    expect(ctx).toBeUndefined();
  });

  it("does not even resolve access when an id is missing", async () => {
    // The early return is what keeps a non-hub run from paying for a Spaces
    // round trip on every dispatch.
    await resolveSdlcHubContextForUser("u-1", undefined, "conv-1", "ws-1");
    expect(probes.accessCalls).toHaveLength(0);
    expect(probes.fetchCalls).toHaveLength(0);
  });
});

describe("it asks Spaces for the context as the right user, in the right workspace", () => {
  it("resolves the context when Spaces returns one", async () => {
    const ctx = await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1");
    expect(ctx).toEqual({ repository: "owner/repo" });
  });

  it("resolves access for the given user and workspace", async () => {
    // These are the two the goal refire supplies from the ActiveGoal row.
    await resolveSdlcHubContextForUser("u-goal-owner", "c-1", "conv-1", "ws-7");
    expect(probes.accessCalls).toHaveLength(1);
    expect(probes.accessCalls[0]).toMatchObject({ userId: "u-goal-owner", workspaceId: "ws-7" });
  });

  it("works without a workspace, which a goal row may not have", async () => {
    const ctx = await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", undefined);
    expect(ctx).toEqual({ repository: "owner/repo" });
    expect(probes.accessCalls[0]?.workspaceId).toBeUndefined();
  });

  it("asks for the channel and conversation it was given", async () => {
    await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1");
    const path = probes.fetchCalls[0]!.path;
    expect(path).toContain("/channels/c-1/");
    expect(path).toContain("conversationId=conv-1");
  });

  it("escapes ids rather than pasting them into the path", async () => {
    await resolveSdlcHubContextForUser("u-1", "c/1?x", "conv 1&y", "ws-1");
    const path = probes.fetchCalls[0]!.path;
    expect(path).toContain(encodeURIComponent("c/1?x"));
    expect(path).toContain(encodeURIComponent("conv 1&y"));
    // The raw forms must not survive, or they would change the request's shape.
    expect(path).not.toContain("c/1?x");
    expect(path).not.toContain("conv 1&y");
  });

  it("carries a thread conversation only when it has one", async () => {
    await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1", "thread-9");
    expect(probes.fetchCalls[0]!.path).toContain("threadConversationId=thread-9");

    probes.fetchCalls.length = 0;
    await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1");
    expect(probes.fetchCalls[0]!.path).not.toContain("threadConversationId");
  });

  it("passes the resolved access through to the fetch", async () => {
    state.auth = { cookie: "session=abc" };
    await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1");
    expect(probes.fetchCalls[0]!.auth).toEqual({ cookie: "session=abc" });
  });
});

describe("it answers undefined rather than guessing", () => {
  it("returns undefined when the user has no usable Spaces access", async () => {
    state.auth = null;
    const ctx = await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1");
    expect(ctx).toBeUndefined();
    // And it does not ask Spaces without access.
    expect(probes.fetchCalls).toHaveLength(0);
  });

  it.each([
    ["an explicit null context", { context: null }],
    ["no context field", {}],
  ])("returns undefined for %s", async (_label, response) => {
    state.response = response;
    expect(await resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1")).toBeUndefined();
  });

  it("swallows a Spaces failure and reports it to the caller", async () => {
    // A hub lookup that fails must not fail the run — prepareRun surfaces the
    // reason as sdlcContextError instead.
    state.response = new Error("Spaces API 503");
    const reasons: string[] = [];
    const ctx = await resolveSdlcHubContextForUser(
      "u-1", "c-1", "conv-1", "ws-1", undefined, (reason) => reasons.push(reason),
    );
    expect(ctx).toBeUndefined();
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("503");
  });

  it("survives a failure with no onFailure callback", async () => {
    state.response = new Error("boom");
    await expect(
      resolveSdlcHubContextForUser("u-1", "c-1", "conv-1", "ws-1"),
    ).resolves.toBeUndefined();
  });
});
