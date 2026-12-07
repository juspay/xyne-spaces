/**
 * The seal, the policy table, and the resolvers that are the only way in.
 *
 * Nothing here reaches past the module's own boundary to make a test pass: the
 * sealed actors below are produced by the REAL resolvers, with only the outside
 * world they consult (the event verifier, the principal directory, the database)
 * mocked. `seal` is never called from a test, because it cannot be.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const verifyEvent = vi.fn();
const claimJti = vi.fn(async (_jti: string) => true);
const findRun = vi.fn();
const resolveClawUser = vi.fn(async (_id: string, _ws?: string | null) => "u-1" as string | undefined);

vi.mock("./spaces-delegation.js", () => ({
  FLOW_ACTION_PURPOSE: "event:flow_action",
  verifySpacesEvent: (...a: unknown[]) => verifyEvent(...a),
}));
vi.mock("./spaces-event-replay.js", () => ({ claimEventJti: (jti: string) => claimJti(jti) }));
vi.mock("./spaces-agent-client.js", () => ({
  findPrincipalById: async () => ({
    id: "p-1",
    workspaceId: "ws-1",
    orgId: "org-1",
    clawAgentId: "agent-1",
    name: "Agent",
    botUserId: "bot-1",
    status: "ACTIVE",
  }),
}));
vi.mock("../db.js", () => ({
  prisma: { agent: { findUnique: async () => ({ slug: "helper", orgId: "org-1" }) } },
}));
vi.mock("../repositories/agentRunRepository.js", () => ({
  agentRunRepository: { findBySessionId: (...a: unknown[]) => findRun(...a) },
}));
vi.mock("../surfaces/messaging/plugin.js", () => ({
  MESSAGING_CHANNEL_KEYS: ["whatsapp", "whatsapp-cloud"],
}));
vi.mock("./users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: (id: string, ws?: string | null) => resolveClawUser(id, ws),
}));

const {
  actorFromFlowClick,
  actorFromResultCallback,
  capabilitiesFor,
  capabilitiesForKind,
  isVerifiedActor,
  LEAST_PRIVILEGE,
  PRIVILEGED_BODY_FIELDS,
} = await import("./run-actor.js");
type Kind = Parameters<typeof capabilitiesForKind>[0];

const rawEvent = { eventHeader: "token", principalId: "p-1", rawBody: Buffer.alloc(0) };
const goodEvent = {
  spacesUserId: "spaces-u1",
  workspaceId: "ws-1",
  principalId: "p-1",
  jti: "jti-1",
  token: "token",
  purpose: "event:flow_action",
};

/** A sealed actor, made the only way one can be made. */
async function sealedFlowCard() {
  verifyEvent.mockResolvedValue(goodEvent);
  const r = await actorFromFlowClick(rawEvent);
  if (!r.ok) throw new Error(`expected a sealed actor, got ${r.error}`);
  return r.actor;
}

beforeEach(() => {
  verifyEvent.mockReset();
  claimJti.mockReset();
  claimJti.mockResolvedValue(true);
  findRun.mockReset();
  resolveClawUser.mockReset();
  resolveClawUser.mockResolvedValue("u-1");
});

// ── the policy table ──────────────────────────────────────────────────────────

/**
 * Every kind in the union. The cast is only to build the list; the type check
 * below is what proves nothing was forgotten.
 */
const ALL_KINDS = [
  "user",
  "retry",
  "automation",
  "continuation",
  "artifactApp",
  "spacesMention",
  "flowCard",
  "agentCall",
  "dailyBriefRun",
  "harnessFallback",
  "providerRetry",
  "agentTrigger",
  "experimentRun",
  "aiCardContinuation",
  "proactivityDraft",
  "slackMention",
  "channelRun",
] as const satisfies readonly Kind[];

type MissingFromList = Exclude<Kind, (typeof ALL_KINDS)[number]>;
const _everyKindIsListed: [MissingFromList] extends [never] ? true : false = true;
void _everyKindIsListed;

