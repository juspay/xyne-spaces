import { beforeEach, describe, expect, it } from "vitest";
import { checkSealedBundle, checkVaultSetup, GitScopeSignerError, isSafeGitRef, requestSealedBundle, sealedBundleForProfile, signedEntriesOf, type SealForClaimBody, type SetupUse, type VaultSetup } from "./git-scope-signer.js";
import { isSharedSandboxProfileKey, SHARED_SANDBOX_PROFILE_KEYS } from "./shared-profile-keys.js";
import { fakeSigner, standInBundleOf } from "./__tests__/fakes.js";

const NOW = Math.floor(Date.now() / 1000);

const body: SealForClaimBody = { profileKey: "proj-a", ns: "test-ns", claim: "kata-claim-1234abcd", tpl: "test-tpl", exp: NOW + 3600 };
const APP = { repo: "example.test/acme/app", access: "rw" as const };
/** A built-in's or a shared sandbox's answer: no setup from the vault. */
const NONE: SetupUse = { setup: "none" };
/** An environment's setup as the vault answers it (made-up values). */
const SETUP = {
  repoUrl: "ssh://git@example.test/acme/app.git",
  defaultBranch: "main",
  cloneDepth: 1,
  workDir: "/workspace/app",
  steps: [
    { type: "install", packages: ["web"] },
    { type: "services", cmd: "start-services" },
    { type: "devserver", name: "web", cmd: "npm run dev", cwd: "/workspace/app/web" },
    { type: "run", label: "codegen", cmd: "npm run codegen", runOnReuse: true },
  ],
  ports: { web: 3000 },
  auxRepos: [{ name: "lib", url: "ssh://git@example.test/acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib", access: "r" }],
};

describe("checkSealedBundle: the data plane's answer", () => {
  it("takes non-empty base64 of at most 64 KiB", () => {
    expect(checkSealedBundle({ sealed: "QUJD" })).toBeNull();
    expect(checkSealedBundle({ sealed: "A".repeat(64 * 1024) })).toBeNull();
  });

  it.each([
    ["no answer", undefined, "no answer"],
    ["no member", {}, "no sealed bundle"],
    ["an empty one", { sealed: "" }, "no sealed bundle"],
    ["a number", { sealed: 5 }, "no sealed bundle"],
    ["text that is not base64", { sealed: "not base64!" }, "not base64"],
    ["a token-shaped list", { sealed: "header.payload.signature" }, "not base64"],
    ["one over the gateway's limit", { sealed: "A".repeat(64 * 1024 + 4) }, "too large"],
  ])("refuses %s", (_what, answer, problem) => {
    expect(checkSealedBundle(answer)).toContain(problem);
  });
});

