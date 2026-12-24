import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, { value: string; ttl: number }>());
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: async (k: string, value: string, _ex: string, ttl: number) => void store.set(k, { value, ttl }),
      get: async (k: string) => store.get(k)?.value ?? null,
    }),
  },
}));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: async () => null }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: () => {}, info: () => {}, error: () => {} }) }));

const { CLAW_USER_TOKEN_HEADER, clawUserTokenFromRequest, takeEventClawUserToken, rememberRunClawUserToken, runClawUserToken, personAfter, runIsPersonOnly, setRunPerson } =
  await import("./spaces-request-auth.js");

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
/** An unsigned Claw user token (exp 0: none): claw-auth only reads its claims, Spaces verifies the signature. */
const userToken = (sub: string, exp = now() + 900) =>
  `${b64({ alg: "HS256" })}.${b64({ sub, workspaceId: "ws-1", memberId: "m-1", ...(exp ? { exp } : {}) })}.sig`;

beforeEach(() => store.clear());

describe("a run's token on Spaces' request", () => {
  it("is taken off the request, and kept only for the user Spaces verified", () => {
    const token = userToken("su-1");
    const req = (headers: Record<string, string>) => ({ headers: { [CLAW_USER_TOKEN_HEADER]: token, ...headers } });
    const verified = req({ "x-spaces-user-id": "su-1" });
    expect(clawUserTokenFromRequest(verified)).toBe(token);
    expect(verified.headers).not.toHaveProperty(CLAW_USER_TOKEN_HEADER);
    // No Spaces-verified user (a service call), another user's token, or not a token at all.
    expect(clawUserTokenFromRequest(req({}))).toBeUndefined();
    expect(clawUserTokenFromRequest(req({ "x-spaces-user-id": "su-2" }))).toBeUndefined();
    expect(clawUserTokenFromRequest({ headers: { [CLAW_USER_TOKEN_HEADER]: "garbage", "x-spaces-user-id": "su-1" } })).toBeUndefined();
  });
});

describe("a mention's or direct message's token", () => {
  it("always leaves the event's payload, and is kept only for one by the event's sender", () => {
    const token = userToken("su-1");
    const event = (eventType: string) => ({ eventType, payload: { userId: "su-1", cleanContent: "hi", clawUserToken: token } });
    for (const asked of [event("APP_MENTIONED"), event("DIRECT_MESSAGE")]) {
      expect(takeEventClawUserToken(asked, "su-1")).toBe(token);
      expect(asked.payload).toEqual({ userId: "su-1", cleanContent: "hi" });
    }
    for (const [other, sender] of [[event("USER_MENTIONED"), "su-1"], [event("APP_MENTIONED"), "su-2"], [event("DIRECT_MESSAGE"), "su-2"]] as const) {
      expect(takeEventClawUserToken(other, sender)).toBeUndefined();
      expect(other.payload).not.toHaveProperty("clawUserToken");
    }
    expect(takeEventClawUserToken({ eventType: "APP_MENTIONED" }, "su-1")).toBeUndefined();
  });
});

describe("a run's kept token", () => {
  it("lasts the run's life, and is given only for its user and workspace", async () => {
    const token = userToken("su-1", now() + 600);
    await rememberRunClawUserToken("run-1", token);
    expect(store.get("claw:run-user-token:run-1")?.ttl).toBe(6 * 60 * 60);
    expect(await runClawUserToken("run-1", "su-1", "ws-1")).toBe(token);
    expect(await runClawUserToken("run-1", "su-2", "ws-1")).toBeUndefined();
    expect(await runClawUserToken("run-1", "su-1", "ws-2")).toBeUndefined();
    expect(await runClawUserToken("run-2", "su-1", "ws-1")).toBeUndefined();
  });

  it("is kept once expired, but not when absent or not a token", async () => {
    await rememberRunClawUserToken("run-1", userToken("su-1", now() - 1));
    await rememberRunClawUserToken("run-2", undefined);
    await rememberRunClawUserToken("run-3", "garbage");
    expect([...store.keys()]).toEqual(["claw:run-user-token:run-1"]);
  });

  it("counts as missing once expired for a person's run, and stays for any other, which must not get the agent's access instead", async () => {
    const expired = userToken("su-1", now() - 1);
    await setRunPerson("theirs", { token: expired, only: true });
    await setRunPerson("other", { token: expired });
    expect(await runClawUserToken("theirs", "su-1", "ws-1")).toBeUndefined();
    expect(await runClawUserToken("other", "su-1", "ws-1")).toBe(expired);
  });
});

describe("a run that follows another one", () => {
  it.each([
    ["a mention", { senderId: "u1", triggerSource: "spaces" }],
    ["a chat", { senderId: "u1", triggerSource: "chat" }],
    ["a run that says nothing about itself", { senderId: "u1" }],
  ])("is the person's, also when nothing was recorded for the first: %s", (_what, ctx) => {
    expect(personAfter("run-1", ctx)).toEqual({ from: "run-1", only: true });
  });

  it.each([
    ["an automation", { senderId: "u1", isAutomation: true }],
    ["the agent itself", { senderId: "agent" }],
    ["a caller of the API", { senderId: "u1", externalResultCallback: { url: "https://x" } }],
    ["an experiment", { senderId: "u1", isExperiment: true }],
    ["a schedule", { senderId: "u1", triggerSource: "scheduled" }],
    ["Slack", { senderId: "u1", triggerSource: "slack" }],
  ])("keeps the agent's own access after %s", (_what, ctx) => {
    expect(personAfter("run-1", ctx)).toEqual({ from: "run-1", only: false });
  });
});

describe("whose access a run uses in Spaces", () => {
  it("is the person's for every run that continues theirs", async () => {
    const token = userToken("su-1");
    await setRunPerson("message:1", { token, only: true });
    await setRunPerson("run-1", { from: "message:1", only: true });
    await setRunPerson("run-2", { from: "run-1" });
    for (const run of ["run-1", "run-2"]) {
      expect(await runClawUserToken(run, "su-1", "ws-1")).toBe(token);
      expect(await runIsPersonOnly(run)).toBe(true);
    }
  });

  it("stays the person's when their token is gone or never came", async () => {
    await setRunPerson("run-1", { token: undefined, only: true });
    // What it continues has expired altogether.
    await setRunPerson("run-2", { from: "message:gone", only: true });
    for (const run of ["run-1", "run-2"]) {
      expect(await runClawUserToken(run, "su-1", "ws-1")).toBeUndefined();
      expect(await runIsPersonOnly(run)).toBe(true);
    }
  });

  it("leaves a run that continues an agent's own run as it was", async () => {
    await setRunPerson("run-2", { from: "automation-1" });
    expect(await runIsPersonOnly("run-2")).toBe(false);
    expect(store.size).toBe(0);
  });
});
