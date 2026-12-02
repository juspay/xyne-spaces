import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

const state = vi.hoisted(() => ({
  requesterId: undefined as string | undefined,
  orgId: undefined as string | undefined,
  workspaceForUser: null as string | null,
  startRunInputs: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

vi.mock("../../config.js", () => ({
  CONFIG: { spacesInternalUrl: "http://spaces.local" },
}));

vi.mock("../../lib/spaces-db.js", () => ({
  getWorkspaceIdForUser: vi.fn(async () => state.workspaceForUser),
}));

vi.mock("../../middleware/agent-acl.js", () => ({
  getRequesterId: () => state.requesterId,
  getOrgId: () => state.orgId,
}));

vi.mock("../../lib/start-run.js", () => ({
  startRunInProcess: vi.fn(async (input: Record<string, unknown>) => {
    state.startRunInputs.push(input);
    return { ok: true, sessionId: "sess-1" };
  }),
}));

const { IDENTITY_FIELDS, TRUST_BEARING_FIELDS, rejectIdentityFields, stripIdentityFields } = await import("./schema.js");
const {
  resolveSpacesActor,
  extractSpacesUserToken,
  extractSpacesWorkspaceId,
  resolveSpacesAuthFromRequest,
} = await import("./identity.js");
const { capabilitiesFor, PRIVILEGED_BODY_FIELDS, GATED_BODY_FIELDS, dispatchSpacesRun } =
  await import("./dispatch.js");

/** One of every actor kind, for the checks that must hold across all of them. */
const ALL_ACTORS = [
  { kind: "user" as const, userId: "u", orgId: "o" },
  { kind: "retry" as const, userId: "u", orgId: "o", conversationId: "c", agentSlug: "a" },
  { kind: "automation" as const, userId: "u", orgId: "o", agentSlug: "a" },
  { kind: "continuation" as const, userId: "u", orgId: "o", agentSlug: "a", parentSessionId: "p" },
  { kind: "artifactApp" as const, userId: "u", orgId: "o", agentSlug: "a" },
  { kind: "spacesMention" as const, userId: "u", orgId: "o", agentSlug: "a", verifiedSenderId: "sender-1" },
  { kind: "flowCard" as const, userId: "u", agentSlug: "a" },
  { kind: "agentCall" as const, userId: "u", agentSlug: "a" },
  { kind: "scheduledJob" as const, userId: "u", agentSlug: "a" },
  { kind: "providerRetry" as const, userId: "u", agentSlug: "a" },
  { kind: "agentTrigger" as const, userId: "u", agentSlug: "a" },
  { kind: "experimentRun" as const, userId: "u", agentSlug: "a" },
  { kind: "aiCardContinuation" as const, userId: "u", agentSlug: "a" },
  { kind: "proactivityDraft" as const, userId: "u", agentSlug: "a" },
  { kind: "awakeningRun" as const, userId: "u", agentSlug: "a" },
  { kind: "slackMention" as const, userId: "u", agentSlug: "a" },
  { kind: "channelRun" as const, userId: "u", agentSlug: "a" },
];

const jwt = (tag: string) => `h-${tag}.p-${tag}.s-${tag}`;

const req = (init: { headers?: Record<string, string>; body?: Record<string, unknown> }): Request =>
  ({ headers: init.headers ?? {}, body: init.body }) as unknown as Request;

beforeEach(() => {
  state.requesterId = "u-1";
  state.orgId = "org-1";
  state.workspaceForUser = null;
  state.startRunInputs = [];
});

describe("spaces surface — dispatch body schema", () => {
  it("accepts a body carrying no identity fields", () => {
    const result = rejectIdentityFields({ task: "hi", agentSlug: "pokemon-dex" });
    expect(result.ok).toBe(true);
  });

  it("rejects a single identity field with 400 and names it", () => {
    const result = rejectIdentityFields({ task: "hi", userId: "u-9" });
    expect(result).toMatchObject({ ok: false, status: 400, offending: ["userId"] });
  });

  it("names every identity field present, in declaration order", () => {
    const result = rejectIdentityFields({
      senderId: "s",
      workspaceId: "w",
      userId: "u",
      orgId: "o",
      userEmail: "e",
      spacesUserId: "su",
      userName: "n",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.offending).toEqual([...IDENTITY_FIELDS]);
  });

  it("treats an explicitly undefined identity key as absent", () => {
    const result = rejectIdentityFields({ task: "hi", userId: undefined });
    expect(result.ok).toBe(true);
  });

  it("strips every identity field and keeps the rest", () => {
    const stripped = stripIdentityFields({
      task: "hi",
      agentSlug: "pokemon-dex",
      userId: "u",
      userName: "n",
      userEmail: "e",
      orgId: "o",
      workspaceId: "w",
      spacesUserId: "su",
      senderId: "s",
    });
    expect(stripped).toEqual({ task: "hi", agentSlug: "pokemon-dex" });
  });

  it("returns a fresh object rather than mutating the caller's body", () => {
    const body = { task: "hi", userId: "u" };
    const stripped = stripIdentityFields(body);
    expect(stripped).not.toBe(body);
    expect(body.userId).toBe("u");
  });

  it("preserves falsy non-identity values", () => {
    const stripped = stripIdentityFields({ detached: false, retries: 0, context: "", cwd: null, userId: "u" });
    expect(stripped).toEqual({ detached: false, retries: 0, context: "", cwd: null });
  });

  it("pins the identity field list so a silent edit fails here", () => {
    expect([...IDENTITY_FIELDS]).toEqual([
      "userId",
      "userName",
      "userEmail",
      "orgId",
      "workspaceId",
      "spacesUserId",
      "senderId",
    ]);
  });
});

describe("spaces surface — actor resolution", () => {
  it("resolves a user actor from the request", () => {
    expect(resolveSpacesActor(req({}))).toEqual({ ok: true, actor: { kind: "user", userId: "u-1", orgId: "org-1" } });
  });

  it("returns 401 when the requester id is missing", () => {
    state.requesterId = undefined;
    expect(resolveSpacesActor(req({}))).toEqual({ ok: false, status: 401, error: "Unauthorized" });
  });

  it("returns 401 when the org id is missing", () => {
    state.orgId = undefined;
    expect(resolveSpacesActor(req({}))).toEqual({ ok: false, status: 401, error: "Unauthorized" });
  });

  it("returns 401 when both are missing", () => {
    state.requesterId = undefined;
    state.orgId = undefined;
    expect(resolveSpacesActor(req({}))).toMatchObject({ ok: false, status: 401 });
  });
});

describe("spaces surface — request extraction precedence", () => {
  it("prefers the verified workspace header over the client-supplied header and cookie", () => {
    expect(
      extractSpacesWorkspaceId(
        req({
          headers: {
            "x-spaces-workspace-id": "ws-verified",
            "x-workspace-id": "ws-header",
            cookie: "xyne_last_workspace=ws-cookie",
          },
        }),
      ),
    ).toBe("ws-verified");
    expect(
      extractSpacesWorkspaceId(req({ headers: { "x-workspace-id": "ws-header", cookie: "xyne_last_workspace=ws-cookie" } })),
    ).toBe("ws-header");
    expect(extractSpacesWorkspaceId(req({ headers: { cookie: "xyne_last_workspace=ws-cookie" } }))).toBe("ws-cookie");
    expect(extractSpacesWorkspaceId(req({}))).toBeUndefined();
  });

  it("walks the user-token precedence from body through to the legacy cookie", () => {
    expect(
      extractSpacesUserToken(req({ body: { userToken: "from-body" }, headers: { authorization: "Bearer from-header" } })),
    ).toBe("from-body");
    expect(extractSpacesUserToken(req({ headers: { authorization: "Bearer from-header" } }))).toBe("from-header");
    expect(
      extractSpacesUserToken(req({ headers: { cookie: `xyne_last_workspace=ws-1; xyne_ws_ws-1_token=${jwt("ws")}` } })),
    ).toBe(jwt("ws"));
    expect(extractSpacesUserToken(req({ headers: { cookie: `google_access_token=${jwt("legacy")}` } }))).toBe(jwt("legacy"));
    expect(extractSpacesUserToken(req({ headers: { cookie: "google_access_token=not-a-jwt" } }))).toBeUndefined();
  });
});

describe("spaces surface — resolveSpacesAuthFromRequest", () => {
  it("prefers the verified workspace header over the client header and cookie", async () => {
    const auth = await resolveSpacesAuthFromRequest(
      req({
        headers: {
          "x-spaces-workspace-id": "ws-verified",
          "x-workspace-id": "ws-header",
          cookie: `xyne_last_workspace=ws-cookie; xyne_ws_ws-verified_token=${jwt("v")}`,
        },
      }),
      "u-1",
    );
    expect(auth).toEqual({ token: jwt("v"), workspaceId: "ws-verified" });
  });

  it("uses the workspace-scoped cookie token only when it looks like a JWT", async () => {
    const good = await resolveSpacesAuthFromRequest(
      req({ headers: { cookie: `xyne_last_workspace=ws-1; xyne_ws_ws-1_token=${jwt("ws")}` } }),
      "u-1",
    );
    expect(good).toMatchObject({ token: jwt("ws"), workspaceId: "ws-1" });

    const bad = await resolveSpacesAuthFromRequest(
      req({ headers: { cookie: "xyne_last_workspace=ws-1; xyne_ws_ws-1_token=opaque" } }),
      "u-1",
    );
    expect(bad).toBeUndefined();
  });

  it("falls back to the legacy google_access_token cookie", async () => {
    const auth = await resolveSpacesAuthFromRequest(
      req({ headers: { cookie: `xyne_last_workspace=ws-1; google_access_token=${jwt("legacy")}` } }),
      "u-1",
    );
    expect(auth).toMatchObject({ token: jwt("legacy"), workspaceId: "ws-1" });
  });

  it("falls back to the Authorization bearer when no cookie carries a token", async () => {
    const auth = await resolveSpacesAuthFromRequest(
      req({ headers: { authorization: "Bearer raw-token", "x-workspace-id": "ws-2" } }),
      "u-1",
    );
    expect(auth).toEqual({ token: "raw-token", workspaceId: "ws-2" });
  });

  it("returns undefined when neither a token nor a session id is present", async () => {
    expect(await resolveSpacesAuthFromRequest(req({ headers: { "x-workspace-id": "ws-2" } }), "u-1")).toBeUndefined();
  });

  it("accepts user_session_id as the session and resolves the workspace from the user row", async () => {
    state.workspaceForUser = "ws-from-row";
    const auth = await resolveSpacesAuthFromRequest(req({ headers: { cookie: "user_session_id=sess-9" } }), "u-1");
    expect(auth).toEqual({ sessionId: "sess-9", workspaceId: "ws-from-row" });
  });
});

describe("actor capabilities — derived centrally, never caller-supplied", () => {
  // The whole point of the model: a call site picks a `kind` and gets exactly
  // the privileges that kind needs. Pinning the matrix here means widening a
  // grant has to be a deliberate edit to this table.
  const matrix: Array<
    [string, { runShaping: boolean; bodyTrust: boolean; skip: boolean; fields: string[]; eventTypes: string[]; triggers: string[] }]
  > = [
    // No eventType for the chat surfaces: neither sends one, and withholding it
    // is what stops a chat body claiming "automation" and the ownership skip.
    ["user", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: [...PRIVILEGED_BODY_FIELDS, "agentConfig", "providerConfigs"],
      eventTypes: [],
      triggers: [],
    }],
    // scheduled_job is in the list because run-recovery requeues a scheduled
    // run through this actor, replaying the eventType from the stored payload.
    ["retry", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["recordingRefs", "callbackUrl", "progressUrl", "eventType"],
      eventTypes: ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE", "automation", "scheduled_job"],
      triggers: [],
    }],
    // bodyTrust WITHOUT the ownership skip — the point of splitting them.
    ["automation", {
      runShaping: true, bodyTrust: true, skip: false,
      fields: ["callbackUrl", "progressUrl", "eventType", "agentConfig", "providerConfigs"],
      eventTypes: ["automation"],
      triggers: [],
    }],
    ["continuation", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl", "eventType"],
      eventTypes: ["APP_MENTIONED"],
      triggers: [],
    }],
    // Its own kind so "artifact_app" — the value that strips create-app and
    // schedule-task in the runtime — is reachable by nothing else.
    ["artifactApp", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl", "eventType", "agentConfig", "providerConfigs"],
      eventTypes: ["artifact_app"],
      triggers: [],
    }],
    // The signed-webhook mention path. The skip is equivalence with the call
    // site it replaced, which passed no authenticated user at all.
    ["spacesMention", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["recordingRefs", "skills", "callbackUrl", "progressUrl", "eventType", "agentConfig", "providerConfigs"],
      eventTypes: ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE"],
      triggers: [],
    }],
    // No eventType: none of the four card sites sends one, and that absence is
    // what keeps ask-user-question withheld. Granting it would change behaviour.
    ["flowCard", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl"],
      eventTypes: [],
      triggers: [],
    }],
    // The one card path that does send an eventType, and the only one whose run
    // belongs to the clicker rather than a card-baked target.
    ["agentCall", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl", "eventType"],
      eventTypes: ["APP_MENTIONED"],
      triggers: [],
    }],
    // Separate from retry even though that arm also allows scheduled_job: this is
    // a job row firing fresh, and it never sends recordingRefs.
    ["scheduledJob", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl", "eventType", "agentConfig", "providerConfigs"],
      eventTypes: ["scheduled_job"],
      triggers: [],
    }],
    // Narrower than both scheduledJob and retry: no agentConfig, no
    // providerConfigs, no recordingRefs, and one permitted event value.
    ["providerRetry", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl", "eventType"],
      eventTypes: ["automation"],
      triggers: [],
    }],
    // The narrowest actor of all: a result callback, nothing else. Also the only
    // one that does NOT skip the ownership backstop — it sends no conversation,
    // so the check is unreachable rather than waived.
    ["agentTrigger", {
      runShaping: true, bodyTrust: true, skip: false,
      fields: ["callbackUrl"],
      eventTypes: [],
      triggers: [],
    }],
    // Its own arm because its identity is replayed from a row two persisted hops
    // from the request — it must not borrow a chat surface's wider grants.
    ["experimentRun", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl", "eventType"],
      eventTypes: ["APP_MENTIONED"],
      triggers: [],
    }],
    // flowCard's identity model plus the two server-derived config fields. Its
    // own arm precisely so flowCard's four other sites don't inherit those.
    ["aiCardContinuation", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["callbackUrl", "progressUrl", "agentConfig", "providerConfigs"],
      eventTypes: [],
      triggers: [],
    }],
    // No callbackUrl or progressUrl at all — this path sends neither. skills is
    // granted to only one other actor, and "proactivity" to no other at all.
    ["proactivityDraft", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["skills", "eventType", "agentConfig", "providerConfigs"],
      eventTypes: ["proactivity"],
      triggers: [],
    }],
    // The broadest arm after "user", and the only one granted `awakening` —
    // which is a capability grant, not a description. See the dispatch arm.
    ["awakeningRun", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["awakening", "skills", "callbackUrl", "progressUrl", "eventType", "agentConfig", "providerConfigs"],
      eventTypes: ["awakening"],
      triggers: [],
    }],
    // The only two actors granted triggerSource. Their delivery blocks stay
    // mirrored: slack gets slackDelivery and not channelDelivery, and vice versa.
    ["slackMention", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["slackDelivery", "triggerSource", "eventType", "progressUrl", "agentConfig", "providerConfigs"],
      eventTypes: ["APP_MENTIONED", "DIRECT_MESSAGE"],
      triggers: ["slack"],
    }],
    ["channelRun", {
      runShaping: true, bodyTrust: true, skip: true,
      fields: ["channelDelivery", "triggerSource", "eventType", "progressUrl", "agentConfig", "providerConfigs"],
      eventTypes: ["APP_MENTIONED", "DIRECT_MESSAGE"],
      triggers: ["whatsapp", "whatsapp-cloud"],
    }],
  ];

  for (const [kind, expected] of matrix) {
    it(`${kind} gets exactly its documented capability set`, () => {
      const actor = ALL_ACTORS.find((a) => a.kind === kind);
      expect(actor, `no sample actor for kind "${kind}"`).toBeDefined();
      const caps = capabilitiesFor(actor!);
      expect(caps.runShaping).toBe(expected.runShaping);
      expect(caps.bodyTrust).toBe(expected.bodyTrust);
      expect(caps.skipOwnershipBackstop).toBe(expected.skip);
      expect([...caps.privilegedFields].sort()).toEqual([...expected.fields].sort());
      expect([...caps.eventTypes].sort()).toEqual([...expected.eventTypes].sort());
      expect([...caps.triggerSources].sort()).toEqual([...expected.triggers].sort());
    });
  }

  it("grants sessionToken to nobody, and triggerSource only to the two messaging surfaces", () => {
    // sessionToken is read by nothing: the shared layer mints its own and
    // forwards that, so no call site has a reason to send one.
    //
    // triggerSource is granted to exactly two actors. Earlier this said the
    // field "opens the Slack and messaging-channel gates by VALUE" — it does
    // not: those gates (start-run.ts:676,679) are `&& !isInternalS2SCaller`, so
    // they only REJECT non-S2S callers and cannot fire for any actor here. What
    // the value actually sets is the stored AgentRun.triggerSource column, and
    // it can never reach "automation"/"scheduled" — the SYSTEM_TRIGGERS values
    // that expose a run's task text — because those come from eventType alone.
    for (const actor of ALL_ACTORS) {
      expect(capabilitiesFor(actor).privilegedFields).not.toContain("sessionToken");
      const granted = capabilitiesFor(actor).privilegedFields.includes("triggerSource");
      expect(granted, `${actor.kind} triggerSource grant`).toBe(
        actor.kind === "slackMention" || actor.kind === "channelRun",
      );
    }
  });

  it("lets no actor claim a scheduled or automation event it isn't meant to", () => {
    // Both values make prepareRun skip the conversation-ownership check.
    expect(capabilitiesFor({ kind: "user", userId: "u", orgId: "o" }).eventTypes).toEqual([]);
    expect(capabilitiesFor({ kind: "continuation", userId: "u", orgId: "o", agentSlug: "a", parentSessionId: "p" }).eventTypes)
      .not.toContain("automation");
    expect(capabilitiesFor({ kind: "automation", userId: "u", orgId: "o", agentSlug: "a" }).eventTypes)
      .not.toContain("scheduled_job");
  });

  it("retry is not granted slack, channel, awakening or body skills", () => {
    const caps = capabilitiesFor({ kind: "retry", userId: "u", orgId: "o", conversationId: "c", agentSlug: "a" });
    for (const f of ["slackDelivery", "channelDelivery", "awakening", "skills"]) {
      expect(caps.privilegedFields).not.toContain(f);
    }
  });

  it("automation is not granted recordingRefs either — it never sends them", () => {
    const caps = capabilitiesFor({ kind: "automation", userId: "u", orgId: "o", agentSlug: "a" });
    expect(caps.privilegedFields).not.toContain("recordingRefs");
  });

  it("every field the boundary can refuse is covered by the user grant", () => {
    // user is the widest actor; if a new privileged field is added to the
    // list without being granted anywhere, this catches it.
    const caps = capabilitiesFor({ kind: "user", userId: "u", orgId: "o" });
    for (const f of PRIVILEGED_BODY_FIELDS) expect(caps.privilegedFields).toContain(f);
  });

  it("gates every trust-bearing field from the schema", () => {
    // Derived rather than retyped, so a field added to the schema's list starts
    // being refused by default instead of quietly passing the boundary.
    for (const f of TRUST_BEARING_FIELDS) expect(GATED_BODY_FIELDS).toContain(f);
    for (const f of PRIVILEGED_BODY_FIELDS) expect(GATED_BODY_FIELDS).toContain(f);
    // callbackUrl and progressUrl are in both lists — union, not concatenation.
    expect(GATED_BODY_FIELDS.filter((f) => f === "callbackUrl")).toHaveLength(1);
  });
});