describe("the policy table covers every caller kind", () => {
  it("lists all 17, and the type system agrees none is missing", () => {
    expect(ALL_KINDS).toHaveLength(17);
    expect(new Set(ALL_KINDS).size).toBe(17);
  });

  it.each(ALL_KINDS)("%s has a complete, well-formed grant", (kind) => {
    const caps = capabilitiesForKind(kind);
    expect(typeof caps.runShaping).toBe("boolean");
    expect(typeof caps.bodyTrust).toBe("boolean");
    expect(typeof caps.skipOwnershipBackstop).toBe("boolean");
    expect(Array.isArray(caps.privilegedFields)).toBe(true);
    expect(Array.isArray(caps.eventTypes)).toBe(true);
    expect(Array.isArray(caps.triggerSources)).toBe(true);
  });

  it("only the two messaging surfaces may name a triggerSource", () => {
    const granted = ALL_KINDS.filter((k) => capabilitiesForKind(k).triggerSources.length > 0);
    expect([...granted].sort()).toEqual(["channelRun", "slackMention"]);
  });

  it("automation and agentTrigger do NOT skip the ownership backstop", () => {
    expect(capabilitiesForKind("automation").skipOwnershipBackstop).toBe(false);
    expect(capabilitiesForKind("agentTrigger").skipOwnershipBackstop).toBe(false);
  });

  it("no kind is granted sessionToken", () => {
    for (const kind of ALL_KINDS) {
      expect(capabilitiesForKind(kind).privilegedFields).not.toContain("sessionToken");
    }
  });

  it("an actor may only name an eventType it was granted the field for", () => {
    for (const kind of ALL_KINDS) {
      const caps = capabilitiesForKind(kind);
      if (caps.eventTypes.length > 0) expect(caps.privilegedFields).toContain("eventType");
    }
  });
});

// ── the seal ──────────────────────────────────────────────────────────────────

describe("only a sealed actor carries permissions", () => {
  it("a sealed actor is recognised and keeps its kind's grant", async () => {
    const actor = await sealedFlowCard();
    expect(isVerifiedActor(actor)).toBe(true);
    expect(capabilitiesFor(actor)).toEqual(capabilitiesForKind("flowCard"));
  });

  it("a sealed actor is frozen", async () => {
    const actor = await sealedFlowCard();
    expect(Object.isFrozen(actor)).toBe(true);
  });

  it.each([
    ["a hand-written lookalike", () => ({ kind: "user", userId: "u", orgId: "o" })],
    ["JSON from a request body", () => JSON.parse('{"kind":"user","userId":"u","orgId":"o"}')],
    ["undefined", () => undefined],
    ["null", () => null],
    ["a string", () => "user"],
  ])("%s gets LEAST_PRIVILEGE", (_label, make) => {
    const value = make();
    expect(isVerifiedActor(value)).toBe(false);
    expect(capabilitiesFor(value)).toBe(LEAST_PRIVILEGE);
  });

  it.each([
    ["a spread copy", (a: object) => ({ ...a })],
    ["a structuredClone", (a: object) => structuredClone(a)],
    ["a JSON round-trip", (a: object) => JSON.parse(JSON.stringify(a))],
  ])("%s of a sealed actor is NOT sealed", async (_label, copy) => {
    const actor = await sealedFlowCard();
    const forged = copy(actor);
    expect(forged).toEqual({ ...actor });
    expect(isVerifiedActor(forged)).toBe(false);
    expect(capabilitiesFor(forged)).toBe(LEAST_PRIVILEGE);
  });

  it("LEAST_PRIVILEGE keeps the backstop on and grants nothing", () => {
    expect(LEAST_PRIVILEGE.skipOwnershipBackstop).toBe(false);
    expect(LEAST_PRIVILEGE.bodyTrust).toBe(false);
    expect(LEAST_PRIVILEGE.runShaping).toBe(false);
    expect(LEAST_PRIVILEGE.privilegedFields).toHaveLength(0);
    expect(LEAST_PRIVILEGE.eventTypes).toHaveLength(0);
    expect(LEAST_PRIVILEGE.triggerSources).toHaveLength(0);
  });

  it("PRIVILEGED_BODY_FIELDS is the shared list, not a copy", () => {
    expect(PRIVILEGED_BODY_FIELDS).toContain("callbackUrl");
    expect(PRIVILEGED_BODY_FIELDS).toContain("progressUrl");
  });
});

// ── the resolvers ─────────────────────────────────────────────────────────────

