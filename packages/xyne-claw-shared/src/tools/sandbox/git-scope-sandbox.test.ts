/**
 * End to end through the real sandbox tools and the real kata-sdk client:
 * claims go to a fake Kubernetes API (via KUBECONFIG), commands to a fake
 * sandbox router, and seal-for-claim to a TEST ONLY stand-in for the data plane
 * (base64 of plain JSON, with no signature).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { SHARED_SANDBOX_PROFILE_KEY } from "./shared-profile-keys.js";
import { REPO_CONFIGS, SBX_GIT } from "./repo-configs.js";
import { BUILT_IN_NO_PUSH_NOTE, NOTHING_TO_PUSH_NOTE, PUSH_BRANCHES_NOTE, PUSH_UNKNOWN_NOTE, makeRepoSetupTool, sandboxCreate, sandboxListProfiles, sandboxPushText, sandboxRepoSetup, sandboxRun, type RepoSetupConfig } from "./tools.js";
import { fakeSigner, standInBundleOf, startFakeK8s, startFakeRouter, type ClaimBody, type FakeK8s, type FakeRouter, type SealForClaimBodySeen } from "./__tests__/fakes.js";

/** The only annotation the gateway reads: the claim's signed bundle. */
const ANNOTATION = "xyne.ai/sealed-credentials";
const REPO_URL = "ssh://git@example.test/acme/app.git";

function profile(slug: string, extra: Partial<RepoSetupConfig> = {}): RepoSetupConfig {
  return {
    slug,
    name: slug,
    description: slug,
    repoUrl: REPO_URL,
    defaultBranch: "main",
    workDir: "/workspace/app",
    template: "test-tpl",
    steps: [],
    ...extra,
  };
}

const PROFILES: Record<string, RepoSetupConfig> = {
  "proj-a": profile("sandbox-proj-a-setup"),
  "proj-b": profile("sandbox-proj-b-setup"),
  "proj-aux": profile("sandbox-proj-aux-setup", {
    repoUrl: "ssh://git@example.test/acme/aux-app.git",
    template: "test-aux-tpl",
    auxRepos: [{ name: "lib", url: "ssh://git@example.test/acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }],
  }),
};

/** What the vault stand-in answers beside an environment's list: its setup, here the same as claw-auth's copy. */
function vaultSetupOf(config: RepoSetupConfig): Record<string, unknown> {
  const { repoUrl, defaultBranch, workDir, steps, auxRepos } = config;
  return { repoUrl, defaultBranch, cloneDepth: 1, workDir, steps, ...(auxRepos ? { auxRepos } : {}) };
}

// built-ins of this build (the deployed list of built-ins is not this repo's): one with no repository, one with one
const NO_REPO_BUILT_IN = Object.keys(REPO_CONFIGS).find((key) => !REPO_CONFIGS[key]!.repoUrl)!;
const REPO_BUILT_IN = Object.keys(REPO_CONFIGS).find((key) => REPO_CONFIGS[key]!.repoUrl)!;
/** What claw-auth answers for this run: its org's environments, and the two built-ins above switched on for it (which
 * built-ins a run has is claw-auth's; their setup is the runtime's own code). */
const RUN_LIST: Record<string, RepoSetupConfig> = { ...PROFILES, [NO_REPO_BUILT_IN]: REPO_CONFIGS[NO_REPO_BUILT_IN]!, [REPO_BUILT_IN]: REPO_CONFIGS[REPO_BUILT_IN]! };

let k8s: FakeK8s;
let router: FakeRouter;
const signer = fakeSigner();
let conversation = 0;

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  k8s.useAsKubeconfig();
  setRepoConfigLoader(async () => RUN_LIST);
  for (const [key, config] of Object.entries(PROFILES)) signer.setupFor[key] = vaultSetupOf(config);
  signer.setupFor["proj-named"] = vaultSetupOf(PROFILES["proj-a"]!);
  // the lists the vault stand-in signs: proj-a's and proj-named's repo can be pushed
  signer.reposFor["proj-a"] = [{ repo: "example.test/acme/app", access: "rw" }];
  signer.reposFor["proj-named"] = [{ repo: "example.test/acme/app", access: "rw" }];
});
afterAll(async () => {
  setRepoConfigLoader(null);
  // Sessions destroy their claims when the worker exits (SIGTERM handler), so
  // the fake Kubernetes API stays up (unref'd) until then.
  k8s.unref();
  await router.close();
});
beforeEach(() => {
  signer.sealMode = "seal";
  router.refuseFetch = null;
  router.sharedRepoState = null;
  router.jobStatus = null;
  router.execute = null;
});

/** A fresh chat in a data plane run; `meta` adds to it. */
function chat(meta: Record<string, string> = {}): ToolExecutionContext {
  conversation += 1;
  return {
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: "user-1", conversationId: `conv-${conversation}`, agentSlug: "test-agent", orgId: "org-a", ...meta },
    sessionId: `run-${conversation}`,
    sealForClaim: signer.sealForClaim,
  };
}

/** The repository of the profiles proj-a and proj-b, as an entry of a shared sandbox's list. */
const SHARED_APP = { name: "app", url: REPO_URL, defaultBranch: "main", workDir: "/workspace/app" };

function claimsSince(n: number): ClaimBody[] {
  return k8s.claims().slice(n);
}

/**
 * Runs fn as a deployment that has a profile for the shared read-only sandbox would: the profiles
 * the runtime gets from claw-auth hold one under that key with no workspace owner. Nothing is added
 * to the profiles in code, so this is also the case where no profile ships in code at all.
 */
async function withSharedSandboxBuiltIn<T>(fn: () => Promise<T>): Promise<T> {
  // it holds the repository of the profiles proj-a and proj-b: a run is only routed to a shared sandbox that has what it asked for
  const { repoUrl: _none, ...shared } = profile("sandbox-sbx-git-setup", { template: SBX_GIT.template, workDir: "/workspace", auxRepos: [SHARED_APP] });
  setRepoConfigLoader(async () => ({ ...PROFILES, [SHARED_SANDBOX_PROFILE_KEY]: shared }));
  try {
    return await fn();
  } finally {
    setRepoConfigLoader(async () => RUN_LIST);
  }
}

