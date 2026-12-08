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
  // Installs replaced principals: a truthy install in the event's workspace.
  findAgentInstall: async (_agentId: string, workspaceId: string) =>
    workspaceId === "ws-1" ? { workspaceId, botUserId: "bot-1" } : null,
}));
vi.mock("../db.js", () => ({
  prisma: { agent: { findUnique: async () => ({ id: "agent-1", slug: "helper", orgId: "org-1" }) } },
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
  actorForAgentCall,
  actorForArtifactApp,
  actorForQueueDrain,
  actorFromFlowClick,
  actorFromResultCallback,
  actorFromSpacesEvent,
  capabilitiesFor,
  capabilitiesForKind,
  isVerifiedActor,
  LEAST_PRIVILEGE,
  PRIVILEGED_BODY_FIELDS,
} = await import("./run-actor.js");
type Kind = Parameters<typeof capabilitiesForKind>[0];

const rawEvent = { eventHeader: "token", appId: "p-1", rawBody: Buffer.alloc(0) };
const goodEvent = {
  spacesUserId: "spaces-u1",
  workspaceId: "ws-1",
  appId: "p-1",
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
  "goalRefire",
  "chainHandoff",
  "queueDrain",
  "queueReplay",
  "spacesChat",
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
  it("lists all 22, and the type system agrees none is missing", () => {
    expect(ALL_KINDS).toHaveLength(22);
    expect(new Set(ALL_KINDS).size).toBe(22);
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

  it("only the messaging surfaces and the verbatim queue replay may name a triggerSource", () => {
    const granted = ALL_KINDS.filter((k) => capabilitiesForKind(k).triggerSources.length > 0);
    expect([...granted].sort()).toEqual(["channelRun", "queueReplay", "slackMention"]);
  });

  it("no kind may name \"slack\" as a triggerSource except the Slack surface", () => {
    // triggerSource "slack" is what makes start-run forward `slackDelivery`
    // (:1597) — another surface's delivery target. A queue replay has no
    // provenance for that, so its grant stops at the messaging channels.
    for (const kind of ALL_KINDS) {
      if (kind === "slackMention") continue;
      expect(capabilitiesForKind(kind).triggerSources).not.toContain("slack");
    }
  });

  it("no kind may name a triggerSource that reaches automation semantics", () => {
    // "automation"/"scheduled" switch on the headlessBulk provider downgrade
    // and the automation flag. triggerSourceForEventType only honours a
    // REQUESTED value when it is "slack" or a messaging key, so these are
    // unreachable from a body — pinned so a future grant cannot change that.
    for (const kind of ALL_KINDS) {
      expect(capabilitiesForKind(kind).triggerSources).not.toContain("automation");
      expect(capabilitiesForKind(kind).triggerSources).not.toContain("scheduled");
    }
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

  it("refuses without an appId", async () => {
    verifyEvent.mockResolvedValue(goodEvent);
    await expect(actorFromFlowClick({ ...rawEvent, appId: "" })).resolves.toMatchObject({ ok: false, status: 400 });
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

describe("Spaces event resolver: the signed purpose decides, three ways", () => {
  /** A request whose signed bytes say `eventType`, with a token to match. */
  const mention = (eventType: string, purpose = `event:${eventType}`) => {
    const rawBody = Buffer.from(JSON.stringify({ eventType, payload: { userId: "spaces-u1" } }), "utf8");
    verifyEvent.mockResolvedValue({ ...goodEvent, purpose });
    return { eventHeader: "token", appId: "p-1", rawBody };
  };

  it.each(["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE"])(
    "seals a spacesMention actor for %s",
    async (eventType) => {
      const r = await actorFromSpacesEvent(mention(eventType));
      expect(r.kind).toBe("actor");
      if (r.kind !== "actor") throw new Error("expected an actor outcome");
      expect(isVerifiedActor(r.actor)).toBe(true);
      expect(r.actor).toMatchObject({ kind: "spacesMention", userId: "u-1", orgId: "org-1", agentSlug: "helper" });
      expect(capabilitiesFor(r.actor)).toEqual(capabilitiesForKind("spacesMention"));
    },
  );

  it("gives the sealed mention actor exactly the spacesMention grant, no more", async () => {
    const r = await actorFromSpacesEvent(mention("APP_MENTIONED"));
    if (r.kind !== "actor") throw new Error("expected an actor outcome");
    const caps = capabilitiesFor(r.actor);
    // The three mention eventTypes and nothing else; no triggerSource at all.
    expect([...caps.eventTypes].sort()).toEqual(["APP_MENTIONED", "DIRECT_MESSAGE", "USER_MENTIONED"]);
    expect(caps.triggerSources).toEqual([]);
    expect(caps.privilegedFields).not.toContain("awakening");
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["whitespace-only", "   "],
  ])("refuses a %s purpose with 401", async (_label, purpose) => {
    const req = mention("APP_MENTIONED");
    verifyEvent.mockResolvedValue({ ...goodEvent, purpose });
    await expect(actorFromSpacesEvent(req)).resolves.toMatchObject({ kind: "refused", status: 401 });
  });

  it("refuses a flow-action token with 401 — it belongs to the other route", async () => {
    await expect(actorFromSpacesEvent(mention("APP_MENTIONED", "event:flow_action"))).resolves.toMatchObject({
      kind: "refused",
      status: 401,
    });
  });

  it("does not burn the jti on a refused purpose", async () => {
    claimJti.mockClear();
    await actorFromSpacesEvent(mention("APP_MENTIONED", "event:flow_action"));
    expect(claimJti).not.toHaveBeenCalled();
  });

  it.each([
    ["recognised but not run here", "EMAIL"],
    ["also not run here", "DESK_REPLY"],
    ["unknown to claw-auth entirely", "SOME_FUTURE_TYPE"],
  ])("ignores a %s purpose: no actor, no refusal", async (_label, eventType) => {
    const r = await actorFromSpacesEvent(mention(eventType));
    expect(r.kind).toBe("ignored");
    expect(r).not.toHaveProperty("actor");
  });

  it("refuses when the signed purpose and the signed eventType disagree", async () => {
    // Both are inside the bytes `bh` covers, so for real traffic they cannot
    // differ; a mismatch is a minting bug and is not served.
    await expect(
      actorFromSpacesEvent(mention("APP_MENTIONED", "event:DIRECT_MESSAGE")),
    ).resolves.toMatchObject({ kind: "refused", status: 401 });
  });

  it("refuses a mention whose signed bytes are not JSON", async () => {
    verifyEvent.mockResolvedValue({ ...goodEvent, purpose: "event:APP_MENTIONED" });
    await expect(
      actorFromSpacesEvent({ eventHeader: "token", appId: "p-1", rawBody: Buffer.from("not json") }),
    ).resolves.toMatchObject({ kind: "refused", status: 401 });
  });

  it("proceeds WITHOUT an actor when the sender has no Claw identity yet", async () => {
    // Not a refusal: the route JIT-mirrors the user and sends the DM setup
    // template on this path, and this lookup is workspace-scoped while the
    // route's is not. No actor means the run keeps LEAST_PRIVILEGE.
    const req = mention("DIRECT_MESSAGE");
    resolveClawUser.mockResolvedValueOnce(undefined);
    const r = await actorFromSpacesEvent(req);
    expect(r.kind).toBe("unattributed");
    expect(r).not.toHaveProperty("actor");
    if (r.kind === "unattributed") expect(r.clawAgentId).toBe("agent-1");
  });

  it("takes org and agent from the record, never from the token", async () => {
    const req = mention("APP_MENTIONED");
    verifyEvent.mockResolvedValue({
      ...goodEvent,
      purpose: "event:APP_MENTIONED",
      orgId: "org-ATTACKER",
      agentSlug: "admin",
    });
    const r = await actorFromSpacesEvent(req);
    if (r.kind !== "actor") throw new Error("expected an actor outcome");
    expect(r.actor).toMatchObject({ orgId: "org-1", agentSlug: "helper" });
  });

  it("refuses a replayed mention", async () => {
    const req = mention("APP_MENTIONED");
    claimJti.mockResolvedValue(false);
    await expect(actorFromSpacesEvent(req)).resolves.toMatchObject({ kind: "refused", status: 401 });
  });

  it("404s when the principal's workspace is not the token's", async () => {
    const req = mention("APP_MENTIONED");
    verifyEvent.mockResolvedValue({ ...goodEvent, purpose: "event:APP_MENTIONED", workspaceId: "ws-OTHER" });
    await expect(actorFromSpacesEvent(req)).resolves.toMatchObject({ kind: "refused", status: 404 });
  });

  it("verifies exactly once, so the route cannot double-claim", async () => {
    verifyEvent.mockClear();
    claimJti.mockClear();
    await actorFromSpacesEvent(mention("APP_MENTIONED"));
    expect(verifyEvent).toHaveBeenCalledTimes(1);
    expect(claimJti).toHaveBeenCalledTimes(1);
  });

  it("will not hand a mention purpose to the flow-click resolver", async () => {
    for (const eventType of ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE"]) {
      const req = mention(eventType);
      await expect(actorFromFlowClick(req)).resolves.toMatchObject({ ok: false, status: 401 });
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

describe("the artifactApp grant is exactly what that route sends", () => {
  // Wired for T-01 task 4. The grant already existed and needed NO widening —
  // these pin the match, so a later change to either side has to be deliberate.
  it("grants the five fields the artifact-app dispatch builds server-side", () => {
    const caps = capabilitiesForKind("artifactApp");
    expect([...caps.privilegedFields].sort()).toEqual([
      "agentConfig",
      "callbackUrl",
      "eventType",
      "progressUrl",
      "providerConfigs",
    ]);
  });

  it("allows only the artifact_app event type", () => {
    // The recursion marker: xyne-claw strips create-app and schedule-task for
    // these runs, so an app cannot build another app or arm a cron.
    expect(capabilitiesForKind("artifactApp").eventTypes).toEqual(["artifact_app"]);
  });

  it("grants no triggerSource", () => {
    expect(capabilitiesForKind("artifactApp").triggerSources).toHaveLength(0);
  });

  it("seals an actor from the route-resolved requester, agent org and slug", () => {
    const r = actorForArtifactApp({ userId: "u-app", orgId: "org-app", agentSlug: "builder" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.actor).toMatchObject({ kind: "artifactApp", userId: "u-app", orgId: "org-app", agentSlug: "builder" });
    expect(capabilitiesFor(r.actor)).toEqual(capabilitiesForKind("artifactApp"));
  });

  it.each([
    ["no user", { userId: undefined }, 401],
    ["a blank user", { userId: "  " }, 401],
    ["no org", { orgId: undefined }, 403],
    ["a blank org", { orgId: "" }, 403],
    ["no agent", { agentSlug: undefined }, 400],
  ])("refuses %s rather than sealing an unattributable actor", (_label, over, status) => {
    const r = actorForArtifactApp({ userId: "u-app", orgId: "org-app", agentSlug: "builder", ...over });
    expect(r).toMatchObject({ ok: false, status });
  });

  it("trims what it seals", () => {
    const r = actorForArtifactApp({ userId: " u-app ", orgId: " org-app ", agentSlug: " builder " });
    if (!r.ok) throw new Error(r.error);
    expect(r.actor).toMatchObject({ userId: "u-app", orgId: "org-app", agentSlug: "builder" });
  });
});

describe("the user grant stays empty — the credential door may not shape a run", () => {
  it("grants nothing at all", () => {
    const caps = capabilitiesForKind("user");
    expect(caps.privilegedFields).toHaveLength(0);
    expect(caps.eventTypes).toHaveLength(0);
    expect(caps.triggerSources).toHaveLength(0);
  });

  it("does not shape the run, trust the body, or skip the backstop", () => {
    const caps = capabilitiesForKind("user");
    expect(caps.runShaping).toBe(false);
    expect(caps.bodyTrust).toBe(false);
    expect(caps.skipOwnershipBackstop).toBe(false);
  });

});

describe("the queueDrain grant replays a record without buying an exemption", () => {
  it("grants callbackUrl, progressUrl, eventType and recordingRefs, and nothing else", () => {
    // The REBUILDING drain constructs a thin body server-side, so it must not
    // inherit the verbatim drain's blob fields.
    const caps = capabilitiesForKind("queueDrain");
    expect([...caps.privilegedFields].sort()).toEqual([
      "callbackUrl",
      "eventType",
      "progressUrl",
      "recordingRefs",
    ]);
  });

  it("does NOT inherit the verbatim replay's agentConfig or channelDelivery", () => {
    const caps = capabilitiesForKind("queueDrain");
    expect(caps.privilegedFields).not.toContain("agentConfig");
    expect(caps.privilegedFields).not.toContain("channelDelivery");
    expect(caps.triggerSources).toHaveLength(0);
  });

  it("allows exactly the five event types with verified provenance", () => {
    expect([...capabilitiesForKind("queueDrain").eventTypes].sort()).toEqual([
      "APP_MENTIONED",
      "DIRECT_MESSAGE",
      "USER_MENTIONED",
      "automation",
      "scheduled_job",
    ]);
  });

  it("does NOT skip the ownership backstop", () => {
    // Stricter than this path's history, deliberately: the drain used to pass no
    // actor at all, and start-run only runs the backstop when there IS one.
    expect(capabilitiesForKind("queueDrain").skipOwnershipBackstop).toBe(false);
  });

  it("grants no triggerSource and no providerConfigs", () => {
    // providerConfigs is the load-bearing absence: a stored blob may no longer
    // carry decrypted credentials at all (lib/queued-run-payload.ts drops them),
    // so a record that still does has to be refused rather than replayed.
    // triggerSource stays ungranted because two isInternalS2SCaller gates in
    // start-run.ts key off it, and no drain has provenance for that.
    const caps = capabilitiesForKind("queueDrain");
    expect(caps.triggerSources).toHaveLength(0);
    expect(caps.privilegedFields).not.toContain("providerConfigs");
    expect(caps.privilegedFields).not.toContain("triggerSource");
  });

  it("the VERBATIM replay is a separate kind, so this grant stays thin", () => {
    const thin = capabilitiesForKind("queueDrain").privilegedFields;
    const verbatim = capabilitiesForKind("queueReplay").privilegedFields;
    expect(verbatim.length).toBeGreaterThan(thin.length);
    for (const f of thin) expect(verbatim).toContain(f);
  });
});

describe("actorForQueueDrain: the record's own fields, and an allowlisted event", () => {
  const args = {
    userId: "u-q",
    orgId: "org-q",
    agentSlug: "helper",
    eventType: "APP_MENTIONED",
  };

  it("seals an actor carrying the record's identity and event", () => {
    const r = actorForQueueDrain(args);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.actor).toMatchObject({
      kind: "queueDrain",
      userId: "u-q",
      orgId: "org-q",
      agentSlug: "helper",
      eventType: "APP_MENTIONED",
    });
    expect(capabilitiesFor(r.actor)).toEqual(capabilitiesForKind("queueDrain"));
  });

  it.each(["APP_MENTIONED", "DIRECT_MESSAGE", "USER_MENTIONED", "automation", "scheduled_job"])(
    "accepts %s",
    (eventType) => {
      expect(actorForQueueDrain({ ...args, eventType }).ok).toBe(true);
    },
  );

  it.each([
    ["an event type no writer produces", "daily_brief"],
    ["an arbitrary string", "ARBITRARY"],
    ["an empty string", ""],
    ["a number", 42],
    ["undefined", undefined],
    ["an array whose String() looks right", ["automation"]],
  ])("fails closed on %s", (_label, eventType) => {
    // The array case matters: String(["automation"]) is "automation", so a
    // coercing check would have accepted a value the run layer reads differently.
    expect(actorForQueueDrain({ ...args, eventType })).toMatchObject({ ok: false, status: 400 });
  });

  it.each([
    ["no user", { userId: undefined }],
    ["a blank user", { userId: "   " }],
    ["no org", { orgId: undefined }],
    ["a blank org", { orgId: "" }],
  ])("refuses %s rather than sealing an unattributable actor", (_label, over) => {
    expect(actorForQueueDrain({ ...args, ...over })).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses a record naming no agent", () => {
    expect(actorForQueueDrain({ ...args, agentSlug: undefined })).toMatchObject({ ok: false, status: 400 });
  });

  it("trims the identity it seals rather than sealing padded ids", () => {
    const r = actorForQueueDrain({ ...args, userId: " u-q ", orgId: " org-q " });
    if (!r.ok) throw new Error(r.error);
    expect(r.actor).toMatchObject({ userId: "u-q", orgId: "org-q" });
  });
});

describe("the chainHandoff grant is the two fields a handoff needs, and no exemption", () => {
  it("grants callbackUrl, progressUrl and eventType, and no other field", () => {
    const caps = capabilitiesForKind("chainHandoff");
    expect([...caps.privilegedFields].sort()).toEqual(["callbackUrl", "eventType", "progressUrl"]);
  });

  it("grants APP_MENTIONED and no other event type", () => {
    // A handoff is always a thread mention. The goal refire is the kind that
    // needs all three, because a goal may have started from any of them.
    expect(capabilitiesForKind("chainHandoff").eventTypes).toEqual(["APP_MENTIONED"]);
  });

  it("does NOT skip the ownership backstop", () => {
    // The whole point of a separate kind was two body fields, not an exemption:
    // a handoff sends a conversationId, so the backstop really runs for it.
    expect(capabilitiesForKind("chainHandoff").skipOwnershipBackstop).toBe(false);
  });

  it("grants no triggerSource", () => {
    expect(capabilitiesForKind("chainHandoff").triggerSources).toHaveLength(0);
  });

  it("is strictly agentTrigger's grant plus eventType", () => {
    // Stated as a difference so a widening of either kind has to be deliberate.
    // agentTrigger gained progressUrl when the failure chain migrated (its only
    // holder, since the handoff moved here); eventType is still handoff-only,
    // because the failure chain sends none.
    const trigger = capabilitiesForKind("agentTrigger");
    const handoff = capabilitiesForKind("chainHandoff");
    expect([...trigger.privilegedFields].sort()).toEqual(["callbackUrl", "progressUrl"]);
    expect(trigger.eventTypes).toHaveLength(0);
    const added = handoff.privilegedFields.filter((f) => !trigger.privilegedFields.includes(f));
    expect([...added].sort()).toEqual(["eventType"]);
  });

  it("agentTrigger carries exactly what the failure chain dispatches, and no exemption", () => {
    const caps = capabilitiesForKind("agentTrigger");
    expect([...caps.privilegedFields].sort()).toEqual(["callbackUrl", "progressUrl"]);
    expect(caps.eventTypes).toHaveLength(0);
    expect(caps.triggerSources).toHaveLength(0);
    // It sends no conversationId, so the backstop is already inert for it — an
    // exemption would grant something this caller has never needed.
    expect(caps.skipOwnershipBackstop).toBe(false);
  });

  it("is sealed by the result-callback resolver, with identity from the run row", async () => {
    findRun.mockResolvedValue({ userId: "u-7", orgId: "org-7", agentSlug: "previous" });
    const r = await actorFromResultCallback("s-7", "chainHandoff");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.actor).toMatchObject({
      kind: "chainHandoff",
      userId: "u-7",
      orgId: "org-7",
      agentSlug: "previous",
      parentSessionId: "s-7",
    });
    expect(capabilitiesFor(r.actor)).toEqual(capabilitiesForKind("chainHandoff"));
  });

  it("fails closed when the finishing run has no owner", async () => {
    findRun.mockResolvedValue({ userId: "", orgId: "org-7", agentSlug: "previous" });
    expect(await actorFromResultCallback("s-7", "chainHandoff")).toMatchObject({ ok: false, status: 403 });
  });
});

describe("the agentCall grant is exactly one event type and nothing more", () => {
  // The kind existed with a grant and no minter and no assertion. These pin the
  // grant itself, so a later widening is a failing test rather than a silent
  // capability change.
  it("grants callbackUrl, progressUrl and eventType, and no other field", () => {
    const caps = capabilitiesForKind("agentCall");
    expect([...caps.privilegedFields].sort()).toEqual(["callbackUrl", "eventType", "progressUrl"]);
  });

  it("grants APP_MENTIONED and no other event type", () => {
    expect(capabilitiesForKind("agentCall").eventTypes).toEqual(["APP_MENTIONED"]);
  });

  it("grants no triggerSource", () => {
    expect(capabilitiesForKind("agentCall").triggerSources).toHaveLength(0);
  });

  it("is strictly flowCard's grant plus eventType", () => {
    // The whole point of the separate kind: the upgrade is ONE field, so a
    // flowCard click cannot reach anything else through it.
    const flow = capabilitiesForKind("flowCard");
    const call = capabilitiesForKind("agentCall");
    const added = call.privilegedFields.filter((f) => !flow.privilegedFields.includes(f));
    expect(added).toEqual(["eventType"]);
    expect(flow.eventTypes).toHaveLength(0);
  });
});

describe("actorForAgentCall: the card's provenance is the authorization", () => {
  const card = {
    proposerAgentSlug: "proposer",
    conversationId: "conv-1",
    task: "do the thing",
    signature: "sig",
  };
  const base = async () => ({
    clickActor: await sealedFlowCard(),
    callerUserId: "u-1",
    targetAgentSlug: "target",
    targetAgentOrgId: "org-1",
    card,
    verifyCardSignature: vi.fn(() => true),
  });

  it("mints a sealed agentCall actor when every check passes", async () => {
    const r = actorForAgentCall(await base());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.actor).toMatchObject({ kind: "agentCall", userId: "u-1", orgId: "org-1", agentSlug: "target" });
    // Sealed, so it actually carries the grant.
    expect(capabilitiesFor(r.actor)).toEqual(capabilitiesForKind("agentCall"));
  });

  it("names the TARGET agent, not the proposer whose click it came from", async () => {
    const r = actorForAgentCall(await base());
    if (!r.ok) throw new Error(r.error);
    expect(r.actor).toMatchObject({ agentSlug: "target" });
  });

  it("verifies the signature over the payload it rebuilds, not one it was handed", async () => {
    // A caller cannot verify a card for one target and mint for another: the
    // payload passed to the verifier is derived from these arguments.
    const args = await base();
    actorForAgentCall(args);
    expect(args.verifyCardSignature).toHaveBeenCalledWith(
      {
        actionType: "agent-call",
        targetAgentSlug: "target",
        task: "do the thing",
        proposerAgentSlug: "proposer",
        conversationId: "conv-1",
      },
      "sig",
    );
  });

  it("refuses when the card signature does not verify", async () => {
    const r = actorForAgentCall({ ...(await base()), verifyCardSignature: () => false });
    expect(r).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses an empty signature without even asking the verifier", async () => {
    const verifyCardSignature = vi.fn(() => true);
    const r = actorForAgentCall({ ...(await base()), card: { ...card, signature: "" }, verifyCardSignature });
    expect(r.ok).toBe(false);
    expect(verifyCardSignature).not.toHaveBeenCalled();
  });

  it("refuses without a verified flow click", async () => {
    for (const clickActor of [undefined, null, {}, { kind: "flowCard", userId: "u-1", orgId: "org-1" }]) {
      const r = actorForAgentCall({ ...(await base()), clickActor });
      expect(r).toMatchObject({ ok: false, status: 401 });
    }
  });

  it("refuses a sealed actor of the wrong kind", async () => {
    // A continuation actor is sealed and real, but it is not evidence of a click.
    findRun.mockResolvedValue({ userId: "u-1", orgId: "org-1", agentSlug: "helper" });
    const other = await actorFromResultCallback("s-1", "continuation");
    if (!other.ok) throw new Error(other.error);
    const r = actorForAgentCall({ ...(await base()), clickActor: other.actor });
    expect(r).toMatchObject({ ok: false, status: 401 });
  });

  it("refuses when the click's user is not the caller", async () => {
    const r = actorForAgentCall({ ...(await base()), callerUserId: "u-OTHER" });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses when there is no caller to compare against", async () => {
    const r = actorForAgentCall({ ...(await base()), callerUserId: undefined });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses when the click's org is not the target agent's", async () => {
    // The target's org descends from the card's UNSIGNED spacesAppId, so this is
    // the comparison that keeps it out of the run's authority.
    const r = actorForAgentCall({ ...(await base()), targetAgentOrgId: "org-OTHER" });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses when the target carries no org at all", async () => {
    const r = actorForAgentCall({ ...(await base()), targetAgentOrgId: "" });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("never mints for a different user or org than the click proved", async () => {
    const r = actorForAgentCall(await base());
    if (!r.ok) throw new Error(r.error);
    const click = await sealedFlowCard();
    expect(r.actor.userId).toBe(click.userId);
    expect(r.actor.orgId).toBe(click.orgId);
  });
});

describe("actorForAutomation: Site 4's server-resolved firing", () => {
  const args = { userId: "u-a", orgId: "org-1", agentSlug: "helper" };

  it("seals the literal automation kind from the handler's own identity", async () => {
    const { actorForAutomation, isVerifiedActor } = await import("./run-actor.js");
    const r = actorForAutomation(args);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.actor).toMatchObject({ kind: "automation", userId: "u-a", orgId: "org-1", agentSlug: "helper" });
      expect(isVerifiedActor(r.actor)).toBe(true);
    }
  });

  it("seals the agent-owned firing under the agent user", async () => {
    const { actorForAutomation } = await import("./run-actor.js");
    const r = actorForAutomation({ ...args, userId: "agent" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.actor.userId).toBe("agent");
  });

  it("refuses a firing that names no user, org or agent", async () => {
    const { actorForAutomation } = await import("./run-actor.js");
    expect(actorForAutomation({ ...args, userId: undefined })).toMatchObject({ ok: false, status: 403 });
    expect(actorForAutomation({ ...args, orgId: " " })).toMatchObject({ ok: false, status: 403 });
    expect(actorForAutomation({ ...args, agentSlug: undefined })).toMatchObject({ ok: false, status: 400 });
  });

  it("its grant still carries exactly the five fields the dispatch builds", async () => {
    const { capabilitiesForKind } = await import("./run-actor.js");
    const caps = capabilitiesForKind("automation");
    expect([...caps.privilegedFields].sort()).toEqual([
      "agentConfig",
      "callbackUrl",
      "eventType",
      "progressUrl",
      "providerConfigs",
    ]);
    expect([...caps.eventTypes]).toEqual(["automation"]);
  });
});