describe("requestSealedBundle against a stand-in data plane", () => {
  const signer = fakeSigner();
  beforeEach(() => {
    signer.sealMode = "seal";
    signer.seals.length = 0;
  });

  it("has the bundle signed for this claim, sending no list", async () => {
    signer.reposFor["proj-a"] = [APP];
    const sealed = await requestSealedBundle(signer.sealForClaim, body, NONE);
    // exactly the contract's body; no list, no creds, no key, nothing else
    expect(signer.seals).toEqual([body]);
    expect(standInBundleOf(sealed)).toMatchObject({ profile: "proj-a", claim: body.claim, repos: [APP] });
  });

  it("the data plane refuses (another workspace, a disabled profile, ...): no bundle, its reason is in the error", async () => {
    signer.sealMode = "refuse";
    const err = (await requestSealedBundle(signer.sealForClaim, body, NONE).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toMatch(/^The git bundle seal \(data plane\) refused or could not be reached: .*workspace-mismatch.*; the sandbox for profile "proj-a" was not created\.$/);
  });

  it("an unusable answer from the data plane: no bundle", async () => {
    signer.sealMode = "garbage";
    await expect(requestSealedBundle(signer.sealForClaim, body, NONE)).rejects.toThrow(/git bundle seal \(data plane\) returned an unusable answer: the sealed bundle is not base64/);
  });

  it("no data plane run: no bundle", async () => {
    const err = (await requestSealedBundle(undefined, body, NONE).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toMatch(/git bundle seal \(data plane\) cannot be asked from this run/);
  });

  it("drops a refusal reason that would read as a dead sandbox", async () => {
    const refused = async () => { throw new Error("data plane /v1/sandbox/seal-for-claim: 404 sandbox profile not found"); };
    const err = (await requestSealedBundle(refused, body, NONE).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('The git bundle seal (data plane) refused or could not be reached; the sandbox for profile "proj-a" was not created.');
  });

  it("sealedBundleForProfile turns a kata claim into the request, its end in unix seconds, rounded up", async () => {
    const hook = sealedBundleForProfile("proj-a", signer.sealForClaim, NONE);
    await hook({ claimName: body.claim, namespace: body.ns, template: body.tpl, endTime: new Date(body.exp * 1000) });
    await hook({ claimName: body.claim, namespace: body.ns, template: body.tpl, endTime: new Date(body.exp * 1000 - 400) });
    expect(signer.seals).toEqual([body, body]);
  });
});

describe("an environment's setup in the data plane's answer", () => {
  const signer = fakeSigner();
  beforeEach(() => {
    signer.sealMode = "seal";
    signer.setupFor = {};
  });
  /** An environment's use: what was kept, in order. */
  const keeping = () => {
    const kept: VaultSetup[] = [];
    const use: SetupUse = { setup: "required", keep: (setup) => kept.push(setup) };
    return { kept, use };
  };

  it("is kept for an environment, with only the members the runtime reads", async () => {
    signer.setupFor["proj-a"] = { ...SETUP, approvedRequest: { fields: {} }, slug: "x" };
    const { kept, use } = keeping();
    const sealed = await requestSealedBundle(signer.sealForClaim, body, use);
    expect(standInBundleOf(sealed)).toMatchObject({ profile: "proj-a" });
    const { auxRepos, ...rest } = SETUP;
    // a member no runtime code reads (an extra repo's access, claw-auth's record) is dropped
    expect(kept).toEqual([{ ...rest, auxRepos: auxRepos.map(({ access: _unread, ...repo }) => repo) }]);
  });

  it.each([
    ["no setup", undefined, "returned no setup for this environment"],
    ["a setup with no repository", { ...SETUP, repoUrl: undefined }, "returned an unusable setup for this environment (at repoUrl)"],
    ["a setup with no folder", { ...SETUP, workDir: "" }, "(at workDir)"],
    ["steps that are not a list", { ...SETUP, steps: "true" }, "(at steps)"],
    ["a step of an unknown kind", { ...SETUP, steps: [{ type: "shell", cmd: "true" }] }, "(at steps.0.type)"],
    ["a run step with no command", { ...SETUP, steps: [{ type: "run", label: "x" }] }, "(at steps.0.cmd)"],
    ["runOnReuse that is not true or false", { ...SETUP, steps: [{ type: "run", label: "x", cmd: "true", runOnReuse: "yes" }] }, "(at steps.0.runOnReuse)"],
    ["a port that is not a number", { ...SETUP, ports: { web: "3000" } }, "(at ports.web)"],
    ["an extra repo with no folder", { ...SETUP, auxRepos: [{ name: "lib", url: "u", defaultBranch: "main" }] }, "(at auxRepos.0.workDir)"],
    ["a default branch with shell text", { ...SETUP, defaultBranch: "main;echo x" }, "(at defaultBranch)"],
    ["an empty default branch", { ...SETUP, defaultBranch: "" }, "(at defaultBranch)"],
    ["a default branch with ..", { ...SETUP, defaultBranch: "a..b" }, "(at defaultBranch)"],
    ["a folder outside /workspace", { ...SETUP, workDir: "/etc" }, "(at workDir)"],
    ["a folder with shell text", { ...SETUP, workDir: "/workspace/app;echo x" }, "(at workDir)"],
    ["a folder two levels down", { ...SETUP, workDir: "/workspace/app/../../etc" }, "(at workDir)"],
    ["an extra repo's branch with shell text", { ...SETUP, auxRepos: [{ ...SETUP.auxRepos[0]!, defaultBranch: "$(echo x)" }] }, "(at auxRepos.0.defaultBranch)"],
    ["an extra repo's folder outside /workspace", { ...SETUP, auxRepos: [{ ...SETUP.auxRepos[0]!, workDir: "/tmp/lib" }] }, "(at auxRepos.0.workDir)"],
    ["a null repository", { ...SETUP, repoUrl: null }, "(at repoUrl)"],
    ["a setup that is not an object", "steps", "returned an unusable setup"],
  ])("an environment's answer with %s: no bundle, nothing kept", async (_what, setup, problem) => {
    if (setup !== undefined) signer.setupFor["proj-a"] = setup;
    const { kept, use } = keeping();
    const err = (await requestSealedBundle(signer.sealForClaim, body, use).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toContain(problem);
    expect(err.message).toMatch(/; the sandbox for profile "proj-a" was not created\.$/);
    expect(kept).toEqual([]);
  });

  it("a member that is null counts as absent, at any depth", async () => {
    signer.setupFor["proj-a"] = { ...SETUP, ports: null, cloneTimeoutMs: null, auxRepos: null, steps: [{ type: "run", label: "x", cmd: "true", cwd: null, runOnReuse: null }] };
    const { kept, use } = keeping();
    await requestSealedBundle(signer.sealForClaim, body, use);
    expect(kept).toHaveLength(1);
    expect(kept[0]).not.toHaveProperty("ports");
    expect(kept[0]).not.toHaveProperty("cloneTimeoutMs");
    expect(kept[0]).not.toHaveProperty("auxRepos");
    expect(kept[0]!.steps).toEqual([{ type: "run", label: "x", cmd: "true" }]);
  });

  it("a built-in's or a shared sandbox's answer whose setup is null: as if it had none", async () => {
    signer.setupFor["proj-a"] = null;
    const sealed = await requestSealedBundle(signer.sealForClaim, body, NONE);
    expect(standInBundleOf(sealed)).toMatchObject({ profile: "proj-a" });
  });

  it("an environment's answer whose setup is null: no setup", async () => {
    signer.setupFor["proj-a"] = null;
    const { kept, use } = keeping();
    await expect(requestSealedBundle(signer.sealForClaim, body, use)).rejects.toThrow(/returned no setup for this environment/);
    expect(kept).toEqual([]);
  });

  it("a built-in's or a shared sandbox's answer with a setup: no bundle", async () => {
    signer.setupFor["proj-a"] = SETUP;
    const err = (await requestSealedBundle(signer.sealForClaim, body, NONE).catch((e: unknown) => e)) as Error;
    expect(err).toBeInstanceOf(GitScopeSignerError);
    expect(err.message).toMatch(/returned a setup for a profile that takes none from the vault; the sandbox for profile "proj-a" was not created\.$/);
  });

  it("the problem names the member, never its value", () => {
    const checked = checkVaultSetup({ ...SETUP, workDir: 7, defaultBranch: "secret-looking-value" });
    expect(checked).toEqual({ ok: false, problem: "an unusable setup for this environment (at workDir)" });
  });

  it("sealedBundleForProfile keeps the setup before it gives kata-sdk the bundle", async () => {
    signer.setupFor["proj-a"] = SETUP;
    const { kept, use } = keeping();
    const hook = sealedBundleForProfile("proj-a", signer.sealForClaim, use);
    const sealed = await hook({ claimName: body.claim, namespace: body.ns, template: body.tpl, endTime: new Date(body.exp * 1000) });
    expect(standInBundleOf(sealed)).toMatchObject({ profile: "proj-a" });
    expect(kept).toHaveLength(1);
    expect(kept[0]!.workDir).toBe("/workspace/app");
  });
});

describe("the signed list's entries, read for what the agent is told", () => {
  const signer = fakeSigner();

  it("are the bundle's repos with their access", async () => {
    signer.reposFor["proj-a"] = [APP, { repo: "example.test/acme/lib", access: "r" }];
    const sealed = await requestSealedBundle(signer.sealForClaim, body, NONE);
    expect(signedEntriesOf(sealed)).toEqual([APP, { repo: "example.test/acme/lib", access: "r" }]);
  });

  it("keep the branches the vault signed for a read and write repository", () => {
    const bundle = (repos: unknown[]) => Buffer.from(JSON.stringify({ repos })).toString("base64");
    expect(signedEntriesOf(bundle([{ repo: "a/b", access: "rw", push: ["dev", "fix/*"] }, { repo: "a/c", access: "r" }]))).toEqual([
      { repo: "a/b", access: "rw", push: ["dev", "fix/*"] },
      { repo: "a/c", access: "r" },
    ]);
    // what the gateway would refuse the whole bundle for: a list on "r", an empty one, a branch twice, one it never takes
    for (const entry of [
      { repo: "a/b", access: "r", push: ["dev"] },
      { repo: "a/b", access: "rw", push: [] },
      { repo: "a/b", access: "rw", push: ["dev", "dev"] },
      { repo: "a/b", access: "rw", push: ["main"] },
      { repo: "a/b", access: "rw", push: ["*"] },
      { repo: "a/b", access: "rw", push: "dev" },
    ]) {
      expect(signedEntriesOf(bundle([entry])), JSON.stringify(entry)).toBeUndefined();
    }
  });

  it("are none when the bundle can't be read, or holds an entry of another form", () => {
    expect(signedEntriesOf("not base64!")).toBeUndefined();
    expect(signedEntriesOf(Buffer.from("[]").toString("base64"))).toBeUndefined();
    expect(signedEntriesOf(Buffer.from(JSON.stringify({ repos: [{ repo: "a/b", access: "admin" }] })).toString("base64"))).toBeUndefined();
  });
});

describe("isSafeGitRef: a branch name the runtime puts in a git command", () => {
  it.each(["main", "claw/fix-1", "release-2.0", "feature/a_b"])("takes %s", (ref) => expect(isSafeGitRef(ref)).toBe(true));
  it.each(["", "-x", "a..b", "a//b", "a.", "a/", "main;echo x", "$(x)", "a b", "x".repeat(256)])("refuses %j", (ref) => expect(isSafeGitRef(ref)).toBe(false));
});

describe("the shared read-only sandboxes' profile keys", () => {
  it("are one list, used by the runtime and by claw-auth", () => {
    expect(SHARED_SANDBOX_PROFILE_KEYS).toEqual(["sbx-git", "sbx-git-public"]);
    for (const key of SHARED_SANDBOX_PROFILE_KEYS) expect(isSharedSandboxProfileKey(key)).toBe(true);
    for (const key of ["sbx-git-like", "sbx-git-", "SBX-GIT", "xyne-spaces", "", undefined, 5]) expect(isSharedSandboxProfileKey(key)).toBe(false);
  });
});