describe("flow-click resolver: the purpose is the authority", () => {
  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["unknown", "event:made_up"],
    ["another feature's", "event:mention"],
  ])("refuses a %s purpose", async (_label, purpose) => {
    verifyEvent.mockResolvedValue({ ...goodEvent, ...(purpose === undefined ? { purpose: undefined } : { purpose }) });
    await expect(actorFromFlowClick(rawEvent)).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("refuses when the token itself does not verify", async () => {
    verifyEvent.mockResolvedValue("bad-signature");
    await expect(actorFromFlowClick(rawEvent)).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("refuses a replayed event", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    claimJti.mockResolvedValue(false);
    await expect(actorFromFlowClick(rawEvent)).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("refuses when the principal's workspace is not the token's", async () => {
    verifyEvent.mockResolvedValue({ ...goodEvent, workspaceId: "ws-OTHER" });
    await expect(actorFromFlowClick(rawEvent)).resolves.toMatchObject({ ok: false, status: 404 });
  });

  it("refuses without a principalId", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    await expect(actorFromFlowClick({ ...rawEvent, principalId: "" })).resolves.toMatchObject({ ok: false, status: 400 });
  });

  it("takes org and agent from the record, never from the token", async () => {
    verifyEvent.mockResolvedValue({ ...goodEvent, orgId: "org-ATTACKER", agentSlug: "admin" });
    const r = await actorFromFlowClick(rawEvent);
    expect(r.ok).toBe(true);
    if (r.ok && r.actor.kind === "flowCard") {
      expect(r.actor.orgId).toBe("org-1");
      expect(r.actor.agentSlug).toBe("helper");
    } else {
      throw new Error("expected a sealed flowCard actor");
    }
  });
});

describe("result-callback resolver: identity comes from the run row", () => {
  it("takes only a session id and reads the row itself", async () => {
    findRun.mockResolvedValue({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
    const r = await actorFromResultCallback("s-1", "continuation");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.actor).toMatchObject({ kind: "continuation", userId: "u-1", orgId: "org-1", parentSessionId: "s-1" });
      expect(isVerifiedActor(r.actor)).toBe(true);
    }
  });

  it("tells a lookup FAILURE apart from a MISSING row, and refuses both", async () => {
    findRun.mockRejectedValue(new Error("db down"));
    await expect(actorFromResultCallback("s-1", "continuation")).resolves.toMatchObject({ ok: false, status: 503 });
    findRun.mockReset();
    findRun.mockResolvedValue(null);
    await expect(actorFromResultCallback("s-1", "continuation")).resolves.toMatchObject({ ok: false, status: 404 });
  });

  it("refuses a run with no owner", async () => {
    findRun.mockResolvedValue({ userId: "", orgId: "org-1", agentSlug: "helper" });
    await expect(actorFromResultCallback("s-1", "continuation")).resolves.toMatchObject({ ok: false, status: 403 });
  });

  it("refuses without a session id", async () => {
    await expect(actorFromResultCallback("", "continuation")).resolves.toMatchObject({ ok: false, status: 400 });
    expect(findRun).not.toHaveBeenCalled();
  });

  it("agentTrigger does not skip the ownership backstop", async () => {
    findRun.mockResolvedValue({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
    const r = await actorFromResultCallback("s-1", "agentTrigger");
    expect(r.ok).toBe(true);
    if (r.ok) expect(capabilitiesFor(r.actor).skipOwnershipBackstop).toBe(false);
  });
});

describe("identity fails closed", () => {
  it("refuses when the Spaces sender has no Claw identity — the raw id is never used", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    resolveClawUser.mockResolvedValue(undefined);
    const r = await actorFromFlowClick(rawEvent);
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(JSON.stringify(r)).not.toContain("spaces-u1");
  });

  it("refuses when the identity lookup throws", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    resolveClawUser.mockRejectedValue(new Error("directory down"));
    await expect(actorFromFlowClick(rawEvent)).resolves.toMatchObject({ ok: false, status: 403 });
  });
});

describe("flow-click: verified once, and only once", () => {
  it("returns the token's workspace, clicker and agent beside the actor", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    const r = await actorFromFlowClick(rawEvent);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r).toMatchObject({ spacesUserId: "spaces-u1", workspaceId: "ws-1", agentSlug: "helper" });
    expect(isVerifiedActor(r.actor)).toBe(true);
    // The claw user is resolved; the Spaces id is NOT the actor's identity.
    expect(r.actor.userId).toBe("u-1");
    expect(r.actor.userId).not.toBe(r.spacesUserId);
  });

  it("claims the jti exactly once per call, so the route must not verify again", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    await actorFromFlowClick(rawEvent);
    expect(claimJti).toHaveBeenCalledTimes(1);
    expect(claimJti).toHaveBeenCalledWith("jti-1");
  });

  it("a second pass over the same token is refused as a replay", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    const claimed = new Set<string>();
    claimJti.mockImplementation(async (jti: string) => (claimed.has(jti) ? false : (claimed.add(jti), true)));

    const first = await actorFromFlowClick(rawEvent);
    expect(first.ok).toBe(true);

    // This is what a route doing its own verification on top would hit.
    const second = await actorFromFlowClick(rawEvent);
    expect(second).toMatchObject({ ok: false, status: 401 });
  });

  it("does not claim the jti when the token itself is bad", async () => {
    verifyEvent.mockResolvedValue("bad-signature");
    await actorFromFlowClick(rawEvent);
    expect(claimJti).not.toHaveBeenCalled();
  });

  it("does not claim the jti for the wrong purpose", async () => {
    verifyEvent.mockResolvedValue({ ...goodEvent, purpose: "event:something-else" });
    await actorFromFlowClick(rawEvent);
    expect(claimJti).not.toHaveBeenCalled();
  });
});

