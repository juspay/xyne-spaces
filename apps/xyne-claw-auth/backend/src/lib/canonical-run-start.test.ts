import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The canonical run-start path's authorization, and the source hook that makes a
 * non-chat source's own rules non-optional.
 *
 * The property under test is the one that matters for artifact-app runs: a
 * source whose rules REFUSE must not reach the run layer and must not leave a
 * run row behind. Nothing here stubs the authorization — `prepareCanonicalRun`
 * runs for real; only the repositories and the run record are at the edges.
 */

const state = vi.hoisted(() => ({
  agentVisible: true,
  invocable: true,
  attachmentsOwned: true,
  linkFails: false,
}));

const probes = vi.hoisted(() => ({
  runRows: [] as Array<Record<string, unknown>>,
  authorizeCalls: 0,
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("xyne-claw-shared", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  isAgentInvocableBy: vi.fn(() => state.invocable),
}));
vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    findBySlugVisibleTo: vi.fn(async (slug: string) =>
      state.agentVisible ? { id: "agent-1", slug, orgId: "org-1", config: null } : null,
    ),
  },
  chatAttachmentRepository: {
    findManyByIdsForUser: vi.fn(async (ids: string[]) => (state.attachmentsOwned ? ids.map((id) => ({ id })) : [])),
    linkToMessage: vi.fn(async () => {
      if (state.linkFails) throw new Error("link write lost");
      return {};
    }),
  },
}));
vi.mock("./fast-mode.js", () => ({
  resolveFastMode: vi.fn(async () => false),
}));
vi.mock("./chat-run-record.js", () => ({
  mintChatSessionId: vi.fn(() => "run-1"),
  beginChatRun: vi.fn(async (input: Record<string, unknown>) => {
    probes.runRows.push(input);
  }),
  persistChatTurn: vi.fn(async () => ({
    ok: true,
    userMessageId: "umsg-1",
    assistantMessageId: "amsg-1",
    piSessionConversationId: undefined,
    isRegenerate: false,
    followUpConversationHistory: [],
  })),
  failChatRun: vi.fn(async () => undefined),
}));

const { prepareCanonicalRun } = await import("./canonical-run-start.js");
const { actorForArtifactApp } = await import("./run-actor.js");

const IDENTITY = { userId: "u-1", orgId: "org-1" };
const APP_BODY = {
  agent: "helper",
  input: { text: "do the thing" },
  conversation: { id: "app_conv-1" },
  source: { type: "app" },
};

function appActor() {
  const r = actorForArtifactApp({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
  if (!r.ok) throw new Error(r.error);
  return r.actor;
}

/** An artifact-app source whose rules answer `refusal`, or pass when undefined. */
function appSource(refusal?: { status: number; error: string }) {
  return {
    authorize: async () => {
      probes.authorizeCalls += 1;
      return refusal;
    },
    actor: appActor(),
    triggerSource: "app" as const,
    conversationId: "app_conv-1",
    extraDispatch: { eventType: "artifact_app", detached: true },
    metadata: { appRunId: "app-row-1" },
  };
}

beforeEach(() => {
  probes.runRows.length = 0;
  probes.authorizeCalls = 0;
  state.agentVisible = true;
  state.invocable = true;
  state.attachmentsOwned = true;
  state.linkFails = false;
});

describe("a source's own rules are not optional", () => {
  it("refuses an artifact-app run with NO source authorizer", async () => {
    // Fail closed: reaching the run layer without the app's rules having run
    // would skip declared-agent, one-in-flight and quota entirely.
    const r = await prepareCanonicalRun({ body: { ...APP_BODY }, identity: IDENTITY });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("artifact-app");
    expect(probes.runRows).toHaveLength(0);
  });

  it("runs the source's rules on the way through", async () => {
    const r = await prepareCanonicalRun({ body: { ...APP_BODY }, identity: IDENTITY, source: appSource() });
    expect(r.ok).toBe(true);
    expect(probes.authorizeCalls).toBe(1);
  });

  it("creates NO run row when the source's rules refuse", async () => {
    // The ordering is the point: authorize comes before the row is written, so a
    // refused app run leaves nothing behind to finalize or reap.
    const r = await prepareCanonicalRun({
      body: { ...APP_BODY },
      identity: IDENTITY,
      source: appSource({ status: 403, error: 'You do not have access to the agent "helper".' }),
    });
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(probes.runRows).toHaveLength(0);
  });

  it("passes the source's refusal status through unchanged", async () => {
    // 409 for one-in-flight and 429 for quota are meaningful to the caller; the
    // canonical path must not flatten them into a generic 400.
    for (const [status, error] of [
      [409, "This app is already running an agent."],
      [429, "You have started too many agent runs recently."],
    ] as const) {
      probes.runRows.length = 0;
      const r = await prepareCanonicalRun({
        body: { ...APP_BODY },
        identity: IDENTITY,
        source: appSource({ status, error }),
      });
      expect(r).toMatchObject({ ok: false, status });
      expect(probes.runRows).toHaveLength(0);
    }
  });

  it("uses the source's own actor and trigger source, not a chat turn's", async () => {
    const r = await prepareCanonicalRun({ body: { ...APP_BODY }, identity: IDENTITY, source: appSource() });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.start.actor).toMatchObject({ kind: "artifactApp" });
    expect(probes.runRows[0]!["triggerSource"]).toBe("app");
    // and the server-built fields the app's grant permits ride along
    expect(r.start.dispatch["eventType"]).toBe("artifact_app");
    expect(r.start.dispatch["detached"]).toBe(true);
  });

  it("still applies the shared checks to a source run", async () => {
    // A source authorizer ADDS rules; it does not replace agent visibility or
    // the invocation whitelist.
    state.agentVisible = false;
    const notVisible = await prepareCanonicalRun({ body: { ...APP_BODY }, identity: IDENTITY, source: appSource() });
    expect(notVisible).toMatchObject({ ok: false, status: 404 });
    // the source's own rules are never even reached
    expect(probes.authorizeCalls).toBe(0);

    state.agentVisible = true;
    state.invocable = false;
    const notInvocable = await prepareCanonicalRun({ body: { ...APP_BODY }, identity: IDENTITY, source: appSource() });
    expect(notInvocable).toMatchObject({ ok: false, status: 403 });
    expect(probes.runRows).toHaveLength(0);
  });
});

describe("attachment linking is best-effort", () => {
  it("a failed linkToMessage loses chips, never the turn", async () => {
    // Hydration already put the CONTENT in the dispatch; the link only powers
    // the chips. Legacy warned-and-continued here too (run-stream.ts:1127).
    state.linkFails = true;
    const r = await prepareCanonicalRun({
      body: { agent: "helper", input: { text: "hi", attachmentIds: ["att-1"] }, conversation: { id: "conv-1" } },
      identity: IDENTITY,
      persistMessages: true,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.start.userMessageId).toBe("umsg-1");
      expect(r.start.assistantMessageId).toBe("amsg-1");
    }
  });
});

describe("a plain chat turn needs no source", () => {
  it("authorizes without one", async () => {
    const r = await prepareCanonicalRun({
      body: { agent: "helper", input: { text: "hi" }, conversation: { id: "conv-1" } },
      identity: IDENTITY,
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.start.actor).toMatchObject({ kind: "spacesChat" });
    expect(probes.runRows[0]!["triggerSource"]).toBeUndefined();
  });
});
