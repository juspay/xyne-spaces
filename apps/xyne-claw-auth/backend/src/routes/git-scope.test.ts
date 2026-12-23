/** The git-scope routes' push answer: what the data plane says about the run reaches the signed list and the reply. */
import { generateKeyPairSync } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "../acl/principal.js";

const mocks = vi.hoisted(() => ({ sessionMayPush: vi.fn() }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/service-assertion.js", () => ({ requireRuntime: (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../middleware/require-session-token.js", () => ({ requireSessionToken: (_q: Request, _s: Response, n: NextFunction) => n() }));
vi.mock("../lib/data-plane.js", () => mocks);
vi.mock("../repositories/index.js", () => ({ sandboxRepoConfigRepository: { list: async () => [] } }));
vi.mock("../lib/git-scope-signing.js", async (orig) => ({
  ...(await orig<typeof import("../lib/git-scope-signing.js")>()),
  gitScopeSigningKey: () => ({
    privateKeyPem: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    kid: "test",
  }),
  resolveGitScopeRunScope: async () => ({ workspaceId: null, orgId: "org-1" }),
  resolveGitScopeBranchKey: async () => "conv-1",
}));

const { gitScopeRouter } = await import("./git-scope.js");
const { runAs } = await import("../acl/principal.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;
const RUN: Principal = { kind: "run", userId: "user-1", ids: ["user-1"], orgId: "org-1", sessionId: "sess-1", agentSlug: "bot" };

/** One route's guard and handler as `p` (the router's own checks are passed through: the session is theirs). */
function call(path: string, body: object, p: Principal = RUN) {
  const layer = (gitScopeRouter as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: Handle }> } }> }).stack.find((l) => l.route?.path === path)!;
  const handles = layer.route!.stack.map((l) => l.handle);
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    let status = 200;
    const res = {
      status: (c: number) => ((status = c), res),
      json: (b: Record<string, unknown>) => (resolve({ status, body: b }), res),
    } as unknown as Response;
    const req = { method: "POST", headers: {}, query: {}, params: { sessionId: "sess-1" }, session: { userId: "user-1", sessionId: "sess-1" }, body } as unknown as Request;
    const step = (i: number) => (err?: unknown) => {
      if (err) return reject(err);
      Promise.resolve(handles[i]!(req, res, step(i + 1))).catch(reject);
    };
    runAs(p, () => step(0)());
  });
}

const sign = () =>
  call("/:sessionId/git-scope", {
    profile: "xyne-spaces",
    claimName: "claim-1",
    namespace: "xyne-apps",
    template: DEFAULT_REPO_CONFIGS["xyne-spaces"]!.template,
    endTime: Math.floor(Date.now() / 1000) + 600,
  });
/** What the signed list says for each repository (its signature is checked in lib/git-scope-signing.test.ts). */
const accessOf = (token: unknown) =>
  (JSON.parse(Buffer.from(String(token).split(".")[1]!, "base64url").toString()) as { repos: Array<{ access: string }> }).repos.map((r) => r.access);

beforeEach(() => mocks.sessionMayPush.mockReset());

describe("git-scope", () => {
  it("signs fetch-and-push for a run that may push, and says so", async () => {
    mocks.sessionMayPush.mockResolvedValue({ mayPush: true });
    const res = await sign();
    expect(res).toMatchObject({ status: 200, body: { mayPush: true } });
    expect(accessOf(res.body["token"])).toEqual(["rw"]);
    expect(mocks.sessionMayPush).toHaveBeenCalledExactlyOnceWith("sess-1");
  });

  it("signs fetch only for any other run, with the reason", async () => {
    mocks.sessionMayPush.mockResolvedValue({ mayPush: false, reason: "not-listed" });
    const res = await sign();
    expect(res).toMatchObject({ status: 200, body: { mayPush: false, reason: "not-listed" } });
    expect(accessOf(res.body["token"])).toEqual(["r"]);
  });
});

describe("git-scope/may-push", () => {
  it("answers for the session's run", async () => {
    mocks.sessionMayPush.mockResolvedValue({ mayPush: false, reason: "no-email" });
    expect(await call("/:sessionId/git-scope/may-push", { email: "someone@example.test" })).toEqual({ status: 200, body: { mayPush: false, reason: "no-email" } });
    expect(mocks.sessionMayPush).toHaveBeenCalledExactlyOnceWith("sess-1");
  });

  it("is for runs only", async () => {
    expect((await call("/:sessionId/git-scope/may-push", {}, { kind: "service", name: "xyne-claw" })).status).toBe(403);
    expect(mocks.sessionMayPush).not.toHaveBeenCalled();
  });
});