describe("trust-bearing fields — refused by name unless the actor is granted them", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const dispatch = (actor: (typeof ALL_ACTORS)[number], body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor, agent, conversationId: "c-1", body: { task: "hi", ...body } });

  it("refuses triggerSource from every actor except the two messaging surfaces", async () => {
    // Only slackMention may say "slack", and only channelRun the channel keys.
    // Every other actor is refused the field outright, by name.
    for (const actor of ALL_ACTORS.filter((a) => a.kind !== "slackMention" && a.kind !== "channelRun")) {
      state.startRunInputs = [];
      const res = await dispatch(actor, { triggerSource: "slack" });
      expect(res, `${actor.kind} must be refused triggerSource`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain("triggerSource");
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses sessionToken from every actor", async () => {
    for (const actor of ALL_ACTORS) {
      state.startRunInputs = [];
      const res = await dispatch(actor, { sessionToken: "tok" });
      expect(res).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain("sessionToken");
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses agentConfig and providerConfigs from retry and continuation", async () => {
    for (const actor of ALL_ACTORS.filter((a) => a.kind === "retry" || a.kind === "continuation")) {
      for (const field of ["agentConfig", "providerConfigs"]) {
        state.startRunInputs = [];
        const res = await dispatch(actor, { [field]: {} });
        expect(res).toMatchObject({ ok: false, status: 400 });
        if (!res.ok) expect(res.error).toContain(field);
        expect(state.startRunInputs).toHaveLength(0);
      }
    }
  });

  it("gives the artifact-app actor exactly what its call site sends, and no more", async () => {
    const app = ALL_ACTORS.find((a) => a.kind === "artifactApp")!;
    // Sends: callbackUrl, progressUrl, eventType, agentConfig, providerConfigs.
    state.startRunInputs = [];
    const ok = await dispatchSpacesRun({
      actor: app,
      agent,
      conversationId: "c-1",
      body: {
        task: "hi",
        eventType: "artifact_app",
        callbackUrl: "http://auth.local/cb",
        progressUrl: "http://auth.local/pr",
        agentConfig: { x: 1 },
        providerConfigs: { claude: {} },
      },
    });
    expect(ok.ok).toBe(true);
    // Everything else it never sends stays refused.
    for (const field of ["recordingRefs", "slackDelivery", "channelDelivery", "awakening", "skills", "triggerSource", "sessionToken"]) {
      state.startRunInputs = [];
      const res = await dispatchSpacesRun({ actor: app, agent, conversationId: "c-1", body: { task: "hi", [field]: {} } });
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("allows agentConfig and providerConfigs for the chat surfaces and automation", async () => {
    for (const actor of ALL_ACTORS.filter((a) => a.kind === "user" || a.kind === "automation")) {
      state.startRunInputs = [];
      const res = await dispatch(actor, { agentConfig: { designSystem: "x" }, providerConfigs: { claude: {} } });
      expect(res.ok).toBe(true);
      expect(state.startRunInputs).toHaveLength(1);
    }
  });
});

describe("flow-card and agent-call actors — the narrowest grants in the model", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const card = ALL_ACTORS.find((a) => a.kind === "flowCard")!;
  const call = ALL_ACTORS.find((a) => a.kind === "agentCall")!;
  const send = (actor: (typeof ALL_ACTORS)[number], body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor, agent, conversationId: "c-1", body: { task: "hi", ...body } });

  it("accepts the two fields a card continuation actually sends", async () => {
    state.startRunInputs = [];
    const res = await send(card, {
      callbackUrl: "http://auth.local/cb",
      progressUrl: "http://auth.local/pr",
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("refuses eventType from a card continuation, even APP_MENTIONED", async () => {
    // These four sites send none. Withholding it preserves the runtime
    // withholding ask-user-question, which is today's behaviour.
    for (const value of ["APP_MENTIONED", "USER_MENTIONED", "automation", "artifact_app"]) {
      state.startRunInputs = [];
      const res = await send(card, { eventType: value });
      expect(res).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain("eventType");
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("lets the agent-call actor send APP_MENTIONED and nothing else", async () => {
    state.startRunInputs = [];
    expect((await send(call, { eventType: "APP_MENTIONED" })).ok).toBe(true);
    for (const value of ["USER_MENTIONED", "DIRECT_MESSAGE", "automation", "scheduled_job", "artifact_app"]) {
      state.startRunInputs = [];
      expect(await send(call, { eventType: value })).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses every other gated field from both", async () => {
    for (const actor of [card, call]) {
      for (const field of ["recordingRefs", "slackDelivery", "channelDelivery", "awakening", "skills",
                           "agentConfig", "providerConfigs", "triggerSource", "sessionToken"]) {
        state.startRunInputs = [];
        const res = await send(actor, { [field]: {} });
        expect(res).toMatchObject({ ok: false, status: 400 });
        if (!res.ok) expect(res.error).toContain(field);
        expect(state.startRunInputs).toHaveLength(0);
      }
    }
  });

  it("pins no org, so the run layer resolves it from the owner's record", async () => {
    // These call sites send no x-org-id today, so the agent lookup falls back to
    // resolved.orgId. Passing an explicit org would change a cross-org lookup.
    for (const actor of [card, call]) {
      state.startRunInputs = [];
      const res = await send(actor, { callbackUrl: "http://auth.local/cb" });
      expect(res.ok).toBe(true);
      expect(state.startRunInputs[0]).toMatchObject({ authenticatedUserId: "u" });
      expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
    }
  });
});

describe("scheduled-job actor — the scheduler firing a cron or one-shot job", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const job = ALL_ACTORS.find((a) => a.kind === "scheduledJob")!;
  const send = (body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor: job, agent, conversationId: "scheduled_c-1", body: { task: "hi", ...body } });

  it("accepts the five fields the worker sends", async () => {
    state.startRunInputs = [];
    const res = await send({
      eventType: "scheduled_job",
      callbackUrl: "http://auth.local/cb",
      progressUrl: "http://auth.local/pr",
      agentConfig: { x: 1 },
      providerConfigs: { claude: {} },
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("accepts only scheduled_job as the event type", async () => {
    for (const value of ["automation", "APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE", "artifact_app"]) {
      state.startRunInputs = [];
      const res = await send({ eventType: value });
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses the fields it never sends, including recordingRefs", async () => {
    // retry carries recordingRefs; this actor must not, which is one reason the
    // two are separate arms rather than one shared grant.
    for (const field of ["recordingRefs", "slackDelivery", "channelDelivery", "awakening",
                         "skills", "triggerSource", "sessionToken"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: {} });
      expect(res).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain(field);
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("pins no org, so the agent lookup resolves from the owner's record", async () => {
    state.startRunInputs = [];
    const res = await send({ callbackUrl: "http://auth.local/cb" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({ authenticatedUserId: "u" });
    expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
  });
});

describe("provider-retry actor — re-running a run after the model came back", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const retry = ALL_ACTORS.find((a) => a.kind === "providerRetry")!;
  const send = (body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor: retry, agent, conversationId: "c-1", body: { task: "hi", ...body } });

  it("accepts the three gated fields the worker sends", async () => {
    state.startRunInputs = [];
    const res = await send({
      eventType: "automation",
      callbackUrl: "http://auth.local/cb",
      progressUrl: "http://auth.local/pr",
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("accepts an interactive retry, which sends no event type at all", async () => {
    // The producer writes eventType only when the run forwards its result, so an
    // absent value is the normal interactive case and must not be refused.
    state.startRunInputs = [];
    const res = await send({ callbackUrl: "http://auth.local/cb", progressUrl: "http://auth.local/pr" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("accepts only automation as the event type", async () => {
    // scheduled_job is the one that matters: it reaches the same ownership skip,
    // and the value arrives from a stored row rather than a literal.
    for (const value of ["scheduled_job", "APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE", "artifact_app", ""]) {
      state.startRunInputs = [];
      const res = await send({ eventType: value });
      expect(res, `eventType "${value}" must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses an array event type, which a String() cast would have admitted", async () => {
    // String(["automation"]) === "automation". Array.includes compares strictly,
    // so this is refused today; the test exists to keep it refused if the
    // comparison is ever rewritten to coerce.
    state.startRunInputs = [];
    const res = await send({ eventType: ["automation"] });
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(state.startRunInputs).toHaveLength(0);
  });

  it("refuses every gated field the retry payload never carries", async () => {
    // agentConfig and providerConfigs separate this from scheduledJob;
    // recordingRefs separates it from retry.
    for (const field of ["recordingRefs", "slackDelivery", "channelDelivery", "awakening", "skills",
                         "agentConfig", "providerConfigs", "triggerSource", "sessionToken"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: {} });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain(field);
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("pins no org, so the agent lookup resolves from the owner's record", async () => {
    // The HTTP call this replaced sent no x-org-id, so passing the job row's org
    // would change which agent a cross-org lookup finds.
    state.startRunInputs = [];
    const res = await send({ callbackUrl: "http://auth.local/cb" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({ authenticatedUserId: "u" });
    expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
  });

  it("shapes the run as internal, which is what keeps the idempotency key the session id", async () => {
    state.startRunInputs = [];
    const res = await send({ eventType: "automation" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({ isInternalRun: true, skipOwnershipBackstop: true });
  });
});

describe("agent-trigger actor — one agent starting another via the MCP tool", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const trigger = ALL_ACTORS.find((a) => a.kind === "agentTrigger")!;
  // The real call site sends no conversationId in the body on purpose, so the
  // dispatch input carries "" and the body stays conversation-less.
  const send = (body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor: trigger, agent, conversationId: "", body: { task: "hi", ...body } });

  it("accepts the result callback, the only field it sends", async () => {
    state.startRunInputs = [];
    const res = await send({ callbackUrl: "http://auth.local/claw/api/v1/webhook/result" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("refuses every other gated field", async () => {
    for (const field of ["progressUrl", "eventType", "agentConfig", "providerConfigs", "recordingRefs",
                         "slackDelivery", "channelDelivery", "awakening", "skills",
                         "triggerSource", "sessionToken"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "x" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain(field);
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("accepts no event type at all, including the ones that waive ownership checks", async () => {
    for (const value of ["automation", "scheduled_job", "APP_MENTIONED", "USER_MENTIONED",
                         "DIRECT_MESSAGE", "artifact_app"]) {
      state.startRunInputs = [];
      const res = await send({ eventType: value });
      expect(res, `eventType "${value}" must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("keeps the ownership backstop armed rather than skipping it", async () => {
    // Unreachable today (no conversation is sent), so this pins the intent: if a
    // conversation id ever reaches this actor, the check runs.
    state.startRunInputs = [];
    const res = await send({ callbackUrl: "http://auth.local/claw/api/v1/webhook/result" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({ skipOwnershipBackstop: false, isInternalRun: true });
  });

  it("passes the session's user as the authenticated identity and pins no org", async () => {
    // The route takes userId from the verified HMAC session token; the org must
    // keep resolving from that user's record, not from the target agent's row.
    state.startRunInputs = [];
    const res = await send({ callbackUrl: "http://auth.local/claw/api/v1/webhook/result" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({ authenticatedUserId: "u" });
    expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
  });

  it("refuses a body that tries to carry its own identity", async () => {
    for (const field of ["userId", "orgId", "senderId", "spacesUserId"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "someone-else" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });
});

describe("experiment-run actor — an epoch or checker run from a loop sequence", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const exp = ALL_ACTORS.find((a) => a.kind === "experimentRun")!;
  const send = (body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor: exp, agent, conversationId: "c-1", body: { task: "hi", ...body } });

  it("accepts the three fields the dispatch payload carries", async () => {
    state.startRunInputs = [];
    const res = await send({
      eventType: "APP_MENTIONED",
      callbackUrl: "http://auth.local/claw/api/v1/webhook/result",
      progressUrl: "http://auth.local/claw/api/v1/webhook/progress",
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("accepts only APP_MENTIONED as the event type", async () => {
    // automation and scheduled_job matter most: both reach the ownership skip
    // through prepareRun's own event check, independently of this actor's flag.
    for (const value of ["automation", "scheduled_job", "USER_MENTIONED", "DIRECT_MESSAGE", "artifact_app", ""]) {
      state.startRunInputs = [];
      const res = await send({ eventType: value });
      expect(res, `eventType "${value}" must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses every gated field neither the epoch nor the checker sends", async () => {
    for (const field of ["agentConfig", "providerConfigs", "skills", "recordingRefs",
                         "slackDelivery", "channelDelivery", "awakening",
                         "triggerSource", "sessionToken"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "x" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain(field);
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses triggerSource in particular, which belongs to the session context", async () => {
    // The dispatch payload never carried it; the chat channel's triggerSource
    // lives on the SessionContext written after dispatch. Granting it here would
    // also open prepareRun's Slack and messaging-channel gates by value.
    state.startRunInputs = [];
    const res = await send({ triggerSource: "whatsapp" });
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(state.startRunInputs).toHaveLength(0);
  });

  it("skips the ownership backstop, matching the S2S call it replaced", async () => {
    // Equivalence, not a new grant: the service assertion made
    // isInternalS2SCaller true, which skipOwnershipBackstop defaulted to — and
    // this payload does send a conversationId, so the flag is what decides it.
    state.startRunInputs = [];
    const res = await send({ eventType: "APP_MENTIONED", conversationId: "c-1" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({ skipOwnershipBackstop: true, isInternalRun: true });
  });

  it("takes identity from the run row and pins no org", async () => {
    state.startRunInputs = [];
    const res = await send({ callbackUrl: "http://auth.local/claw/api/v1/webhook/result" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({ authenticatedUserId: "u" });
    expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
  });

  it("refuses a body that carries its own identity", async () => {
    for (const field of ["userId", "orgId", "senderId"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "someone-else" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });
});

describe("ai-card-continuation actor — a Xyne AI card continuing its task", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const card = ALL_ACTORS.find((a) => a.kind === "aiCardContinuation")!;
  const send = (body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor: card, agent, conversationId: "chat-1", body: { task: "hi", ...body } });

  it("accepts exactly the four fields the continuation sends", async () => {
    state.startRunInputs = [];
    const res = await send({
      callbackUrl: "http://auth.local/claw/api/v1/internal/agent-chat/a/chat/c/callback",
      progressUrl: "http://auth.local/claw/api/v1/internal/agent-chat/a/chat/c/progress",
      agentConfig: { tools: ["x"] },
      providerConfigs: { claude: {} },
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("accepts no event type at all", async () => {
    // The absence is load-bearing: the runtime withholds ask-user-question
    // without one, so granting any value would change what the agent can do.
    for (const value of ["APP_MENTIONED", "automation", "scheduled_job", "artifact_app", "chat", ""]) {
      state.startRunInputs = [];
      const res = await send({ eventType: value });
      expect(res, `eventType "${value}" must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses triggerSource, skills and recordingRefs", async () => {
    // triggerSource "chat" is real for this path, but it belongs on the AgentRun
    // row the caller writes — in the run body it would open prepareRun's Slack
    // and messaging-channel gates by value.
    for (const field of ["triggerSource", "skills", "recordingRefs",
                         "slackDelivery", "channelDelivery", "awakening", "sessionToken"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "x" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain(field);
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("is the only card actor allowed the two config fields", async () => {
    // The whole reason this is a separate arm: flowCard and agentCall must not
    // inherit agentConfig/providerConfigs by having them added to a shared one.
    for (const kind of ["flowCard", "agentCall"] as const) {
      const other = ALL_ACTORS.find((a) => a.kind === kind)!;
      for (const field of ["agentConfig", "providerConfigs"]) {
        expect(capabilitiesFor(other).privilegedFields, `${kind} must not get ${field}`).not.toContain(field);
      }
    }
    for (const field of ["agentConfig", "providerConfigs"]) {
      expect(capabilitiesFor(card).privilegedFields).toContain(field);
    }
  });

  it("shapes the run as internal and trusted, which the idempotency key depends on", async () => {
    // runShaping false would make prepareRun mint a random idempotencyKey and
    // silently drop the card's own; bodyTrust false would reject its internal
    // callback origin outright.
    state.startRunInputs = [];
    const res = await send({ idempotencyKey: "write_continue_abc" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({
      isInternalRun: true,
      isInternalS2SCaller: true,
      skipOwnershipBackstop: true,
      authenticatedUserId: "u",
    });
    expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
  });

  it("refuses a body that carries its own identity", async () => {
    for (const field of ["userId", "orgId", "senderId"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "someone-else" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });
});

describe("proactivity-draft actor — an unprompted run as the agent's own bot", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const sweep = ALL_ACTORS.find((a) => a.kind === "proactivityDraft")!;
  const send = (body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor: sweep, agent, conversationId: "proactivity_ep-1_a", body: { task: "hi", ...body } });

  it("accepts exactly the four fields the sweep sends", async () => {
    state.startRunInputs = [];
    const res = await send({
      eventType: "proactivity",
      skills: [{ name: "proactive", content: "..." }],
      agentConfig: { allowWriteInReadOnlyJob: false },
      providerConfigs: { claude: {} },
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("accepts only proactivity as the event type", async () => {
    // It must not be able to pose as a mention, nor claim the values that waive
    // the conversation-ownership check.
    for (const value of ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE",
                         "automation", "scheduled_job", "artifact_app", "chat", ""]) {
      state.startRunInputs = [];
      const res = await send({ eventType: value });
      expect(res, `eventType "${value}" must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("is the ONLY actor that may claim the proactivity event type", async () => {
    // The runtime reads this value to force its read-only-job path, so letting
    // any other actor claim it would hand an unprompted-run privilege to a
    // surface that has a human behind it.
    for (const actor of ALL_ACTORS) {
      const allowed = capabilitiesFor(actor).eventTypes.includes("proactivity");
      expect(allowed, `${actor.kind} must not allow "proactivity"`).toBe(actor.kind === "proactivityDraft");
    }
    // And end to end through the boundary, not just the capability table.
    for (const actor of ALL_ACTORS.filter((a) => a.kind !== "proactivityDraft")) {
      state.startRunInputs = [];
      const res = await dispatchSpacesRun({
        actor, agent, conversationId: "c-1", body: { task: "hi", eventType: "proactivity" },
      });
      expect(res, `${actor.kind} must be refused "proactivity"`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("refuses the callback urls, recordingRefs, triggerSource and sessionToken", async () => {
    // It sends no callbackUrl or progressUrl at all: the draft goes back through
    // the SessionContext's resultForwardUrl, written after dispatch.
    for (const field of ["callbackUrl", "progressUrl", "recordingRefs",
                         "triggerSource", "sessionToken", "slackDelivery", "channelDelivery", "awakening"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "x" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain(field);
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("shapes the run internal and trusted, which the skills grant depends on", async () => {
    // bodyTrust false would make prepareRun drop the proactivity skill silently
    // rather than refuse the run, so this is pinned rather than inferred.
    state.startRunInputs = [];
    const res = await send({ eventType: "proactivity", skills: [{ name: "proactive", content: "..." }] });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({
      isInternalRun: true,
      isInternalS2SCaller: true,
      skipOwnershipBackstop: true,
      authenticatedUserId: "u",
    });
    expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
  });

  it("refuses a body that carries its own identity", async () => {
    for (const field of ["userId", "orgId", "senderId", "spacesUserId"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "someone-else" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });
});

describe("awakening-run actor — an unattended heartbeat or reflex window", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const awaken = ALL_ACTORS.find((a) => a.kind === "awakeningRun")!;
  const send = (body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor: awaken, agent, conversationId: "awaken_a_1", body: { task: "hi", ...body } });

  it("accepts exactly the seven fields the dispatcher sends", async () => {
    state.startRunInputs = [];
    const res = await send({
      awakening: { kind: "heartbeat", writePolicy: "observe", shadow: false },
      skills: [{ name: "xyne-heartbeat", content: "..." }],
      callbackUrl: "http://auth.local/claw/api/v1/awakening/k/result",
      progressUrl: "http://auth.local/claw/api/v1/webhook/progress",
      eventType: "awakening",
      agentConfig: { toolPermissions: {} },
      providerConfigs: { claude: {} },
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("accepts only awakening as the event type", async () => {
    // "proactivity" is called out because that actor is this one's opposite:
    // read-only by construction versus granted the bot's voice.
    for (const value of ["proactivity", "APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE",
                         "automation", "scheduled_job", "artifact_app", "heartbeat", "reflex", ""]) {
      state.startRunInputs = [];
      const res = await send({ eventType: value });
      expect(res, `eventType "${value}" must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("is the only purpose-built actor granted the awakening field — plus the legacy user grant", async () => {
    // Its presence alone makes prepareRun write the automation SessionContext
    // and inject apps-send-message, so this is the sharpest isolation in the
    // matrix. Checked on the capability table AND through the boundary.
    //
    // "user" also carries it, through the ...PRIVILEGED_BODY_FIELDS spread — a
    // latent over-grant, not something any chat call site uses (those bodies are
    // built explicitly; there is no ...req.body spread). Pinned here so that
    // narrowing "user" has to be a deliberate edit rather than a silent one.
    for (const actor of ALL_ACTORS) {
      const granted = capabilitiesFor(actor).privilegedFields.includes("awakening");
      expect(granted, `${actor.kind} must not be granted "awakening"`).toBe(
        actor.kind === "awakeningRun" || actor.kind === "user",
      );
    }
    for (const actor of ALL_ACTORS.filter((a) => a.kind !== "awakeningRun" && a.kind !== "user")) {
      state.startRunInputs = [];
      const res = await dispatchSpacesRun({
        actor, agent, conversationId: "c-1", body: { task: "hi", awakening: { kind: "reflex" } },
      });
      expect(res, `${actor.kind} must be refused the awakening field`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("is the ONLY actor that may claim the awakening event type", async () => {
    for (const actor of ALL_ACTORS) {
      const allowed = capabilitiesFor(actor).eventTypes.includes("awakening");
      expect(allowed, `${actor.kind} must not allow "awakening"`).toBe(actor.kind === "awakeningRun");
    }
    for (const actor of ALL_ACTORS.filter((a) => a.kind !== "awakeningRun")) {
      state.startRunInputs = [];
      const res = await dispatchSpacesRun({
        actor, agent, conversationId: "c-1", body: { task: "hi", eventType: "awakening" },
      });
      expect(res, `${actor.kind} must be refused "awakening"`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("keeps awakening and proactivity strictly apart in both directions", async () => {
    const sweep = ALL_ACTORS.find((a) => a.kind === "proactivityDraft")!;
    // proactivityDraft cannot send the awakening block...
    state.startRunInputs = [];
    const a = await dispatchSpacesRun({
      actor: sweep, agent, conversationId: "c-1", body: { task: "hi", awakening: { kind: "reflex" } },
    });
    expect(a).toMatchObject({ ok: false, status: 400 });
    if (!a.ok) expect(a.error).toContain("awakening");
    // ...nor claim the awakening event, and awakeningRun cannot claim proactivity.
    const b = await dispatchSpacesRun({
      actor: sweep, agent, conversationId: "c-1", body: { task: "hi", eventType: "awakening" },
    });
    expect(b).toMatchObject({ ok: false, status: 400 });
    const c = await send({ eventType: "proactivity" });
    expect(c).toMatchObject({ ok: false, status: 400 });
    expect(state.startRunInputs).toHaveLength(0);
  });

  it("refuses recordingRefs, the delivery blocks, triggerSource and sessionToken", async () => {
    for (const field of ["recordingRefs", "slackDelivery", "channelDelivery", "triggerSource", "sessionToken"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "x" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain(field);
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("pins all three flags, each of which is load-bearing here", async () => {
    // bodyTrust gates the awakening block itself, runShaping preserves the
    // dispatcher's own idempotencyKey, and the skip decides the backstop because
    // a conversationId is sent.
    state.startRunInputs = [];
    const res = await send({ awakening: { kind: "reflex" }, eventType: "awakening", idempotencyKey: "awaken_a_1" });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({
      isInternalRun: true,
      isInternalS2SCaller: true,
      skipOwnershipBackstop: true,
      authenticatedUserId: "u",
    });
    expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
  });

  it("refuses a body that carries its own identity", async () => {
    for (const field of ["userId", "orgId", "senderId", "spacesUserId"]) {
      state.startRunInputs = [];
      const res = await send({ [field]: "someone-else" });
      expect(res, `${field} must be refused`).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });
});

describe("triggerSource value allowlist — the two messaging surfaces", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const slack = ALL_ACTORS.find((a) => a.kind === "slackMention")!;
  const channel = ALL_ACTORS.find((a) => a.kind === "channelRun")!;
  const send = (actor: typeof slack | typeof channel, body: Record<string, unknown>) =>
    dispatchSpacesRun({ actor, agent, conversationId: "c-1", body: { task: "hi", ...body } });

  it("accepts each surface's own trigger value", async () => {
    for (const [actor, value] of [[slack, "slack"], [channel, "whatsapp"], [channel, "whatsapp-cloud"]] as const) {
      state.startRunInputs = [];
      const res = await send(actor, { triggerSource: value, eventType: "APP_MENTIONED" });
      expect(res.ok, `${actor.kind} must accept "${value}"`).toBe(true);
      expect(state.startRunInputs).toHaveLength(1);
    }
  });

  it("refuses a value the actor is not granted, including the other surface's", async () => {
    // The cross-surface pair is the point: a Slack run must not be able to stamp
    // itself as WhatsApp, or vice versa, because the stored column is what the
    // stats, fleet view and diagnostics attribute the run by.
    const cases = [
      [slack, "whatsapp"], [slack, "whatsapp-cloud"], [slack, "spaces"], [slack, "automation"], [slack, "scheduled"],
      [channel, "slack"], [channel, "spaces"], [channel, "automation"], [channel, "scheduled"], [channel, "whatsapp-x"],
    ] as const;
    for (const [actor, value] of cases) {
      state.startRunInputs = [];
      const res = await send(actor, { triggerSource: value });
      expect(res, `${actor.kind} must refuse "${value}"`).toMatchObject({ ok: false, status: 400 });
      if (!res.ok) expect(res.error).toContain("triggerSource");
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("does not let a non-string trigger value coerce through", async () => {
    // Array.includes compares strictly, so this is refused today; the test keeps
    // it refused if the comparison is ever rewritten to coerce.
    state.startRunInputs = [];
    const res = await send(slack, { triggerSource: ["slack"] });
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(state.startRunInputs).toHaveLength(0);
  });

  it("keeps the two delivery blocks mirrored, so neither can use the other's transport", async () => {
    // Granting triggerSource must not grant either delivery block; they stay
    // gated by name, and each surface gets only its own.
    state.startRunInputs = [];
    expect(await send(slack, { slackDelivery: { teamId: "T1" } })).toMatchObject({ ok: true });
    expect(await send(channel, { channelDelivery: { channel: "whatsapp" } })).toMatchObject({ ok: true });
    const slackGetsChannel = await send(slack, { channelDelivery: { channel: "whatsapp" } });
    expect(slackGetsChannel).toMatchObject({ ok: false, status: 400 });
    if (!slackGetsChannel.ok) expect(slackGetsChannel.error).toContain("channelDelivery");
    const channelGetsSlack = await send(channel, { slackDelivery: { teamId: "T1" } });
    expect(channelGetsSlack).toMatchObject({ ok: false, status: 400 });
    if (!channelGetsSlack.ok) expect(channelGetsSlack.error).toContain("slackDelivery");
  });

  it("refuses the fields neither surface sends", async () => {
    for (const actor of [slack, channel]) {
      for (const field of ["callbackUrl", "recordingRefs", "awakening", "skills", "sessionToken"]) {
        state.startRunInputs = [];
        const res = await send(actor, { [field]: "x" });
        expect(res, `${actor.kind} must refuse ${field}`).toMatchObject({ ok: false, status: 400 });
        expect(state.startRunInputs).toHaveLength(0);
      }
    }
  });

  it("accepts only the two mention event types, and pins the trust flags", async () => {
    for (const actor of [slack, channel]) {
      for (const bad of ["USER_MENTIONED", "automation", "scheduled_job", "proactivity", "awakening"]) {
        state.startRunInputs = [];
        const res = await send(actor, { eventType: bad });
        expect(res, `${actor.kind} must refuse eventType ${bad}`).toMatchObject({ ok: false, status: 400 });
      }
      state.startRunInputs = [];
      const ok = await send(actor, { eventType: "DIRECT_MESSAGE" });
      expect(ok.ok).toBe(true);
      expect(state.startRunInputs[0]).toMatchObject({
        isInternalRun: true,
        isInternalS2SCaller: true,
        skipOwnershipBackstop: true,
        authenticatedUserId: "u",
      });
      expect((state.startRunInputs[0] as { headerOrgId?: unknown }).headerOrgId).toBeUndefined();
    }
  });
});

describe("the boundary refuses body-supplied identity from every actor", () => {
  const agent = { slug: "pokemon-dex", config: null };

  it("rejects userId and orgId whoever sends them", async () => {
    // The mention path is the reason this matters most: before the migration it
    // passed NO authenticated user and identity travelled in the body.
    for (const actor of ALL_ACTORS) {
      for (const field of ["userId", "orgId"]) {
        state.startRunInputs = [];
        const res = await dispatchSpacesRun({
          actor, agent, conversationId: "c-1", body: { task: "hi", [field]: "victim" },
        });
        expect(res).toMatchObject({ ok: false, status: 400 });
        if (!res.ok) expect(res.error).toContain(field);
        expect(state.startRunInputs).toHaveLength(0);
      }
    }
  });

  it("carries the run owner and the verified sender separately for a mention", () => {
    // Two different people on a twin run: the owner is the mentioned user, the
    // sender is who the event token named. The boundary must not conflate them.
    const caps = capabilitiesFor({
      kind: "spacesMention", userId: "owner-1", orgId: "o",
      agentSlug: "digital-twin", verifiedSenderId: "sender-1",
    });
    expect(caps.bodyTrust).toBe(true);
    expect(caps.skipOwnershipBackstop).toBe(true);
  });

  it("passes the run owner as the authenticated user, not the sender", async () => {
    state.startRunInputs = [];
    const res = await dispatchSpacesRun({
      actor: {
        kind: "spacesMention", userId: "owner-1", orgId: "org-9",
        agentSlug: "digital-twin", verifiedSenderId: "sender-1",
      },
      agent, conversationId: "c-1", body: { task: "hi", eventType: "USER_MENTIONED" },
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({
      authenticatedUserId: "owner-1",
      headerOrgId: "org-9",
    });
  });
});

describe("eventType — the value is checked, not just the field name", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const dispatch = (actor: (typeof ALL_ACTORS)[number], eventType: unknown) =>
    dispatchSpacesRun({ actor, agent, conversationId: "c-1", body: { task: "hi", eventType } });

  it("refuses eventType outright from a chat surface", async () => {
    // The escalation this closes: "automation" would make prepareRun skip the
    // conversation-ownership check, and a chat body must never claim it.
    const res = await dispatch(ALL_ACTORS[0]!, "automation");
    expect(res).toMatchObject({ ok: false, status: 400 });
    if (!res.ok) expect(res.error).toContain("eventType");
    expect(state.startRunInputs).toHaveLength(0);
  });

  it("accepts every event type a queued row can legitimately replay", async () => {
    const retry = ALL_ACTORS[1]!;
    // scheduled_job included deliberately: run-recovery requeues a scheduled
    // run through this actor, replaying the eventType from the stored payload.
    for (const value of ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE", "automation", "scheduled_job"]) {
      state.startRunInputs = [];
      expect((await dispatch(retry, value)).ok).toBe(true);
    }
  });

  it("refuses a value no enqueue path produces", async () => {
    for (const value of ["AGENT_SHARED", "REQUEST_CREATED", "mention", "", "awakening"]) {
      state.startRunInputs = [];
      const res = await dispatch(ALL_ACTORS[1]!, value);
      expect(res).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("pins automation to its own event type and nothing else", async () => {
    const automation = ALL_ACTORS[2]!;
    expect((await dispatch(automation, "automation")).ok).toBe(true);
    for (const value of ["scheduled_job", "APP_MENTIONED", "USER_MENTIONED"]) {
      state.startRunInputs = [];
      expect(await dispatch(automation, value)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("pins a continuation to the mention event its call sites send", async () => {
    const continuation = ALL_ACTORS[3]!;
    expect((await dispatch(continuation, "APP_MENTIONED")).ok).toBe(true);
    for (const value of ["automation", "scheduled_job", "DIRECT_MESSAGE"]) {
      state.startRunInputs = [];
      expect(await dispatch(continuation, value)).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("lets only the artifact-app actor claim artifact_app", async () => {
    // That value makes the runtime strip create-app and schedule-task, so an app
    // cannot build another app or arm a cron. Nothing else may assert it, and the
    // artifact-app actor may assert nothing else.
    for (const actor of ALL_ACTORS) {
      state.startRunInputs = [];
      const res = await dispatch(actor, "artifact_app");
      if (actor.kind === "artifactApp") {
        expect(res.ok).toBe(true);
      } else {
        expect(res).toMatchObject({ ok: false, status: 400 });
        expect(state.startRunInputs).toHaveLength(0);
      }
    }
  });

  it("pins the artifact-app actor to artifact_app and nothing else", async () => {
    const app = ALL_ACTORS.find((a) => a.kind === "artifactApp")!;
    for (const value of ["automation", "scheduled_job", "APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE"]) {
      state.startRunInputs = [];
      expect(await dispatch(app, value)).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("lets the mention actor claim only the three mention events", async () => {
    const mention = ALL_ACTORS.find((a) => a.kind === "spacesMention")!;
    for (const value of ["APP_MENTIONED", "USER_MENTIONED", "DIRECT_MESSAGE"]) {
      state.startRunInputs = [];
      expect((await dispatch(mention, value)).ok).toBe(true);
    }
    for (const value of ["automation", "scheduled_job", "artifact_app"]) {
      state.startRunInputs = [];
      expect(await dispatch(mention, value)).toMatchObject({ ok: false, status: 400 });
      expect(state.startRunInputs).toHaveLength(0);
    }
  });

  it("leaves a body with no eventType alone", async () => {
    const res = await dispatchSpacesRun({
      actor: ALL_ACTORS[3]!,
      agent,
      conversationId: "c-1",
      body: { task: "hi", callbackUrl: "http://auth.local/cb" },
    });
    expect(res.ok).toBe(true);
  });

  it("refuses a non-string eventType rather than coercing it past the check", async () => {
    for (const value of [{ kind: "automation" }, ["automation"], 7, true]) {
      state.startRunInputs = [];
      expect(await dispatch(ALL_ACTORS[1]!, value)).toMatchObject({ ok: false, status: 400 });
    }
  });
});

describe("dispatch boundary — the narrow grant is enforced, not just declared", () => {
  const agent = { slug: "pokemon-dex", config: null };

  it("refuses a privileged field the actor is not granted", async () => {
    const res = await dispatchSpacesRun({
      actor: { kind: "automation", userId: "u", orgId: "o", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi", slackDelivery: { channel: "C1" } },
    });
    expect(res).toMatchObject({ ok: false, status: 400 });
    if (res.ok) return;
    expect(res.error).toContain("slackDelivery");
    expect(state.startRunInputs).toHaveLength(0);
  });

  it("names every overreaching field, not just the first", async () => {
    const res = await dispatchSpacesRun({
      actor: { kind: "automation", userId: "u", orgId: "o", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi", slackDelivery: {}, awakening: {}, skills: [] },
    });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    for (const f of ["slackDelivery", "awakening", "skills"]) expect(res.error).toContain(f);
  });

  it("allows the fields the actor IS granted", async () => {
    const res = await dispatchSpacesRun({
      actor: { kind: "retry", userId: "u", orgId: "o", conversationId: "c-1", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi", recordingRefs: [], callbackUrl: "http://auth.local/cb", progressUrl: "http://auth.local/pr" },
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs).toHaveLength(1);
  });

  it("automation reaches the shared layer with bodyTrust but no ownership skip", async () => {
    await dispatchSpacesRun({
      actor: { kind: "automation", userId: "u", orgId: "o", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi", eventType: "automation" },
    });
    expect(state.startRunInputs[0]).toMatchObject({
      isInternalS2SCaller: true,
      skipOwnershipBackstop: false,
    });
  });

  it("retry carries its compatibility skip explicitly", async () => {
    await dispatchSpacesRun({
      actor: { kind: "retry", userId: "u", orgId: "o", conversationId: "c-1", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi" },
    });
    expect(state.startRunInputs[0]).toMatchObject({ skipOwnershipBackstop: true });
  });

  it("derives the shared-layer flags from the actor, never from the caller", async () => {
    await dispatchSpacesRun({
      actor: { kind: "automation", userId: "u", orgId: "o", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi" },
    });
    expect(state.startRunInputs[0]).toMatchObject({
      isInternalRun: true,
      isInternalS2SCaller: true,
      authenticatedUserId: "u",
      headerOrgId: "o",
    });
  });

  it("passes eventType through untouched so automation keeps its own backstop skip", async () => {
    await dispatchSpacesRun({
      actor: { kind: "automation", userId: "u", orgId: "o", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi", eventType: "automation" },
    });
    expect((state.startRunInputs[0] as { body: Record<string, unknown> }).body["eventType"]).toBe("automation");
  });

  it("still strips identity fields from the body for every actor kind", async () => {
    await dispatchSpacesRun({
      actor: { kind: "retry", userId: "u", orgId: "o", conversationId: "c-1", agentSlug: "pokemon-dex" },
      agent,
      conversationId: "c-1",
      body: { task: "hi" },
    });
    const body = (state.startRunInputs[0] as { body: Record<string, unknown> }).body;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });
});

describe("continuation actor — follow-on runs from a completed run's result", () => {
  const agent = { slug: "pokemon-dex", config: null };
  const actor = {
    kind: "continuation" as const,
    userId: "u",
    orgId: "o",
    agentSlug: "pokemon-dex",
    parentSessionId: "parent-1",
  };

  it("is granted only the callback and progress URLs", () => {
    const caps = capabilitiesFor(actor);
    expect([...caps.privilegedFields].sort()).toEqual(["callbackUrl", "eventType", "progressUrl"]);
    for (const f of ["recordingRefs", "slackDelivery", "channelDelivery", "awakening", "skills", "agentConfig", "providerConfigs", "triggerSource", "sessionToken"]) {
      expect(caps.privilegedFields).not.toContain(f);
    }
  });

  it("refuses a privileged field it is not granted", async () => {
    const res = await dispatchSpacesRun({
      actor,
      agent,
      conversationId: "c-1",
      body: { task: "hi", channelDelivery: { chatId: "x" } },
    });
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(state.startRunInputs).toHaveLength(0);
  });

  it("dispatches with the callback and progress URLs it does need", async () => {
    const res = await dispatchSpacesRun({
      actor,
      agent,
      conversationId: "c-1",
      body: { task: "hi", callbackUrl: "http://auth.local/cb", progressUrl: "http://auth.local/pr" },
    });
    expect(res.ok).toBe(true);
    expect(state.startRunInputs[0]).toMatchObject({
      isInternalRun: true,
      isInternalS2SCaller: true,
      // Inherited from the parent run, which the /result token proves was authorized.
      skipOwnershipBackstop: true,
      authenticatedUserId: "u",
      headerOrgId: "o",
    });
  });

  it("still strips identity fields from the body", async () => {
    await dispatchSpacesRun({ actor, agent, conversationId: "c-1", body: { task: "hi" } });
    const body = (state.startRunInputs[0] as { body: Record<string, unknown> }).body;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });

  it("cannot run as a different user by putting one in the body", async () => {
    // The actor is the only identity source. A body userId is refused outright
    // rather than silently losing to the actor, so a call site that still
    // carries identity fails loudly instead of looking like it worked.
    const res = await dispatchSpacesRun({
      actor,
      agent,
      conversationId: "c-1",
      body: { task: "hi", userId: "victim" },
    });
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(state.startRunInputs).toHaveLength(0);
  });
});
