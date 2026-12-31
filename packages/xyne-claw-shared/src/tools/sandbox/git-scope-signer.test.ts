import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { signGitScope, verifyGitScope } from "../../git-scope/token.js";
import { checkGitScopeToken, GitScopeSignerError, requestGitScope, runPush, type SealForClaimRequest } from "./git-scope-signer.js";
import { buildEffectiveRepoConfigs, isBuiltInProfile } from "./repo-config-source.js";
import { isSharedSandboxProfileKey, SHARED_SANDBOX_PROFILE_KEYS } from "./shared-profile-keys.js";
import type { RepoSetupConfig } from "./tools.js";
import { fakeSigner } from "./__tests__/fakes.js";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const PRIVATE_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const NOW = Math.floor(Date.now() / 1000);

const request: SealForClaimRequest = {
  profileKey: "proj-a",
  claim: "kata-claim-1234abcd",
  ns: "test-ns",
  tpl: "test-tpl",
  exp: NOW + 3600,
};

function tokenFor(overrides: Partial<{ claim: string; ns: string; tpl: string; profile: string; exp: number; iat: number }> = {}): string {
  return signGitScope(
    {
      v: 2,
      org: "org-1",
      claim: request.claim,
      ns: request.ns,
      tpl: request.tpl,
      profile: request.profileKey,
      iat: NOW,
      exp: request.exp,
      repos: [{ repo: "example.test/acme/app", access: "rw" }],
      ...overrides,
    },
    PRIVATE_PEM,
    "k1",
  );
}

describe("checkGitScopeToken", () => {
  it("accepts a list made for this claim", () => {
    expect(checkGitScopeToken(tokenFor(), request)).toBeNull();
  });

  it.each([
    ["claim", { claim: "kata-claim-other000" }, "another claim"],
    ["namespace", { ns: "other-ns" }, "another namespace"],
    ["template", { tpl: "other-tpl" }, "another template"],
    ["profile", { profile: "proj-b" }, "another profile"],
  ])("refuses a list for another %s", (_label, overrides, problem) => {
    expect(checkGitScopeToken(tokenFor(overrides), request)).toContain(problem);
  });

  it("does not compare the list's end time with the one it asked for; the times only have to be well formed", () => {
    expect(checkGitScopeToken(tokenFor({ exp: request.exp + 1 }), request)).toBeNull();
    expect(checkGitScopeToken(tokenFor({ exp: request.exp - 60 }), request)).toBeNull();
  });

  it("refuses tokens that are not well-formed", () => {
    expect(checkGitScopeToken(undefined, request)).toBe("no token");
    expect(checkGitScopeToken("a.b", request)).toContain("three");
    const [h, p] = tokenFor().split(".");
    expect(checkGitScopeToken(`${h}.${p}.AAAA`, request)).toContain("64 bytes");
    const badHeader = Buffer.from(JSON.stringify({ alg: "HS256", typ: "xyne-git-scope+jwt", kid: "k1" })).toString("base64url");
    expect(checkGitScopeToken(`${badHeader}.${p}.${tokenFor().split(".")[2]}`, request)).toContain("alg/typ");
    const badPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), extra: 1 })).toString("base64url");
    expect(checkGitScopeToken(`${h}.${badPayload}.${tokenFor().split(".")[2]}`, request)).toContain("payload is malformed");
    expect(checkGitScopeToken("x".repeat(20_000), request)).toContain("longer");
  });
});

