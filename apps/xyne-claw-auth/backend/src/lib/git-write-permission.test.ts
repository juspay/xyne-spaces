import { describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({ CONFIG: { sessionSigningKey: Buffer.alloc(32, 7) } }));

const { isReadOnlyJob } = await import("xyne-claw-shared");
const { calleePushProfile, pushProfileOf } = await import("./git-write-permission.js");
const { mintSessionToken, refreshRunToken, verifySessionToken } = await import("./session-tokens.js");
const { automationRunAllowsSandboxWrite } = await import("./automation-write-policy.js");

const PINNED = { sandboxRepo: "alpha" };
const push = (agentConfig: Record<string, unknown>, over: { dispatch?: Record<string, unknown>; eventType?: string; conversationId?: string } = {}) =>
  pushProfileOf({ agentConfig, runConfig: { ...agentConfig, ...over.dispatch }, readOnlyJob: isReadOnlyJob(over.eventType, over.conversationId ?? "conv-1") });

describe("pushProfileOf", () => {
  it.each([undefined, "APP_MENTIONED", "DIRECT_MESSAGE"])("a person's run (%s) pushes with its agent's pinned profile", (eventType) => {
    expect(push(PINNED, { ...(eventType ? { eventType } : {}) })).toBe("alpha");
  });

  it("an agent with no pin has no push profile, also when the dispatch names one", () => {
    expect(push({})).toBeUndefined();
    expect(push({ sandboxRepo: " " })).toBeUndefined();
    expect(push({}, { dispatch: { sandboxRepo: "alpha" } })).toBeUndefined();
    expect(push(PINNED, { dispatch: { sandboxRepo: "beta" } })).toBe("alpha");
  });

  it("an agent set to always read never pushes, whatever the dispatch asks", () => {
    const reader = { ...PINNED, forceReadOnlySandbox: true, allowWriteInReadOnlyJob: true };
    expect(push(reader)).toBeUndefined();
    expect(push(reader, { eventType: "automation", dispatch: { forceReadOnlySandbox: false } })).toBeUndefined();
    expect(push(PINNED, { dispatch: { forceReadOnlySandbox: true } })).toBeUndefined();
  });

  it.each([
    ["automation", "conv-1"],
    ["scheduled", "conv-1"],
    ["scheduled_job", "conv-1"],
    ["proactivity", "conv-1"],
    [undefined, "scheduled_1"],
  ])("a %s run in %s pushes only when its settings allow writing", (eventType, conversationId) => {
    const run = { ...(eventType ? { eventType } : {}), conversationId };
    expect(push(PINNED, run)).toBeUndefined();
    expect(push({ ...PINNED, allowWriteInReadOnlyJob: true }, run)).toBe("alpha");
  });

  it("a dispatch that turns writing off wins over the agent's setting", () => {
    expect(push({ ...PINNED, allowWriteInReadOnlyJob: true }, { eventType: "proactivity", dispatch: { allowWriteInReadOnlyJob: false } })).toBeUndefined();
  });

  // What routes/webhook.ts puts on an automation dispatch, by the policy it uses.
  it.each([
    ["an automation that asks to write", { sessionId: "run-1:step", requested: true, sdlcProfile: false }, "alpha"],
    ["an SDLC run", { sessionId: "run-1", requested: undefined, sdlcProfile: true }, "alpha"],
    ["a workflow step", { sessionId: "wf-run-1", requested: undefined, sdlcProfile: false }, "alpha"],
    ["any other automation", { sessionId: "run-1:step", requested: undefined, sdlcProfile: false }, undefined],
  ])("%s", (_name, policy, expected) => {
    const dispatch = automationRunAllowsSandboxWrite(policy) ? { allowWriteInReadOnlyJob: true } : {};
    expect(push(PINNED, { eventType: "automation", dispatch })).toBe(expected);
  });
});

it("a called agent goes by its own settings, and by whether the run is a read-only job", () => {
  expect(calleePushProfile(PINNED, false)).toBe("alpha");
  expect(calleePushProfile(PINNED, true)).toBeUndefined();
  expect(calleePushProfile({ ...PINNED, allowWriteInReadOnlyJob: true }, true)).toBe("alpha");
  expect(calleePushProfile({ ...PINNED, forceReadOnlySandbox: true }, false)).toBeUndefined();
  expect(calleePushProfile({}, false)).toBeUndefined();
  expect(calleePushProfile(undefined, false)).toBeUndefined();
});

it("the run's token carries its push profile, and keeps it when re-issued", () => {
  const args = { sessionId: "s1", userId: "u1", ttlSeconds: 6 * 3600 };
  const token = mintSessionToken({ ...args, pushProfile: "alpha" });
  expect(verifySessionToken(token)).toMatchObject({ push: "alpha" });
  const again = refreshRunToken(token, "s1");
  expect(verifySessionToken("token" in again ? again.token : undefined)).toMatchObject({ push: "alpha" });
  expect(verifySessionToken(mintSessionToken(args))).not.toHaveProperty("push");
});
