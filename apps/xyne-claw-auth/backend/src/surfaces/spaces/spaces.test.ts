/**
 * The Spaces surface: its body schema, its request helpers, and the one door a
 * run goes through.
 *
 * Every actor used below is REAL — sealed by lib/run-actor.ts's own resolvers,
 * with only the outside world they consult mocked. No test reaches past the
 * security gate to make itself pass, which is why the three kinds exercised
 * here are the three that have resolvers today.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

const verifyEvent = vi.fn();
const findRun = vi.fn();
const startRunMock = vi.fn();
const prepareRunMock = vi.fn();

vi.mock("../../lib/spaces-delegation.js", () => ({
  FLOW_ACTION_PURPOSE: "event:flow_action",
  verifySpacesEvent: (...a: unknown[]) => verifyEvent(...a),
}));
vi.mock("../../lib/spaces-event-replay.js", () => ({ claimEventJti: async () => true }));
vi.mock("../../lib/spaces-agent-client.js", () => ({
  findPrincipalById: async () => ({
    id: "p-1", workspaceId: "ws-1", orgId: "org-1", clawAgentId: "agent-1",
    name: "Agent", botUserId: "bot-1", status: "ACTIVE",
  }),
}));
vi.mock("../../db.js", () => ({
  prisma: { agent: { findUnique: async () => ({ slug: "helper", orgId: "org-1" }) } },
}));
vi.mock("../../repositories/agentRunRepository.js", () => ({
  agentRunRepository: { findBySessionId: (...a: unknown[]) => findRun(...a) },
}));
vi.mock("../../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: async () => "u-1",
  spacesUserIdForClawUser: async () => "spaces-u1",
}));
vi.mock("../messaging/plugin.js", () => ({ MESSAGING_CHANNEL_KEYS: ["whatsapp", "whatsapp-cloud"] }));
vi.mock("../../lib/start-run.js", () => ({
  startRun: (...a: unknown[]) => startRunMock(...a),
  prepareRun: (...a: unknown[]) => prepareRunMock(...a),
}));
vi.mock("../../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: async () => "ws-from-row" }));
vi.mock("../../config.js", () => ({ CONFIG: { spacesInternalUrl: "http://spaces" } }));

const { actorFromFlowClick, actorFromResultCallback, actorForSpacesChat, capabilitiesForKind } = await import("../../lib/run-actor.js");
const { dispatchSpacesRun, prepareSpacesRun, GATED_BODY_FIELDS, authorizeSpacesRun } = await import("./dispatch.js");
const { rejectIdentityFields, stripIdentityFields, IDENTITY_FIELDS, TRUST_BEARING_FIELDS } = await import("./schema.js");
const identity = await import("./identity.js");
const delivery = await import("./delivery.js");

const goodEvent = {
  spacesUserId: "spaces-u1", workspaceId: "ws-1", principalId: "p-1",
  jti: "jti-1", token: "tok", purpose: "event:flow_action",
};

/** Sealed actors, obtained the only way they can be. */
async function flowCardActor() {
  verifyEvent.mockResolvedValue(goodEvent);
  const r = await actorFromFlowClick({ eventHeader: "tok", principalId: "p-1", rawBody: Buffer.alloc(0) });
  if (!r.ok) throw new Error(r.error);
  return r.actor;
}
async function callbackActor(kind: "continuation" | "agentTrigger") {
  findRun.mockResolvedValue({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
  const r = await actorFromResultCallback("s-1", kind);
  if (!r.ok) throw new Error(r.error);
  return r.actor;
}

/**
 * The subject a self-acting caller passes: the actor's own identity, which is
 * the only shape S1 authorizes. Written out rather than derived inside the
 * boundary, because the whole point is that the caller states who the run is
 * for and the boundary checks it.
 */
const selfOf = (actor: { userId: string; orgId?: string | undefined }) => ({
  userId: actor.userId,
  orgId: actor.orgId ?? "org-1",
});

beforeEach(() => {
  verifyEvent.mockReset();
  findRun.mockReset();
  startRunMock.mockReset();
  startRunMock.mockResolvedValue({ ok: true, sessionId: "s-new" });
  prepareRunMock.mockReset();
  prepareRunMock.mockResolvedValue({ ok: true, prepared: { sessionId: "s-new" } });
});

// ── schema ────────────────────────────────────────────────────────────────────

describe("schema: identity travels as an argument, never as a field", () => {
  it.each(IDENTITY_FIELDS)("rejects a body carrying %s", (field) => {
    const r = rejectIdentityFields({ task: "hi", [field]: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(400);
      expect(r.offending).toContain(field);
    }
  });

  it("accepts a body with no identity", () => {
    expect(rejectIdentityFields({ task: "hi", agentSlug: "a" }).ok).toBe(true);
  });

  it("names every offending field at once, not just the first", () => {
    const r = rejectIdentityFields({ userId: "u", orgId: "o", workspaceId: "w" });
    if (r.ok) throw new Error("expected refusal");
    expect(r.offending.sort()).toEqual(["orgId", "userId", "workspaceId"]);
  });

  it("strips identity and keeps everything else", () => {
    const out = stripIdentityFields({ task: "hi", userId: "u", orgId: "o", agentSlug: "a", nested: { userId: "keep" } });
    expect(out).toEqual({ task: "hi", agentSlug: "a", nested: { userId: "keep" } });
  });

  it("gates every trust-bearing field by name", () => {
    for (const f of TRUST_BEARING_FIELDS) expect(GATED_BODY_FIELDS).toContain(f);
  });

  it("gates sessionToken, which no actor is granted", () => {
    expect(GATED_BODY_FIELDS).toContain("sessionToken");
  });
});

// ── the dispatch boundary ─────────────────────────────────────────────────────

describe("principal and subject are separate, and S1 is the only authorization", () => {
  it("accepts a caller acting as itself", async () => {
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({ actor, subject: { userId: "u-1", orgId: "org-1" }, body: { task: "hi" } });
    expect(r).toMatchObject({ ok: true });
  });

  it("refuses a caller acting for a DIFFERENT user", async () => {
    // The card paths read their subject from a stored record, so this is the
    // shape that would otherwise have made the run act as the clicker.
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({ actor, subject: { userId: "u-SOMEONE-ELSE", orgId: "org-1" }, body: { task: "hi" } });
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("refuses a caller acting in a DIFFERENT org", async () => {
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({ actor, subject: { userId: "u-1", orgId: "org-OTHER" }, body: { task: "hi" } });
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it.each([
    ["no user", { userId: "", orgId: "org-1" }],
    ["no org", { userId: "u-1", orgId: "" }],
  ])("refuses a subject with %s", async (_label, subject) => {
    const actor = await flowCardActor();
    expect(await dispatchSpacesRun({ actor, subject, body: { task: "hi" } })).toMatchObject({ ok: false, status: 403 });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("authorizes before it looks at the body", async () => {
    // A body that would ALSO fail refuseBody must still report the 403, so a
    // caller cannot learn about body policy it was never authorized to reach.
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({
      actor,
      subject: { userId: "u-OTHER", orgId: "org-1" },
      body: { task: "hi", eventType: "automation", awakening: {} },
    });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("the run acts as the SUBJECT, not the actor", async () => {
    const actor = await flowCardActor();
    await dispatchSpacesRun({ actor, subject: { userId: "u-1", orgId: "org-1" }, body: { task: "hi" } });
    const input = startRunMock.mock.calls[0]?.[0] as { authenticatedUserId?: string; headerOrgId?: string };
    expect(input.authenticatedUserId).toBe("u-1");
    expect(input.headerOrgId).toBe("org-1");
  });

  it("both entry points gate identically", async () => {
    const actor = await flowCardActor();
    const bad = { actor, subject: { userId: "u-OTHER", orgId: "org-1" }, body: { task: "hi" } };
    expect(await dispatchSpacesRun(bad)).toMatchObject({ ok: false, status: 403 });
    expect(await prepareSpacesRun(bad)).toMatchObject({ ok: false, status: 403 });
  });
});

describe("the subject's own approval is forwarded, not interpreted", () => {
  it("passes browser through to the run layer unchanged", async () => {
    const actor = await flowCardActor();
    const browser = { deviceSignature: "sig-abc" };
    await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi" }, browser });
    const input = startRunMock.mock.calls[0]?.[0] as { browser?: unknown };
    // Same object, not a copy or a reshaped one: the run layer verifies the
    // signature itself and the boundary has no business touching it.
    expect(input.browser).toBe(browser);
  });

  it("omits browser entirely when the caller has no approval", async () => {
    const actor = await flowCardActor();
    await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi" } });
    expect(startRunMock.mock.calls[0]?.[0]).not.toHaveProperty("browser");
  });

  it("does not let an approval buy past the subject check", async () => {
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({
      actor,
      subject: { userId: "u-OTHER", orgId: "org-1" },
      body: { task: "hi" },
      browser: { deviceSignature: "sig-abc" },
    });
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(startRunMock).not.toHaveBeenCalled();
  });
});

describe("provider re-resolution is opt-in, never on by default", () => {
  it("does NOT ask the run layer to re-resolve for an ordinary caller", async () => {
    // The boundary is shared. A caller that did not opt in must keep the run
    // layer's agent-only fallback, untouched.
    const actor = await flowCardActor();
    await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi" } });
    expect(startRunMock.mock.calls[0]?.[0]).not.toHaveProperty("resolveProvidersForUserId");
  });

  it("asks only when the caller opts in, and only for the proven subject", async () => {
    const actor = await flowCardActor();
    await dispatchSpacesRun({
      actor,
      subject: selfOf(actor),
      body: { task: "hi" },
      resolveProvidersForSubject: true,
    });
    const input = startRunMock.mock.calls[0]?.[0] as { resolveProvidersForUserId?: unknown };
    expect(input.resolveProvidersForUserId).toBe("u-1");
  });

  it("cannot be pointed at anyone but the subject", async () => {
    // There is no caller-supplied user id to point it at: the field is derived
    // from subject.userId, which refuseSubject already proved is the actor's.
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({
      actor,
      subject: { userId: "u-SOMEONE-ELSE", orgId: "org-1" },
      body: { task: "hi" },
      resolveProvidersForSubject: true,
    });
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(startRunMock).not.toHaveBeenCalled();
  });
});

describe("trusted workspace reaches the run without entering the body", () => {
  it("passes subject.workspaceId as headerWorkspaceId", async () => {
    const actor = await flowCardActor();
    await dispatchSpacesRun({
      actor,
      subject: { userId: "u-1", orgId: "org-1", workspaceId: "ws-trusted" },
      body: { task: "hi" },
    });
    const input = startRunMock.mock.calls[0]?.[0] as { headerWorkspaceId?: string; body: Record<string, unknown> };
    expect(input.headerWorkspaceId).toBe("ws-trusted");
    // And it is NOT smuggled into the body, which still carries no identity.
    expect(input.body).not.toHaveProperty("workspaceId");
  });

  it("omits headerWorkspaceId entirely when the caller has none to prove", async () => {
    const actor = await flowCardActor();
    await dispatchSpacesRun({ actor, subject: { userId: "u-1", orgId: "org-1" }, body: { task: "hi" } });
    expect(startRunMock.mock.calls[0]?.[0]).not.toHaveProperty("headerWorkspaceId");
  });

  it("still refuses a body that carries workspaceId, subject or not", async () => {
    // The trusted channel does not create a body exemption.
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({
      actor,
      subject: { userId: "u-1", orgId: "org-1", workspaceId: "ws-trusted" },
      body: { task: "hi", workspaceId: "ws-trusted" },
    });
    expect(r).toMatchObject({ ok: false, status: 400 });
  });
});

describe("the boundary refuses body-supplied identity", () => {
  it.each(IDENTITY_FIELDS)("refuses %s on dispatch", async (field) => {
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", [field]: "x" } });
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("refuses it on the streaming path too", async () => {
    const actor = await flowCardActor();
    const r = await prepareSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", userId: "u" } });
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(prepareRunMock).not.toHaveBeenCalled();
  });
});

describe("privileged fields are refused unless the actor was granted them", () => {
  it("a flow card may send callbackUrl and progressUrl", async () => {
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", callbackUrl: "u", progressUrl: "p" } });
    expect(r.ok).toBe(true);
  });

  it("an agent trigger may send callbackUrl and progressUrl, but NOT eventType", async () => {
    // progressUrl was added when the failure chain migrated (XYNE-67486 site 5):
    // it is that dispatch's only extra field, and agentTrigger is its one holder.
    // eventType stays refused — the failure chain sends none.
    const actor = await callbackActor("agentTrigger");
    expect((await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", callbackUrl: "u" } })).ok).toBe(true);
    expect((await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", progressUrl: "p" } })).ok).toBe(true);
    const r = await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", eventType: "APP_MENTIONED" } });
    expect(r).toMatchObject({ ok: false, status: 400 });
    if (!r.ok) expect(r.error).toContain("eventType");
  });

  it("no actor here may send agentConfig, providerConfigs or sessionToken", async () => {
    for (const actor of [await flowCardActor(), await callbackActor("continuation"), await callbackActor("agentTrigger")]) {
      for (const field of ["agentConfig", "providerConfigs", "sessionToken"]) {
        const r = await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", [field]: {} } });
        expect(r).toMatchObject({ ok: false, status: 400 });
      }
    }
  });
});

describe("eventType and triggerSource are checked by VALUE, not just by name", () => {
  it("a continuation may send APP_MENTIONED", async () => {
    const actor = await callbackActor("continuation");
    expect((await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", eventType: "APP_MENTIONED" } })).ok).toBe(true);
  });

  it("a continuation may NOT send automation, the value that skips the ownership check", async () => {
    const actor = await callbackActor("continuation");
    const r = await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", eventType: "automation" } });
    expect(r).toMatchObject({ ok: false, status: 400 });
    if (!r.ok) expect(r.error).toContain("automation");
  });

  it("a flow card may not send eventType at all — it was never granted the field", async () => {
    const actor = await flowCardActor();
    const r = await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", eventType: "APP_MENTIONED" } });
    expect(r).toMatchObject({ ok: false, status: 400 });
  });

  it("a non-string eventType is refused, never coerced", async () => {
    const actor = await callbackActor("continuation");
    for (const value of [["APP_MENTIONED"], { toString: () => "APP_MENTIONED" }, 1]) {
      expect(await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", eventType: value } })).toMatchObject({ ok: false });
    }
  });

  it("none of these actors may name a triggerSource", async () => {
    for (const actor of [await flowCardActor(), await callbackActor("continuation")]) {
      expect(await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi", triggerSource: "slack" } })).toMatchObject({ ok: false });
    }
  });
});

describe("what reaches the run layer", () => {
  it("passes the sealed ACTOR, not capability booleans", async () => {
    const actor = await flowCardActor();
    await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi" } });
    const input = startRunMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input["actor"]).toBe(actor);
    expect(input).not.toHaveProperty("skipOwnershipBackstop");
    expect(input).not.toHaveProperty("isInternalS2SCaller");
  });

  it("identity goes as an argument and never in the body", async () => {
    const actor = await flowCardActor();
    await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi" } });
    const input = startRunMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input["authenticatedUserId"]).toBe("u-1");
    expect(input["headerOrgId"]).toBe("org-1");
    expect(input["body"]).toEqual({ task: "hi" });
  });

  it("both entry points run the SAME checks, so they cannot drift", async () => {
    const actor = await callbackActor("continuation");
    const bad = { task: "hi", eventType: "automation" };
    expect(await dispatchSpacesRun({ actor, subject: selfOf(actor), body: bad })).toMatchObject({ ok: false, status: 400 });
    expect(await prepareSpacesRun({ actor, subject: selfOf(actor), body: bad })).toMatchObject({ ok: false, status: 400 });
    expect(startRunMock).not.toHaveBeenCalled();
    expect(prepareRunMock).not.toHaveBeenCalled();
  });

  it("forwards queued and queuePosition rather than swallowing them", async () => {
    startRunMock.mockResolvedValue({ ok: true, sessionId: "s", queued: true, queuePosition: 3 });
    const actor = await flowCardActor();
    expect(await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi" } })).toEqual({
      ok: true, sessionId: "s", queued: true, queuePosition: 3,
    });
  });

  it("passes a run-layer refusal straight back", async () => {
    startRunMock.mockResolvedValue({ ok: false, status: 403, error: "nope" });
    const actor = await flowCardActor();
    expect(await dispatchSpacesRun({ actor, subject: selfOf(actor), body: { task: "hi" } })).toEqual({ ok: false, status: 403, error: "nope" });
  });
});

// ── request helpers ───────────────────────────────────────────────────────────

const req = (over: Partial<Request> = {}) =>
  ({ headers: {}, body: {}, ...over } as unknown as Request);

describe("identity helpers: the verified source wins", () => {
  it("prefers the verified workspace header over the client one and the cookie", () => {
    expect(identity.extractSpacesWorkspaceId(req({
      headers: { "x-spaces-workspace-id": "verified", "x-workspace-id": "client", cookie: "xyne_last_workspace=cookie" },
    } as Partial<Request>))).toBe("verified");
  });

  it("falls back to the client header, then the cookie", () => {
    expect(identity.extractSpacesWorkspaceId(req({ headers: { "x-workspace-id": "client", cookie: "xyne_last_workspace=cookie" } } as Partial<Request>))).toBe("client");
    expect(identity.extractSpacesWorkspaceId(req({ headers: { cookie: "xyne_last_workspace=cookie" } } as Partial<Request>))).toBe("cookie");
    expect(identity.extractSpacesWorkspaceId(req())).toBeUndefined();
  });

  it("finds the user token in the body, then the bearer header, then the cookie", () => {
    expect(identity.extractSpacesUserToken(req({ body: { userToken: "from-body" } } as Partial<Request>))).toBe("from-body");
    expect(identity.extractSpacesUserToken(req({ headers: { authorization: "Bearer from-header" } } as Partial<Request>))).toBe("from-header");
    expect(identity.extractSpacesUserToken(req({ headers: { cookie: "xyne_last_workspace=w1; xyne_ws_w1_token=from-cookie" } } as Partial<Request>))).toBe("from-cookie");
    expect(identity.extractSpacesUserToken(req())).toBeUndefined();
  });

  it("reads the session id from the header, then the cookie", () => {
    expect(identity.extractSpacesSessionId(req({ headers: { "x-session-id": "hdr" } } as Partial<Request>))).toBe("hdr");
    expect(identity.extractSpacesSessionId(req({ headers: { cookie: "xyne_session=cke" } } as Partial<Request>))).toBe("cke");
  });

  it("builds Spaces auth from a cookie when there is one", async () => {
    const auth = await identity.resolveSpacesAuth(req({ headers: { cookie: "a=b", "x-spaces-workspace-id": "ws-9" } } as Partial<Request>), "u-1");
    expect(auth).toMatchObject({ cookie: "a=b", workspaceId: "ws-9" });
  });

  it("falls back to the token, and to the user's workspace row when the request names none", async () => {
    const auth = await identity.resolveSpacesAuth(req({ headers: { authorization: "Bearer t" } } as Partial<Request>), "u-1");
    expect(auth).toMatchObject({ token: "t", workspaceId: "ws-from-row" });
  });

  it("returns nothing when there is neither cookie nor token", async () => {
    expect(await identity.resolveSpacesAuth(req(), "u-1")).toBeUndefined();
  });
});

describe("delivery is one import point for everything sent back to Spaces", () => {
  it.each(["postAgentMessage", "emitAgentProgressWorking", "emitAgentProgressDone", "spacesAppFetch"])(
    "re-exports %s",
    (name) => {
      expect(delivery).toHaveProperty(name);
    },
  );
});

/**
 * The chat surfaces' contract with the door.
 *
 * Both server-built chat bodies are transcribed from the real construction
 * sites — agent-chat.ts:1987 and run-stream.ts:1584 — so a writer that starts
 * sending a new gated field fails HERE rather than in production. The routes
 * own their SSE transport and so call authorizeSpacesRun directly; what is
 * pinned is that the same checks, in the same order, still apply to them.
 */
describe("a chat turn is authorized by the same door, without dispatching", () => {
  /** agent-chat.ts:1987 — the gated and identity fields it really sends. */
  const AGENT_CHAT_BODY = {
    sessionId: "sess-pre-minted",
    userId: "u-1",
    userName: "A Person",
    userEmail: "a@example.invalid",
    task: "do the thing",
    conversationId: "conv-1",
    orgId: "org-1",
    agentSlug: "helper",
    __persistedByCaller: true,
    provider: "claude",
    providerOrder: ["claude"],
    providerConfigs: { claude: { apiKey: "sk-RESOLVED" } },
    callbackUrl: "http://claw.invalid/cb",
    progressUrl: "http://claw.invalid/pg",
    context: "ctx",
    contextFiles: [],
    attachedContext: [],
    attachments: [],
    additionalInstructions: "be brief",
    agentConfig: { a: 1 },
    fastMode: false,
  };

  /** run-stream.ts:1584 — same gated set, a few extra ungated fields. */
  const RUN_STREAM_BODY = {
    ...AGENT_CHAT_BODY,
    channelId: "c-1",
    canvasIds: [],
    ticketIds: [],
    callIds: [],
    subagentProviders: {},
    researchContext: null,
    webSearchEnabled: false,
    deepResearchEnabled: false,
    generateFollowUpSuggestions: true,
  };

  const actor = () => {
    const r = actorForSpacesChat({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
    if (!r.ok) throw new Error(r.error);
    return r.actor;
  };

  it.each([
    ["agent-chat", AGENT_CHAT_BODY],
    ["run-stream", RUN_STREAM_BODY],
  ])("authorizes the real %s body", (_name, body) => {
    const res = authorizeSpacesRun({
      actor: actor(),
      subject: { userId: "u-1", orgId: "org-1" },
      body: stripIdentityFields({ ...body }),
    });
    expect(res.ok).toBe(true);
  });

  it.each([
    ["agent-chat", AGENT_CHAT_BODY],
    ["run-stream", RUN_STREAM_BODY],
  ])("hands back the %s body with identity stripped", (_name, body) => {
    const res = authorizeSpacesRun({
      actor: actor(),
      subject: { userId: "u-1", orgId: "org-1" },
      body: stripIdentityFields({ ...body }),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const f of ["userId", "userName", "userEmail", "orgId", "workspaceId"]) {
      expect(res.body[f]).toBeUndefined();
    }
    // and keeps what the run cannot run without
    expect(res.body["task"]).toBe("do the thing");
    expect(res.body["sessionId"]).toBe("sess-pre-minted");
    expect(res.body["callbackUrl"]).toBeTruthy();
    expect(res.body["providerConfigs"]).toBeTruthy();
  });

  it("keeps __persistedByCaller, which the route sets for itself", () => {
    // Rejecting `__*` is a rule for a CLIENT-supplied body. This body is built
    // by claw-auth, and the flag is how it tells the run layer the user message
    // is already persisted; dropping it would duplicate the turn.
    const res = authorizeSpacesRun({
      actor: actor(),
      subject: { userId: "u-1", orgId: "org-1" },
      body: stripIdentityFields({ ...AGENT_CHAT_BODY }),
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.body["__persistedByCaller"]).toBe(true);
  });

  it.each(["eventType", "triggerSource", "sessionToken", "skills", "recordingRefs", "channelDelivery", "slackDelivery", "awakening"])(
    "refuses a chat body that starts carrying %s",
    (field) => {
      const res = authorizeSpacesRun({
        actor: actor(),
        subject: { userId: "u-1", orgId: "org-1" },
        body: stripIdentityFields({ ...AGENT_CHAT_BODY, [field]: "x" }),
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toContain(field);
    },
  );

  it("refuses a chat turn acting for another user", () => {
    const res = authorizeSpacesRun({
      actor: actor(),
      subject: { userId: "u-SOMEONE-ELSE", orgId: "org-1" },
      body: stripIdentityFields({ ...AGENT_CHAT_BODY }),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(403);
  });

  it("grants exactly the four fields those bodies carry", () => {
    const caps = capabilitiesForKind("spacesChat");
    expect([...caps.privilegedFields].sort()).toEqual([
      "agentConfig",
      "callbackUrl",
      "progressUrl",
      "providerConfigs",
    ]);
    expect(caps.eventTypes).toHaveLength(0);
    expect(caps.triggerSources).toHaveLength(0);
  });

  it("does NOT skip the conversation-ownership backstop", () => {
    // One of T-01's stated requirements, now enforced for the chat surfaces.
    expect(capabilitiesForKind("spacesChat").skipOwnershipBackstop).toBe(false);
  });

  it("shapes the run, because the route pre-minted the session id", () => {
    expect(capabilitiesForKind("spacesChat").runShaping).toBe(true);
  });

  it("refuses a turn with no authenticated user, and names no agent-less turn", () => {
    expect(actorForSpacesChat({ userId: undefined, orgId: "org-1", agentSlug: "helper" })).toMatchObject({ ok: false, status: 401 });
    expect(actorForSpacesChat({ userId: "u-1", orgId: undefined, agentSlug: "helper" })).toMatchObject({ ok: false, status: 403 });
    expect(actorForSpacesChat({ userId: "u-1", orgId: "org-1", agentSlug: undefined })).toMatchObject({ ok: false, status: 400 });
  });

  it("still refuses a chat body that reaches it WITH identity", () => {
    // The strip is the route's job; the door refusing is the backstop to it.
    // If a future edit drops the strip, this is what it meets.
    const res = authorizeSpacesRun({
      actor: actor(),
      subject: { userId: "u-1", orgId: "org-1" },
      body: { ...AGENT_CHAT_BODY },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.toLowerCase()).toContain("identity");
  });
});