/** The claim was created with the bundle signed for `profileKey` and exactly this claim on it, and nothing else. */
function expectVerifiedList(claim: ClaimBody, profileKey: string) {
  expect(Object.keys(claim.metadata.annotations ?? {})).toEqual([ANNOTATION]);
  const bundle = standInBundleOf(claim.metadata.annotations?.[ANNOTATION]);
  expect(bundle).toMatchObject({ profile: profileKey, ns: "test-ns", claim: claim.metadata.name, tpl: claim.spec.sandboxTemplateRef.name });
  // the list ends at the claim's end time, rounded up to a whole second
  expect(bundle!.exp).toBe(Math.ceil(Date.parse(claim.spec.lifecycle.shutdownTime) / 1000));
}

describe("sandbox-create", () => {
  it("with no profile: no list requested, claim carries no annotation", async () => {
    const before = k8s.claimBodies.length;
    const asked = signer.seals.length;
    const out = await sandboxCreate.execute({}, chat());
    expect(JSON.parse(out).status).toBe("ready");
    const [claim] = claimsSince(before);
    expect(claimsSince(before)).toHaveLength(1);
    expect(claim!.metadata.annotations).toBeUndefined();
    expect(Object.keys(claim!.metadata)).toEqual(["name", "namespace"]);
    expect(claim!.spec.sandboxTemplateRef.name).toBe("kata-workspace-template");
    expect(signer.seals.length).toBe(asked);
  });

  it("with a template named by the agent and no profile: no annotation", async () => {
    const before = k8s.claimBodies.length;
    await sandboxCreate.execute({ template: "kata-workspace-template" }, chat());
    expect(claimsSince(before)[0]!.metadata.annotations).toBeUndefined();
  });

  it("with a pinned profile: the claim carries a list that verifies for it", async () => {
    const before = k8s.claimBodies.length;
    signer.reposFor["proj-a"] = [{ repo: "example.test/acme/app", access: "rw" }];
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(JSON.parse(out).status).toBe("ready");
    const claims = claimsSince(before);
    expect(claims).toHaveLength(1);
    expectVerifiedList(claims[0]!, "proj-a");
  });

  it("a profile the model names is ignored: only the agent's pin decides", async () => {
    const before = k8s.claimBodies.length;
    await sandboxCreate.execute({ repoUrl: REPO_URL, profile: "proj-b" }, chat({ sandboxRepo: "proj-a" }));
    expectVerifiedList(claimsSince(before)[0]!, "proj-a");
  });

  it("the data plane refuses the seal: no claim, its reason is in the error", async () => {
    signer.sealMode = "refuse";
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/^Error: The git bundle seal \(data plane\) refused or could not be reached: .*workspace-mismatch/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("the data plane answers something unusable: no claim", async () => {
    signer.sealMode = "garbage";
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/git bundle seal \(data plane\) returned an unusable answer/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("a run with no data plane run: no claim", async () => {
    const before = k8s.claimBodies.length;
    const { sealForClaim: _none, ...noPlane } = chat({ sandboxRepo: "proj-a" });
    const out = await sandboxCreate.execute({}, noPlane);
    expect(out).toMatch(/git bundle seal \(data plane\) cannot be asked from this run/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("the list is signed before the claim exists, the runtime sends none, and the claim is created with the vault's bundle", async () => {
    const before = k8s.claimBodies.length;
    const seals = signer.seals.length;
    let claimsWhenAsked = -1;
    const ctx = {
      ...chat({ sandboxRepo: "proj-a" }),
      sealForClaim: (body: SealForClaimBodySeen) => {
        claimsWhenAsked = k8s.claimBodies.length;
        return signer.sealForClaim(body);
      },
    };
    const out = await sandboxCreate.execute({}, ctx);
    expect(JSON.parse(out).status).toBe("ready");
    const [claim] = claimsSince(before);
    expect(signer.seals.slice(seals)).toEqual([
      { profileKey: "proj-a", ns: "test-ns", claim: claim!.metadata.name, tpl: claim!.spec.sandboxTemplateRef.name, exp: expect.any(Number) },
    ]);
    expect(claimsWhenAsked).toBe(before);
    expectVerifiedList(claim!, "proj-a");
    // a claim is never changed once it is made
    expect(k8s.changes).toEqual([]);
  });

  it("profile switch in one chat makes a new claim; same profile or no profile reuses", async () => {
    const ctxA = chat({ sandboxRepo: "proj-a" });
    const before = k8s.claimBodies.length;
    const first = JSON.parse(await sandboxCreate.execute({}, ctxA));
    const again = JSON.parse(await sandboxCreate.execute({}, ctxA));
    expect(again).toMatchObject({ sessionId: first.sessionId, reused: true });
    const noProfile = JSON.parse(await sandboxCreate.execute({}, { ...ctxA, meta: { ...ctxA.meta!, sandboxRepo: "" } }));
    expect(noProfile).toMatchObject({ sessionId: first.sessionId, reused: true });
    const ctxB = { ...ctxA, meta: { ...ctxA.meta!, sandboxRepo: "proj-b" } };
    const switched = JSON.parse(await sandboxCreate.execute({}, ctxB));
    expect(switched.sessionId).not.toBe(first.sessionId);
    const claims = claimsSince(before);
    expect(claims).toHaveLength(2);
    expectVerifiedList(claims[0]!, "proj-a");
    expectVerifiedList(claims[1]!, "proj-b");
  });
});

describe("sandbox-run one-shot", () => {
  it("pinned: the one-shot claim carries the profile's list", async () => {
    const before = k8s.claimBodies.length;
    const out = await sandboxRun.execute({ cmd: "echo hi" }, chat({ sandboxRepo: "proj-a" }));
    expect(JSON.parse(out).exitCode).toBe(0);
    const claims = claimsSince(before);
    expect(claims).toHaveLength(1);
    expectVerifiedList(claims[0]!, "proj-a");
  });

  it("no profile: no annotation", async () => {
    const before = k8s.claimBodies.length;
    await sandboxRun.execute({ cmd: "echo hi" }, chat());
    expect(claimsSince(before)[0]!.metadata.annotations).toBeUndefined();
  });

  it("pinned and the data plane refuses: no claim, error names it", async () => {
    signer.sealMode = "refuse";
    const before = k8s.claimBodies.length;
    const out = await sandboxRun.execute({ cmd: "echo hi" }, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/git bundle seal \(data plane\) refused or could not be reached/);
    expect(k8s.claimBodies.length).toBe(before);
  });
});

describe("sandbox-repo-setup", () => {
  // the profile is the agent's pin; a later call in the same chat with another pin is a changed pin
  const setup = (ctx: ToolExecutionContext, profileKey: string) =>
    sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, { ...ctx, meta: { ...ctx.meta!, sandboxRepo: profileKey } });

  it("profile A then A in one chat: one claim, reused", async () => {
    const ctx = chat();
    const before = k8s.claimBodies.length;
    const first = JSON.parse(await setup(ctx, "proj-a"));
    const second = JSON.parse(await setup(ctx, "proj-a"));
    expect(second).toMatchObject({ sessionId: first.sessionId, reused: true });
    const claims = claimsSince(before);
    expect(claims).toHaveLength(1);
    expectVerifiedList(claims[0]!, "proj-a");
    expect(second.log.join("\n")).toContain("Checked out feat/x on existing session.");
  }, 30_000);

  it("profile A then B on the same template: two claims, each with its own list", async () => {
    const ctx = chat();
    const before = k8s.claimBodies.length;
    const a = JSON.parse(await setup(ctx, "proj-a"));
    const b = JSON.parse(await setup(ctx, "proj-b"));
    expect(b.sessionId).not.toBe(a.sessionId);
    expect(b.reused).toBeUndefined();
    const claims = claimsSince(before);
    expect(claims.map((c) => c.spec.sandboxTemplateRef.name)).toEqual(["test-tpl", "test-tpl"]);
    expectVerifiedList(claims[0]!, "proj-a");
    expectVerifiedList(claims[1]!, "proj-b");
    expect(b.log.join("\n")).toContain("was created for another profile");
  }, 30_000);

  it("concurrent setups: A + A coalesce onto one claim, A + B get one claim each", async () => {
    const same = chat();
    let before = k8s.claimBodies.length;
    const [a1, a2] = (await Promise.all([setup(same, "proj-a"), setup(same, "proj-a")])).map((r) => JSON.parse(r));
    expect(a1.sessionId).toBe(a2.sessionId);
    expect(claimsSince(before)).toHaveLength(1);

    const mixed = chat();
    before = k8s.claimBodies.length;
    const [a, b] = (await Promise.all([setup(mixed, "proj-a"), setup(mixed, "proj-b")])).map((r) => JSON.parse(r));
    expect(a.sessionId).not.toBe(b.sessionId);
    const profiles = claimsSince(before).map((c) => standInBundleOf(c.metadata.annotations![ANNOTATION])!.profile);
    expect(profiles.sort()).toEqual(["proj-a", "proj-b"]);
  }, 30_000);

  it("a built-in with no repository: gets a list too", async () => {
    expect(NO_REPO_BUILT_IN).toBeDefined();
    const before = k8s.claimBodies.length;
    const out = JSON.parse(await sandboxRepoSetup.execute({}, chat({ sandboxRepo: NO_REPO_BUILT_IN })));
    expect(out.status).toBe("ready");
    expectVerifiedList(claimsSince(before)[0]!, NO_REPO_BUILT_IN);
  });

  it("the data plane refuses: error names it, no claim, no read-only fallback", async () => {
    signer.sealMode = "refuse";
    const before = k8s.claimBodies.length;
    const out = await setup(chat(), "proj-a");
    expect(out).toMatch(/^Error: The git bundle seal \(data plane\) refused or could not be reached/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  // This PR does not change how repo setup treats a failed git fetch. These two pin that down.
  it("an extra repo whose fetch fails is still only a warning: setup finishes", async () => {
    const auxSetup = (ctx: ToolExecutionContext) =>
      sandboxRepoSetup.execute({ write: true, branchName: "feat/y" }, { ...ctx, meta: { ...ctx.meta!, sandboxRepo: "proj-aux" } });
    const ok = JSON.parse(await auxSetup(chat()));
    expect(ok.log.join("\n")).toContain("Aux lib: on main");
    router.refuseFetch = { exitCode: 128, stderr: "fatal: repository not allowed\n", match: "/workspace/lib" };
    const out = JSON.parse(await auxSetup(chat()));
    expect(out.sessionId).toBeTypeOf("string");
    expect(out.log.join("\n")).toContain("Aux lib: WARN main checkout failed (exit 128); leaving on baked default.");
  }, 30_000);

  it("a reused sandbox whose fetch fails is still returned, as before, and its log says the checkout failed", async () => {
    const ctx = chat();
    const first = JSON.parse(await setup(ctx, "proj-a"));
    expect(first.sessionId).toBeTypeOf("string");
    router.refuseFetch = { exitCode: 1, stderr: "fatal: could not read from remote repository.\n" };
    const again = JSON.parse(await setup(ctx, "proj-a"));
    expect(again.sessionId).toBe(first.sessionId);
    const log = again.log.join("\n");
    expect(log).toContain("Checkout of feat/x failed (exit 1): fatal: could not read from remote repository. — the sandbox is not on feat/x (continuing anyway).");
    expect(log).not.toContain("Checked out feat/x on existing session.");
  }, 30_000);

  it("sbx-git: with no profile of its own (one without a workspace owner), the shared read-only sandbox is not created, even when a workspace has a profile of that name", async () => {
    // a workspace's own profile that carries the shared sandbox's key, on the shared sandbox's template
    setRepoConfigLoader(async () => ({
      ...PROFILES,
      [SHARED_SANDBOX_PROFILE_KEY]: { ...profile("sandbox-sbx-git-setup", { template: SBX_GIT.template }), workspaceId: "ws-a" },
    }));
    try {
      const claimsBefore = k8s.claimBodies.length;
      const askedBefore = signer.seals.length;
      const out = await sandboxRepoSetup.execute({ repoName: "proj-a" }, chat({ eventType: "automation", workspaceId: "ws-a" }));
      expect(out).toMatch(/^Error: The shared read-only sandbox has no profile "sbx-git" of its own yet/);
      expect(k8s.claimBodies.length).toBe(claimsBefore);
      expect(signer.seals.length).toBe(askedBefore);
    } finally {
      setRepoConfigLoader(async () => RUN_LIST);
    }
  });

  it("sbx-git: with its own profile (no workspace owner, and none in code), the shared read-only sandbox gets that profile's list", async () => {
    await withSharedSandboxBuiltIn(async () => {
      const before = k8s.claimBodies.length;
      const out = await sandboxRepoSetup.execute({ repoName: "proj-a" }, chat({ eventType: "automation" }));
      expect(out).not.toMatch(/^Error/);
      const claims = claimsSince(before);
      expect(claims).toHaveLength(1);
      expect(claims[0]!.spec.sandboxTemplateRef.name).toBe(SBX_GIT.template);
      expectVerifiedList(claims[0]!, SHARED_SANDBOX_PROFILE_KEY);
    });
  });

  it("a chat that is later pointed at the shared read-only sandbox does not get it back as its profile's sandbox", async () => {
    await withSharedSandboxBuiltIn(async () => {
      const ctx = chat();
      const first = JSON.parse(await setup(ctx, "proj-a"));
      expect(first.sessionId).toBeTypeOf("string");
      // a read-only run in the SAME chat: the chat is now pointed at the shared sbx-git sandbox
      const readOnly: ToolExecutionContext = { ...ctx, meta: { ...ctx.meta, eventType: "automation" } };
      expect(await sandboxRepoSetup.execute({ repoName: "proj-a" }, readOnly)).not.toMatch(/^Error/);
      const sharedSandboxes = new Set(
        k8s.claims().filter((c) => c.spec.sandboxTemplateRef.name === SBX_GIT.template).map((c) => `sbx-${c.metadata.name}`),
      );
      expect(sharedSandboxes.size).toBeGreaterThan(0);
      const jobsBefore = router.jobs.length;
      // the profile is asked for again: it must get a sandbox of its own, and nothing may run in the shared one
      const again = JSON.parse(await setup(ctx, "proj-a"));
      expect(again.sessionId).toBeTypeOf("string");
      expect(sharedSandboxes.has(again.sessionId)).toBe(false);
      expect(router.jobs.slice(jobsBefore).filter((j) => sharedSandboxes.has(j.sandbox))).toEqual([]);
    });
  }, 60_000);
});

describe("what a sandbox may push, in sandbox-repo-setup's answer", () => {
  const setup = (meta: Record<string, string>, ctx = chat()) =>
    sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, { ...ctx, meta: { ...ctx.meta!, ...meta } });
  // a branch name with a tag in it (claw/<10 hex>/...): no agent text names one any more
  const TAGGED = /claw\/(<tag>|[0-9a-f]{10})\//;

  it("a sandbox of a profile that is not built in: claw/<short-name>, on a new and on a reused sandbox", async () => {
    const ctx = chat();
    const first = JSON.parse(await setup({ sandboxRepo: "proj-a" }, ctx));
    expect(first.push).toBe(PUSH_BRANCHES_NOTE);
    expect(first.push).toContain("Branches you can push: claw/<short-name> only");
    expect(first.push).toContain("never main, master or a release* branch");
    expect(first.push).toContain("can only read is fetch only");
    expect(first.push).not.toMatch(TAGGED);
    const again = JSON.parse(await setup({ sandboxRepo: "proj-a" }, ctx));
    expect(again).toMatchObject({ sessionId: first.sessionId, reused: true, push: first.push });
  }, 30_000);

  it("a delegated agent, which gets no primer to learn it from: the same note", async () => {
    const parent = chat();
    // the meta a delegated agent's tools get (run.ts runNested): the parent's user and conversation, its own name and pin
    const callee = { userId: parent.meta!["userId"]!, agentSlug: "delegated-agent", conversationId: parent.meta!["conversationId"]!, sandboxRepo: "proj-a" };
    const out = JSON.parse(await sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, { ...parent, meta: callee }));
    expect(out.push).toBe(PUSH_BRANCHES_NOTE);
  }, 30_000);

  it("a profile that names branches: still claw/<short-name> only, as the vault signs none of them", async () => {
    const named = { ...PROFILES["proj-a"]!, pushBranches: { "example.test/acme/app": ["dev"] } };
    setRepoConfigLoader(async () => ({ ...PROFILES, "proj-named": named }));
    try {
      const out = JSON.parse(await setup({ sandboxRepo: "proj-named" }));
      expect(out.push).toBe(PUSH_BRANCHES_NOTE);
      expect(out.push).not.toContain("dev");
      expect(out.push).not.toContain("example.test/acme/app");
    } finally {
      setRepoConfigLoader(async () => RUN_LIST);
    }
  }, 30_000);

  it("a built-in profile's sandbox: nothing can be pushed, and it is told so", async () => {
    // a built-in with a repository, as this build's code has it
    expect(REPO_BUILT_IN).toBeDefined();
    signer.reposFor[REPO_BUILT_IN] = [{ repo: "example.test/acme/built-in", access: "r" }];
    const out = JSON.parse(await setup({ sandboxRepo: REPO_BUILT_IN }));
    expect(out.push).toBe(BUILT_IN_NO_PUSH_NOTE);
    expect(out.push).toContain("cannot push");
    expect(out.push).not.toContain("claw/");
  }, 60_000);

  it("a sandbox whose signed list has a fetch-only repository: it is named, from the list", async () => {
    signer.reposFor["proj-aux"] = [
      { repo: "example.test/acme/aux-app", access: "rw" },
      { repo: "example.test/acme/lib", access: "r" },
    ];
    try {
      const ctx = chat();
      const auxSetup = () => sandboxRepoSetup.execute({ write: true, branchName: "feat/y" }, { ...ctx, meta: { ...ctx.meta!, sandboxRepo: "proj-aux" } });
      const first = JSON.parse(await auxSetup());
      expect(first.push).toBe(`${PUSH_BRANCHES_NOTE} Fetch only in this sandbox: example.test/acme/lib.`);
      // a reused sandbox: the same list, so the same words
      const again = JSON.parse(await auxSetup());
      expect(again).toMatchObject({ sessionId: first.sessionId, reused: true, push: first.push });
    } finally {
      delete signer.reposFor["proj-aux"];
    }
  }, 60_000);

  it("a sandbox whose signed list names branches: each repository with exactly its signed branches, claw/<short-name> for one that names none", async () => {
    signer.reposFor["proj-aux"] = [
      { repo: "example.test/acme/aux-app", access: "rw", push: ["dev", "fix/*"] },
      { repo: "example.test/acme/lib", access: "rw" },
    ];
    try {
      const ctx = chat();
      const auxSetup = () => sandboxRepoSetup.execute({ write: true, branchName: "dev" }, { ...ctx, meta: { ...ctx.meta!, sandboxRepo: "proj-aux" } });
      const first = JSON.parse(await auxSetup());
      expect(first.push).toBe(
        "Branches you can push, by repository (a name ending in * stands for any branch that starts so): example.test/acme/aux-app: dev, fix/*; example.test/acme/lib: claw/<short-name> only. " +
          "Never main, master or a release* branch, and no tag; the git gateway refuses any other. A repository this sandbox can only read is fetch only: nothing can be pushed to it.",
      );
      expect(first.push).not.toMatch(TAGGED);
      const again = JSON.parse(await auxSetup());
      expect(again).toMatchObject({ sessionId: first.sessionId, reused: true, push: first.push });
    } finally {
      delete signer.reposFor["proj-aux"];
    }
  }, 60_000);

  it("sandboxPushText: the signed branches replace claw/<short-name>, and only on a read and write repository", () => {
    expect(sandboxPushText("proj-a", [{ repo: "a/b", access: "rw", push: ["claw/*", "dev"] }])).toContain("a/b: claw/*, dev.");
    expect(sandboxPushText("proj-a", [{ repo: "a/b", access: "rw" }])).toBe(PUSH_BRANCHES_NOTE);
    expect(sandboxPushText("proj-a", [{ repo: "a/b", access: "rw", push: [] }])).toBe(PUSH_BRANCHES_NOTE);
    expect(sandboxPushText("proj-a", [{ repo: "a/b", access: "r" }])).toBe(`${NOTHING_TO_PUSH_NOTE} Fetch only in this sandbox: a/b.`);
    const mixed = sandboxPushText("proj-a", [
      { repo: "a/b", access: "rw", push: ["dev"] },
      { repo: "a/c", access: "r" },
    ]);
    expect(mixed).toContain("a/b: dev.");
    expect(mixed).not.toContain("a/c:");
    expect(mixed.endsWith(" Fetch only in this sandbox: a/c.")).toBe(true);
    expect(sandboxPushText(REPO_BUILT_IN, [{ repo: "a/b", access: "rw", push: ["dev"] }])).toBe(BUILT_IN_NO_PUSH_NOTE);
  });

  it("a sandbox whose signed list gives nothing write access: nothing can be pushed, and it is told which", async () => {
    signer.reposFor["proj-b"] = [{ repo: "example.test/acme/app", access: "r" }];
    try {
      const out = JSON.parse(await setup({ sandboxRepo: "proj-b" }));
      expect(out.push).toBe(`${NOTHING_TO_PUSH_NOTE} Fetch only in this sandbox: example.test/acme/app.`);
      expect(out.push).toContain("open no pull request");
      expect(out.push).not.toContain("claw/");
    } finally {
      delete signer.reposFor["proj-b"];
    }
  }, 30_000);

  it("a sandbox whose signed list's entries cannot be read here: it is told which can be pushed is not known and git-gateway decides, never that it can push", async () => {
    // an entry the runtime does not know how to read; git-gateway reads the signed list itself
    signer.reposFor["proj-b"] = [{ repo: "example.test/acme/app", access: "admin" as "r" }];
    try {
      const out = JSON.parse(await setup({ sandboxRepo: "proj-b" }));
      expect(out.push).toBe(PUSH_UNKNOWN_NOTE);
      expect(out.push).toContain("Which repositories this sandbox can push is not known here");
      expect(out.push).toContain("The git gateway decides");
      expect(out.push).not.toContain("Branches you can push");
    } finally {
      delete signer.reposFor["proj-b"];
    }
  }, 30_000);

  it("a sandbox with no repository: nothing about pushing", async () => {
    const out = JSON.parse(await sandboxRepoSetup.execute({}, chat({ sandboxRepo: NO_REPO_BUILT_IN })));
    expect(out.status).toBe("ready");
    expect(out.push).toBeUndefined();
  });

  it("the tools tell the model to name its branch claw/<short-name>, with no tag, and where the answer says what it may push", () => {
    const branchNameOf = (tool: { inputSchema: unknown }) =>
      (tool.inputSchema as { properties: Record<string, { description: string }> }).properties["branchName"]!.description;
    const generic = branchNameOf(sandboxRepoSetup);
    expect(generic).toContain("Name a new branch claw/<short-name>, unless the answer's `push` names other branches for the repository: then one of those.");
    expect(generic).toContain("The answer's `push` says which branches this sandbox can push (none for a built-in profile)");
    const own = branchNameOf(makeRepoSetupTool(PROFILES["proj-a"]!, "proj-a"));
    expect(own).toContain("e.g. claw/my-feature");
    expect(own).toContain("The answer's `push` says which branches this sandbox can push");
    for (const text of [generic, own]) {
      expect(text).not.toMatch(TAGGED);
      expect(text).not.toContain("tag");
    }
  });
});

describe("one sandbox, one Claw org", () => {
  it("never gives an org the sandbox of another, also with the same conversation id and the same agent name", async () => {
    signer.reposFor["proj-a"] = [{ repo: "example.test/acme/app", access: "rw" }];
    const same = { sandboxRepo: "proj-a", conversationId: "conv-two-orgs", agentSlug: "reviewer" };
    const { sessionId } = JSON.parse(await sandboxCreate.execute({}, chat(same))) as { sessionId: string };
    const before = k8s.claimBodies.length;
    for (const orgId of ["org-b", ""]) {
      const theirs = { ...same, orgId, userId: "user-2" };
      expect(await sandboxCreate.execute({}, chat(theirs)), orgId).toContain("not authorized");
      expect(await sandboxRun.execute({ command: "cat /workspace/app/secret", sessionId }, chat(theirs)), orgId).toMatch(/^Error/);
    }
    expect(k8s.claimBodies.length).toBe(before);
    // another person of the same org goes on with it, as before
    expect(JSON.parse(await sandboxCreate.execute({}, chat({ ...same, userId: "user-2" })))).toMatchObject({ sessionId, reused: true });
  });
});

describe("no profile, no template choice", () => {
  it("sandbox-create: a template named by the model with no profile is refused, and no sandbox is made", async () => {
    // "test-tpl" is the template of profiles proj-a and proj-b; "made-up-template" is no profile's
    for (const template of ["test-tpl", "test-aux-tpl", "made-up-template"]) {
      const before = k8s.claimBodies.length;
      const asked = signer.seals.length;
      const out = await sandboxCreate.execute({ template }, chat());
      expect(out, template).toMatch(/^Error: A sandbox with no profile can only use a template that holds no code \(kata-workspace-template, kata-workspace-docker-dev-template, agent-workspace-browser-template\)/);
      expect(out, template).toContain(`"${template}"`);
      expect(k8s.claimBodies.length, template).toBe(before);
      expect(signer.seals.length, template).toBe(asked);
    }
  });

  it("sandbox-create: with no profile the plain template still works, named or not", async () => {
    for (const params of [{}, { template: "kata-workspace-template" }]) {
      const before = k8s.claimBodies.length;
      expect(JSON.parse(await sandboxCreate.execute(params, chat())).status).toBe("ready");
      const [claim] = claimsSince(before);
      expect(claim!.spec.sandboxTemplateRef.name).toBe("kata-workspace-template");
      expect(claim!.metadata.annotations).toBeUndefined();
    }
  });

  it("sandbox-create: with no profile the other templates that hold no code can be named, and the sandbox is made on that template with no list", async () => {
    for (const template of ["kata-workspace-docker-dev-template", "agent-workspace-browser-template"]) {
      const before = k8s.claimBodies.length;
      const asked = signer.seals.length;
      expect(JSON.parse(await sandboxCreate.execute({ template }, chat())).status, template).toBe("ready");
      const [claim] = claimsSince(before);
      expect(claim!.spec.sandboxTemplateRef.name, template).toBe(template);
      expect(claim!.metadata.annotations, template).toBeUndefined();
      // no profile, so no list is asked for
      expect(signer.seals.length, template).toBe(asked);
    }
  });

  it("with a profile in play the profile's own template is used, whatever name the model passes", async () => {
    const before = k8s.claimBodies.length;
    signer.reposFor["proj-a"] = [{ repo: "example.test/acme/app", access: "rw" }];
    expect(JSON.parse(await sandboxCreate.execute({ template: "test-aux-tpl" }, chat({ sandboxRepo: "proj-a" }))).status).toBe("ready");
    const [claim] = claimsSince(before);
    expect(claim!.spec.sandboxTemplateRef.name).toBe("test-tpl");
    expectVerifiedList(claim!, "proj-a");
  });

  it("a platform default that is not a template known to hold no code is refused for a sandbox with no profile, in both tools", async () => {
    const onTeamTemplate = (meta: Record<string, string> = {}): ToolExecutionContext => {
      const ctx = chat(meta);
      return { ...ctx, config: { ...ctx.config, KATA_TEMPLATE: "test-tpl" } };
    };
    const before = k8s.claimBodies.length;
    expect(await sandboxCreate.execute({}, onTeamTemplate())).toMatch(/^Error: A sandbox with no profile can only use a template that holds no code/);
    expect(await sandboxRun.execute({ cmd: "echo hi" }, onTeamTemplate())).toMatch(/^Error: A sandbox with no profile can only use a template that holds no code/);
    expect(k8s.claimBodies.length).toBe(before);
    // a profile's sandbox does not depend on that default
    expect(JSON.parse(await sandboxRun.execute({ cmd: "echo hi" }, onTeamTemplate({ sandboxRepo: "proj-a" }))).exitCode).toBe(0);
    expect(claimsSince(before)).toHaveLength(1);
  });
});

describe("a shared read-only sandbox's own profile is not a profile for the normal path", () => {
  const SHARED_KEYS = [SHARED_SANDBOX_PROFILE_KEY, "sbx-git-public"];
  /** The profiles as a deployment that has both shared lists gives them to the runtime: no workspace owner on either. */
  async function withBothSharedProfiles<T>(fn: () => Promise<T>): Promise<T> {
    const { repoUrl: _none, ...shared } = profile("sandbox-sbx-git-setup", { template: SBX_GIT.template, workDir: "/workspace", auxRepos: [SHARED_APP] });
    const publicRepo = { name: "pub", url: "https://example.test/open/pub.git", defaultBranch: "main", workDir: "/workspace/pub" };
    setRepoConfigLoader(async () => ({ ...PROFILES, "sbx-git": shared, "sbx-git-public": { ...shared, template: "sbx-git-public-template", auxRepos: [publicRepo] } }));
    try {
      return await fn();
    } finally {
      setRepoConfigLoader(async () => RUN_LIST);
    }
  }

  it.each(SHARED_KEYS)("%s: refused by sandbox-create, sandbox-run and sandbox-repo-setup; no sandbox, no list asked for", async (key) => {
    await withBothSharedProfiles(async () => {
      const before = k8s.claimBodies.length;
      const asked = signer.seals.length;
      const refusal = new RegExp(`^Error: Sandbox profile "${key}" is the repo list of the shared read-only sandbox`);
      expect(await sandboxCreate.execute({}, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(await sandboxRun.execute({ cmd: "echo hi" }, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({ repoName: key, write: true, branchName: "feat/x" }, chat())).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({ repoName: key }, chat())).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({}, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(k8s.claimBodies.length).toBe(before);
      expect(signer.seals.length).toBe(asked);
    });
  });

  it.each(SHARED_KEYS)("%s: an agent pinned to it gets no sandbox with its list, even when a repoUrl names another profile", async (key) => {
    await withBothSharedProfiles(async () => {
      const before = k8s.claimBodies.length;
      const asked = signer.seals.length;
      const refusal = new RegExp(`^Error: Sandbox profile "${key}" is the repo list of the shared read-only sandbox`);
      // the repoUrl matches exactly one other profile (proj-aux), so the name checked first is that one;
      // the pin would still decide the profile further down
      const aux = "ssh://git@example.test/acme/aux-app.git";
      expect(await sandboxRepoSetup.execute({ repoUrl: aux }, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({ repoUrl: aux, write: true, branchName: "feat/x" }, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(k8s.claimBodies.length).toBe(before);
      expect(signer.seals.length).toBe(asked);
      // and nothing was claimed with that list on any template
      expect(claimsSince(before).filter((claim) => standInBundleOf(claim.metadata.annotations?.[ANNOTATION])?.profile === key).length).toBe(0);
    });
  });

  it("sandbox-list-profiles shows only the agent's pinned profile, and never a shared one", async () => {
    await withBothSharedProfiles(async () => {
      const listed = JSON.parse(await sandboxListProfiles.execute({}, chat({ sandboxRepo: "proj-a" }))) as { profiles: Array<{ key: string }> };
      expect(listed.profiles.map((p) => p.key)).toEqual(["proj-a"]);
      expect(JSON.parse(await sandboxListProfiles.execute({}, chat()))).toEqual({ profiles: [] });
      for (const key of SHARED_KEYS) expect(await sandboxListProfiles.execute({}, chat({ sandboxRepo: key }))).toMatch(/is the repo list of the shared read-only sandbox/);
    });
  });

  it("the shared sandbox itself still gets its list, for a read-only run", async () => {
    await withBothSharedProfiles(async () => {
      const before = k8s.claimBodies.length;
      const out = await sandboxRepoSetup.execute({ repoName: "proj-a" }, chat({ eventType: "automation" }));
      expect(out).not.toMatch(/^Error/);
      const claims = claimsSince(before);
      expect(claims).toHaveLength(1);
      expectVerifiedList(claims[0]!, SHARED_SANDBOX_PROFILE_KEY);
    });
  });
});

/**
 * A workspace's own environment has on its disk only the repositories its builder could clone with no login (public on
 * GitHub). Setup clones the others through the git gateway; sandbox-create and a one-shot sandbox-run clone nothing and
 * say which are missing. The folders are the vault's (/workspace/<folder>), sent with the claim. The disk here is a
 * folder of this machine standing in for /workspace, and the look at it is run for real with bash.
 */
describe("a workspace profile's repositories that are not on the disk", () => {
  let disk = "";
  let jobsBefore = 0;
  const workspaceProfile = (): RepoSetupConfig => ({
    ...profile("sandbox-ws-env-setup", { repoUrl: "ssh://git@example.test/acme/ws-app.git", template: "ws-env-workspace-template", workDir: "/workspace/ws-app" }),
    auxRepos: [{ name: "lib", url: "https://github.example/acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }],
    workspaceId: "ws-a",
  });
  const inWorkspace = (meta: Record<string, string> = {}) => chat({ sandboxRepo: "ws-env", workspaceId: "ws-a", ...meta });
  /** The jobs this test started that clone into one of ws-env's folders. */
  const clonesSinceStart = (folder: string) => router.jobs.slice(jobsBefore).filter((job) => job.command.startsWith("git clone") && job.command.includes(`'${folder}'`));
  beforeEach(() => {
    disk = mkdtempSync(join(tmpdir(), "ws-env-disk-"));
    jobsBefore = router.jobs.length;
    // the public one is on the disk, the main one is not
    mkdirSync(join(disk, "lib", ".git"), { recursive: true });
    setRepoConfigLoader(async () => ({ ...PROFILES, "ws-env": workspaceProfile() }));
    signer.setupFor["ws-env"] = vaultSetupOf(workspaceProfile());
    // the look at the disk, and a one-shot command after it, really run, with this machine's folder for /workspace
    router.execute = (_sandbox, command) => {
      if (!command.includes("XYNE-SANDBOX-NOT-ON-DISK:")) return undefined;
      const ran = spawnSync("bash", ["-c", command.replaceAll("/workspace/", `${disk}/`)], { encoding: "utf8" });
      const back = (text: string) => text.replaceAll(`${disk}/`, "/workspace/");
      return { stdout: back(ran.stdout), stderr: back(ran.stderr), exit_code: ran.status ?? 1 };
    };
  });
  afterEach(() => {
    setRepoConfigLoader(async () => RUN_LIST);
    delete signer.setupFor["ws-env"];
    router.stdoutFor = null;
    rmSync(disk, { recursive: true, force: true });
  });

  it("sandbox-create clones nothing and says which are not on the disk", async () => {
    const out = JSON.parse(await sandboxCreate.execute({}, inWorkspace()));
    expect(out).toMatchObject({ status: "ready", notOnDisk: ["/workspace/ws-app"] });
    expect(out.note).toContain("call sandbox-repo-setup, which clones the others through the git gateway");
    expect([...clonesSinceStart("/workspace/ws-app"), ...clonesSinceStart("/workspace/lib")]).toEqual([]);
  });

  it("sandbox-create says nothing when every one is on the disk, and a built-in profile's disk is not looked at", async () => {
    mkdirSync(join(disk, "ws-app", ".git"), { recursive: true });
    expect(JSON.parse(await sandboxCreate.execute({}, inWorkspace()))).toEqual({ sessionId: expect.any(String), status: "ready" });
    const sentBefore = router.sent.length;
    await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(router.sent.slice(sentBefore).filter((sent) => sent.kind === "command" && sent.command.includes("XYNE-SANDBOX-NOT-ON-DISK:"))).toEqual([]);
  });

  it("a one-shot sandbox-run runs the command as it was given, and says which are not on the disk", async () => {
    const out = JSON.parse(await sandboxRun.execute({ cmd: "echo hi; echo there >&2" }, inWorkspace()));
    expect(out).toMatchObject({ stdout: "hi\n", stderr: "there\n", exitCode: 0, notOnDisk: ["/workspace/ws-app"] });
    expect(out.notOnDiskNote).toContain("Not on this sandbox's disk: /workspace/ws-app.");
    // a built-in profile's command goes as it is
    const plain = JSON.parse(await sandboxRun.execute({ cmd: "echo hi" }, chat({ sandboxRepo: "proj-a" })));
    expect(plain.notOnDisk).toBeUndefined();
  });

  it("sandbox-repo-setup clones the main one through the gateway at once, with no wait for a clone that never comes, and the extra one is on the disk", async () => {
    router.stdoutFor = (command) => (command === "test -d /workspace/ws-app/.git && echo present || echo missing" ? "missing\n" : undefined);
    const started = Date.now();
    const out = JSON.parse(await sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, inWorkspace()));
    // the 10 minutes a built-in profile waits for its template's own clone are not waited
    expect(Date.now() - started).toBeLessThan(20_000);
    const log = out.log.join("\n");
    expect(log).toContain("The repository is not on this environment's disk (only public GitHub repositories are) — cloning it through the git gateway.");
    expect(log).toMatch(/No baked clone — cloning .*example\.test\/acme\/ws-app\.git \(main\)\.\.\./);
    expect(log).not.toContain("after 10 min");
    expect(clonesSinceStart("/workspace/ws-app").length).toBeGreaterThan(0);
    // the extra repository is on the disk: fetched, not cloned
    expect(log).not.toContain("Aux lib: not on this sandbox's disk");
  }, 30_000);

  it("sandbox-create, then sandbox-repo-setup: the reused sandbox gets the main one cloned through the gateway, then its branch", async () => {
    const ctx = inWorkspace();
    const created = JSON.parse(await sandboxCreate.execute({}, ctx));
    expect(created).toMatchObject({ status: "ready", notOnDisk: ["/workspace/ws-app"] });
    router.stdoutFor = (command) => (command === "test -d /workspace/ws-app/.git && echo present || echo missing" ? "missing\n" : undefined);
    const out = JSON.parse(await sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, ctx));
    expect(out).toMatchObject({ sessionId: created.sessionId, reused: true, branch: "feat/x", workDir: "/workspace/ws-app" });
    expect(out.log.join("\n")).toMatch(/No baked clone — cloning .*example\.test\/acme\/ws-app\.git \(main\)\.\.\./);
    // the clone, and only after it the checkout of the branch, in the vault's folder
    const jobs = router.jobs.slice(jobsBefore).map((job) => job.command);
    const cloneAt = jobs.findIndex((command) => command.startsWith("git clone") && command.endsWith(" '/workspace/ws-app'"));
    const checkoutAt = jobs.findIndex((command) => command.startsWith("cd /workspace/ws-app && ") && command.includes("git fetch origin feat/x"));
    expect(cloneAt).toBeGreaterThanOrEqual(0);
    expect(checkoutAt).toBeGreaterThan(cloneAt);
    expect(clonesSinceStart("/workspace/ws-app")).toHaveLength(1);
    expect(out.log.join("\n")).toContain("Checked out feat/x on existing session.");
  }, 30_000);

  it("sandbox-repo-setup's clone: a branch that is on the remote is resumed, not cut again from the base branch; one that is not is cut from it", async () => {
    router.stdoutFor = (command) => (command === "test -d /workspace/ws-app/.git && echo present || echo missing" ? "missing\n" : undefined);
    // a remote with the base branch and a branch pushed in an earlier run, one commit ahead of it
    const env = { ...process.env, HOME: disk, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
    const git = (cwd: string, ...args: string[]) => {
      const ran = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "init.defaultBranch=main", ...args], { cwd, env, encoding: "utf8" });
      expect(ran.status, `git ${args.join(" ")}: ${ran.stderr}`).toBe(0);
      return ran.stdout.trim();
    };
    const remote = join(disk, "remote.git");
    const work = join(disk, "work");
    mkdirSync(work);
    git(disk, "init", "-q", "--bare", remote);
    git(work, "init", "-q");
    git(work, "commit", "-q", "--allow-empty", "-m", "base");
    git(work, "push", "-q", remote, "HEAD:main");
    git(work, "commit", "-q", "--allow-empty", "-m", "pushed before");
    git(work, "push", "-q", remote, "HEAD:claw/resume-me");
    const pushed = git(work, "rev-parse", "HEAD");
    const base = git(work, "rev-parse", "HEAD~1");

    /** The checkout the setup sends after its clone, run for real in what that clone makes: the base branch only, shallow. */
    const checkedOutAfterClone = async (branchName: string): Promise<{ head: string; branch: string }> => {
      const from = router.jobs.length;
      const out = JSON.parse(await sandboxRepoSetup.execute({ write: true, branchName }, inWorkspace()));
      expect(out.branch).toBe(branchName);
      const checkout = router.jobs.slice(from).map((job) => job.command).find((command) => command.startsWith("cd /workspace/ws-app && "))!;
      expect(checkout).toBeDefined();
      rmSync(join(disk, "ws-app"), { recursive: true, force: true });
      git(disk, "clone", "-q", "--depth", "1", "--branch", "main", `file://${remote}`, join(disk, "ws-app"));
      const ran = spawnSync("bash", ["-c", checkout.replaceAll("/workspace/", `${disk}/`)], { env, encoding: "utf8" });
      expect(ran.status, ran.stderr).toBe(0);
      return { head: git(join(disk, "ws-app"), "rev-parse", "HEAD"), branch: git(join(disk, "ws-app"), "branch", "--show-current") };
    };
    expect(await checkedOutAfterClone("claw/resume-me")).toEqual({ head: pushed, branch: "claw/resume-me" });
    expect(await checkedOutAfterClone("claw/new-one")).toEqual({ head: base, branch: "claw/new-one" });
  }, 60_000);

  it("sandbox-repo-setup clones an extra one that is not on the disk too", async () => {
    rmSync(join(disk, "lib"), { recursive: true });
    router.stdoutFor = (command) => (command.startsWith("test -e '/workspace/lib/.git'") ? "missing\n" : undefined);
    const out = JSON.parse(await sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, inWorkspace()));
    expect(out.log.join("\n")).toContain("Aux lib: not on this sandbox's disk, cloning main into /workspace/lib...");
    expect(clonesSinceStart("/workspace/lib").length).toBeGreaterThan(0);
  }, 30_000);
});