describe("requestGitScope", () => {
  const signer = fakeSigner();
  const { sealForClaim } = signer.forRun("run-1");
  beforeEach(() => {
    signer.mode = "sign";
    signer.requests.length = 0;
  });

  it("sends the request as it is; the list verifies with the vault's public key, and the push answer comes with it", async () => {
    signer.reposFor["proj-a"] = [{ repo: "example.test/acme/app", access: "rw" }];
    const { token, push } = await requestGitScope(sealForClaim, request);
    expect(signer.requests).toEqual([request]);
    expect(push).toEqual({ mayPush: true });
    const verified = verifyGitScope(token, {
      keys: { [signer.kid]: signer.publicKeyPem },
      expected: { claim: request.claim, namespace: request.ns, template: request.tpl },
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.scope.repos).toEqual([{ repo: "example.test/acme/app", access: "rw" }]);
  });

  it("refuses a list made for another claim", async () => {
    signer.mode = "other-claim";
    await expect(requestGitScope(sealForClaim, request)).rejects.toThrow(/data plane\) is unusable: token is for another claim/);
  });

  it("a refusal: says who was asked, why, and the hint for it", async () => {
    signer.mode = new Error("data plane /v1/sandbox/seal-for-claim: 403 template-disk");
    const err = (await requestGitScope(sealForClaim, request, (refusal) => (refusal.includes("template-disk") ? "Ask an admin." : "")).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toBe(
      `The sandbox's git list (signed by the vault, asked for through the data plane) was refused or could not be asked for (data plane /v1/sandbox/seal-for-claim: 403 template-disk); the sandbox for profile "proj-a" was not created. Ask an admin.`,
    );
  });

  it.each(["Sandbox abc not found", "connect ECONNREFUSED 127.0.0.1:1", "socket hang up"])("drops a reason that would read as a dead sandbox: %s", async (reason) => {
    signer.mode = new Error(reason);
    const err = (await requestGitScope(sealForClaim, request).catch((e: unknown) => e)) as Error;
    expect(err.message).toContain("could not be asked for; the sandbox for profile");
    expect(err.message).not.toContain(reason);
  });

  it("fails with no data plane run, no answer, or an answer without the push part", async () => {
    await expect(requestGitScope(undefined, request)).rejects.toThrow(/no data plane run/);
    await expect(requestGitScope(async () => undefined, request)).rejects.toThrow(/is unusable: no token/);
    await expect(requestGitScope(async () => ({ token: tokenFor() }), request)).rejects.toThrow(/without saying whether this run may push/);
  });
});

describe("runPush", () => {
  it("asks once and keeps the answer; a newer one replaces it", async () => {
    const ask = vi.fn(async () => ({ mayPush: false, reason: "not-listed" }));
    const push = runPush("run-1", ask);
    expect(await push.get()).toEqual({ mayPush: false, reason: "not-listed" });
    expect(await push.get()).toEqual({ mayPush: false, reason: "not-listed" });
    expect(ask).toHaveBeenCalledOnce();
    push.note({ mayPush: true });
    expect(await push.get()).toEqual({ mayPush: true });
  });

  it.each([
    ["a failure", async () => { throw new Error("503"); }],
    ["an answer it can't read", async () => ({ mayPush: "yes" })],
  ])("%s counts as no", async (_what, ask) => {
    expect(await runPush("run-1", ask).get()).toEqual({ mayPush: false });
  });

  it("a failure isn't kept: the next look asks again, and looks at the same time ask once", async () => {
    const ask = vi.fn(async (): Promise<unknown> => ({ mayPush: true })).mockRejectedValueOnce(new Error("503"));
    const push = runPush("run-1", ask);
    expect(await Promise.all([push.get(), push.get()])).toEqual([{ mayPush: false }, { mayPush: false }]);
    expect(ask).toHaveBeenCalledOnce();
    expect(await push.get()).toEqual({ mayPush: true });
    expect(await push.get()).toEqual({ mayPush: true });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("a failure that ends after a newer answer doesn't drop it", async () => {
    let fail!: (err: Error) => void;
    const push = runPush("run-1", () => new Promise((_ok, reject) => (fail = reject)));
    const first = push.get();
    push.note({ mayPush: true });
    fail(new Error("timeout"));
    expect(await first).toEqual({ mayPush: false });
    expect(await push.get()).toEqual({ mayPush: true });
  });
});

describe("isBuiltInProfile", () => {
  it("holds for a built-in, also one the org edited; not for a workspace's own profile", () => {
    const config = (slug: string, over: Partial<RepoSetupConfig> = {}): RepoSetupConfig => ({ slug, name: slug, description: slug, defaultBranch: "main", workDir: "/workspace", template: "t", steps: [], ...over });
    const profiles = buildEffectiveRepoConfigs(
      [
        { key: "edited", config: config("edited", { template: "other" }), enabled: true, workspaceId: null },
        { key: "team", config: config("team"), enabled: true, workspaceId: "ws-1" },
      ],
      { plain: config("plain"), edited: config("edited") },
    );
    expect(profiles["edited"]!.template).toBe("other");
    expect(Object.fromEntries(Object.entries(profiles).map(([key, profile]) => [key, isBuiltInProfile(profile)]))).toEqual({ plain: true, edited: true, team: false });
  });
});

describe("the shared read-only sandboxes' profile keys", () => {
  it("are one list, used by the runtime and by claw-auth", () => {
    expect(SHARED_SANDBOX_PROFILE_KEYS).toEqual(["sbx-git", "sbx-git-public"]);
    for (const key of SHARED_SANDBOX_PROFILE_KEYS) expect(isSharedSandboxProfileKey(key)).toBe(true);
    for (const key of ["sbx-git-like", "sbx-git-", "SBX-GIT", "xyne-spaces", "", undefined, 5]) expect(isSharedSandboxProfileKey(key)).toBe(false);
  });
});
