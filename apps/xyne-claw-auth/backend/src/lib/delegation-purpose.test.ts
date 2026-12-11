import { describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const {
  checkDelegationPurpose,
  purposeSatisfies,
  normalizePath,
  PURPOSE_MODE,
  RUN_START_PURPOSES,
  RUN_START_PURPOSE_PREFIXES,
} = await import("./delegation-purpose.js");

const RUN = "/claw/api/v2/runs";

describe("a delegation may only be used for what it was minted for", () => {
  it("accepts an interactive chat turn", () => {
    expect(checkDelegationPurpose({ method: "POST", path: RUN, purpose: "chat" })).toEqual({ ok: true, checked: true });
  });

  it.each(["automation:auto-1", "call-ai:call-9"])("accepts the prefixed form %s", (purpose) => {
    expect(checkDelegationPurpose({ method: "POST", path: RUN, purpose })).toMatchObject({ ok: true, checked: true });
  });

  it.each(["automation:", "call-ai:"])("refuses the bare prefix %s, which names no id", (purpose) => {
    // The id is the point: it binds the token to the one automation that
    // authorised the run, so a bare prefix is as broad as no purpose at all.
    expect(checkDelegationPurpose({ method: "POST", path: RUN, purpose })).toMatchObject({ ok: false, reason: "not-allowed" });
  });

  it("reports a missing purpose as missing, not as wrong", () => {
    // The two need different fixes: one caller forgot to mint a purpose, the
    // other minted the wrong one.
    expect(checkDelegationPurpose({ method: "POST", path: RUN, purpose: undefined })).toMatchObject({
      ok: false,
      reason: "missing",
    });
  });

  it.each(["daily-brief", "fork", "card-approval", "session:p-1", "event:APP_MENTION"])(
    "refuses %s, which belongs to another route",
    (purpose) => {
      expect(checkDelegationPurpose({ method: "POST", path: RUN, purpose })).toMatchObject({
        ok: false,
        reason: "not-allowed",
      });
    },
  );

  it("tells a route with no rule apart from one that passed", () => {
    // An unchecked route is a GAP, and the verdict says so rather than looking
    // like approval.
    const v = checkDelegationPurpose({ method: "GET", path: "/claw/api/v1/agents", purpose: undefined });
    expect(v).toEqual({ ok: true, checked: false });
  });

  it("matches the route regardless of query string or trailing slash", () => {
    for (const path of [RUN, `${RUN}/`, `${RUN}?x=1`]) {
      expect(checkDelegationPurpose({ method: "POST", path, purpose: "chat" })).toMatchObject({ ok: true, checked: true });
    }
  });

  it("is method-specific — a GET on the same path is a different route", () => {
    expect(checkDelegationPurpose({ method: "GET", path: RUN, purpose: undefined })).toEqual({ ok: true, checked: false });
  });
});

describe("purposeSatisfies", () => {
  const rule = { exact: RUN_START_PURPOSES, prefixes: RUN_START_PURPOSE_PREFIXES };

  it("is false for an absent purpose", () => {
    expect(purposeSatisfies(rule, undefined)).toBe(false);
    expect(purposeSatisfies(rule, "")).toBe(false);
  });

  it("does not match a prefix that only LOOKS like one", () => {
    expect(purposeSatisfies(rule, "automation")).toBe(false);
    expect(purposeSatisfies(rule, "notautomation:x")).toBe(false);
  });

  it("is exact about the non-prefixed values", () => {
    expect(purposeSatisfies(rule, "chat")).toBe(true);
    expect(purposeSatisfies(rule, "chatty")).toBe(false);
    expect(purposeSatisfies(rule, "Chat")).toBe(false);
  });
});

describe("normalizePath", () => {
  it.each([
    ["/a/b", "/a/b"],
    ["/a/b/", "/a/b"],
    ["/a/b?q=1", "/a/b"],
    ["/a/b/?q=1", "/a/b"],
    ["/", "/"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizePath(input)).toBe(expected);
  });
});

describe("the rollout gate", () => {
  it("is still WARN, because Spaces does not mint purposes yet", () => {
    // apps/backend clawDelegationToken.ts:78 only sets prp when a caller passes
    // one, and none of its three live callers do. Flipping this before that
    // changes would 401 every Spaces -> claw-auth call. Promoting is a one-line
    // change here, and this test is what makes it deliberate.
    expect(PURPOSE_MODE).toBe("warn");
  });
});

describe("the legacy run-start the Spaces backend calls", () => {
  const RS = "/claw/api/v1/run/stream";

  it("accepts the purpose apps/backend now declares", () => {
    // clawAgentService's extractUserIdHeader passes 'chat' on this call, so this
    // is the pairing that must hold for the fold to be a one-sided change.
    expect(checkDelegationPurpose({ method: "POST", path: RS, purpose: "chat" })).toEqual({ ok: true, checked: true });
  });

  it("reports a token with no purpose, so the rollout can be observed", () => {
    expect(checkDelegationPurpose({ method: "POST", path: RS, purpose: undefined })).toMatchObject({
      ok: false,
      reason: "missing",
    });
  });

  it("refuses a purpose belonging to another route", () => {
    expect(checkDelegationPurpose({ method: "POST", path: RS, purpose: "daily-brief" })).toMatchObject({
      ok: false,
      reason: "not-allowed",
    });
  });
});

describe("parameterised routes get their rule", () => {
  it("matches T-08 regardless of the conversation id", () => {
    expect(
      checkDelegationPurpose({ method: "GET", path: "/claw/api/v2/conversations/conv-abc/events", purpose: "chat" }),
    ).toEqual({ ok: true, checked: true });
  });

  it("matches the chat cancel regardless of the agent slug", () => {
    // apps/backend agentProgressService declares 'chat' on this call.
    expect(
      checkDelegationPurpose({ method: "POST", path: "/claw/api/v1/agent-chat/helper/chat/cancel", purpose: "chat" }),
    ).toEqual({ ok: true, checked: true });
  });

  it("refuses an automation purpose on cancel, which only accepts chat", () => {
    expect(
      checkDelegationPurpose({ method: "POST", path: "/claw/api/v1/agent-chat/helper/chat/cancel", purpose: "automation:a-1" }),
    ).toMatchObject({ ok: false, reason: "not-allowed" });
  });

  it("does not accidentally match a NEIGHBOURING route", () => {
    // A loose matcher would start requiring a purpose on routes nobody decided
    // one for, which is how an unrelated caller gets 401'd on promotion.
    for (const path of [
      "/claw/api/v2/conversations/conv-1/messages",
      "/claw/api/v1/agent-chat/helper/chat",
      "/claw/api/v1/agent-chat/helper/chat/conv-1/cancel",
    ]) {
      expect(checkDelegationPurpose({ method: "POST", path, purpose: undefined })).toEqual({ ok: true, checked: false });
    }
  });
});
