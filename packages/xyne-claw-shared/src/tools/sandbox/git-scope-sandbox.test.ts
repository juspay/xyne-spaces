/**
 * End to end through the real sandbox tools and the real kata-sdk client:
 * claims go to a fake Kubernetes API (via KUBECONFIG), commands to a fake
 * sandbox router, the claim check to a fake claw-auth, and seal-for-claim to a TEST
 * ONLY stand-in for the data plane (base64 of plain JSON, with no signature).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { SHARED_SANDBOX_PROFILE_KEY } from "./shared-profile-keys.js";
import { SBX_GIT } from "./repo-configs.js";
import { sandboxCreate, sandboxListProfiles, sandboxRepoSetup, sandboxRun, type RepoSetupConfig } from "./tools.js";
import { standInBundleOf, startFakeK8s, startFakeRouter, startFakeSigner, type ClaimBody, type FakeK8s, type FakeRouter, type FakeSigner, type SealForClaimBodySeen } from "./__tests__/fakes.js";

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
  "browser-test": (({ repoUrl: _none, ...noRepo }) => noRepo)(
    profile("sandbox-browser-test-setup", { template: "test-browser-tpl", workDir: "/workspace" }),
  ),
};

let k8s: FakeK8s;
let router: FakeRouter;
let signer: FakeSigner;
let conversation = 0;

beforeAll(async () => {
  [k8s, router, signer] = await Promise.all([startFakeK8s(), startFakeRouter(), startFakeSigner()]);
  k8s.useAsKubeconfig();
  setRepoConfigLoader(async () => PROFILES);
});
afterAll(async () => {
  setRepoConfigLoader(null);
  // Sessions destroy their claims when the worker exits (SIGTERM handler), so
  // the fake Kubernetes API stays up (unref'd) until then.
  k8s.unref();
  await Promise.all([router.close(), signer.close()]);
});
beforeEach(() => {
  signer.mode = "allow";
  signer.sealMode = "seal";
  router.refuseFetch = null;
  router.sharedRepoState = null;
  router.jobStatus = null;
  router.execute = null;
});

/** A fresh chat in a claw-auth run; `meta` adds to it. `authUrl` overrides claw-auth's address; `noRunSession` drops the run's session. */
function chat(meta: Record<string, string> = {}, authUrl?: string, noRunSession = false): ToolExecutionContext {
  conversation += 1;
  return {
    config: {
      KATA_ROUTER_URL: router.url,
      KATA_NAMESPACE: "test-ns",
      KATA_TEMPLATE: "kata-workspace-template",
      XYNE_CLAW_AUTH_URL: authUrl ?? signer.url,
    },
    meta: { userId: "user-1", conversationId: `conv-${conversation}`, agentSlug: "test-agent", orgId: "org-a", ...meta },
    ...(noRunSession
      ? {}
      : {
          sessionId: `run-${conversation}`,
          sessionToken: `session-token-${conversation}`,
          serviceAuth: (method: string, url: string) => ({ "x-service-assertion": `proof ${method} ${new URL(url).pathname}` }),
          sealForClaim: signer.sealForClaim,
        }),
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
    setRepoConfigLoader(async () => PROFILES);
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
    const requests = signer.requests.length;
    const out = await sandboxCreate.execute({}, chat());
    expect(JSON.parse(out).status).toBe("ready");
    const [claim] = claimsSince(before);
    expect(claimsSince(before)).toHaveLength(1);
    expect(claim!.metadata.annotations).toBeUndefined();
    expect(Object.keys(claim!.metadata)).toEqual(["name", "namespace"]);
    expect(claim!.spec.sandboxTemplateRef.name).toBe("kata-workspace-template");
    expect(signer.requests.length).toBe(requests);
  });

  it("with a template named by the agent and no profile: no annotation", async () => {
    const before = k8s.claimBodies.length;
    await sandboxCreate.execute({ template: "kata-workspace-template" }, chat());
    expect(claimsSince(before)[0]!.metadata.annotations).toBeUndefined();
  });

  it("with a pinned profile: the claim carries a list that verifies for it", async () => {
    const before = k8s.claimBodies.length;
    const calls = signer.calls.length;
    signer.reposFor["proj-a"] = [{ repo: "example.test/acme/app", access: "rw" }];
    const ctx = chat({ sandboxRepo: "proj-a" });
    const out = await sandboxCreate.execute({}, ctx);
    expect(JSON.parse(out).status).toBe("ready");
    const claims = claimsSince(before);
    expect(claims).toHaveLength(1);
    expectVerifiedList(claims[0]!, "proj-a");
    // Asked claw-auth for this run's session, with the runtime proof and the run's session token.
    expect(signer.calls.slice(calls)).toEqual([
      {
        sessionId: ctx.sessionId,
        authorization: `Bearer ${ctx.sessionToken}`,
        serviceAssertion: `proof POST /claw/api/v1/sessions/${ctx.sessionId}/git-scope`,
      },
    ]);
  });

  it("claw-auth refuses (e.g. unknown profile): no claim, its reason is in the error", async () => {
    signer.mode = 403;
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/^Error: The git-scope check \(claw-auth\) refused the request \(HTTP 403: refused by the fake signer\)/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("a profile the model names is ignored: only the agent's pin decides", async () => {
    const before = k8s.claimBodies.length;
    await sandboxCreate.execute({ repoUrl: REPO_URL, profile: "proj-b" }, chat({ sandboxRepo: "proj-a" }));
    expectVerifiedList(claimsSince(before)[0]!, "proj-a");
  });

  it("signer down: no claim, error names the signer", async () => {
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }, "http://127.0.0.1:1"));
    expect(out).toMatch(/^Error: The git-scope check \(claw-auth\) could not be reached .*profile "proj-a" was not created/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("no run session (not a claw-auth run): no claim, error names the signer", async () => {
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }, undefined, true));
    // not a claw-auth run is not a data plane run either: neither is asked
    expect(out).toMatch(/git bundle seal \(data plane\) cannot be asked from this run \(no data plane run\)/);
    const withPlane = { ...chat({ sandboxRepo: "proj-a" }, undefined, true), sealForClaim: signer.sealForClaim };
    expect(await sandboxCreate.execute({}, withPlane)).toMatch(/git-scope check \(claw-auth\) cannot be asked from this run \(no claw-auth URL, service signer or run session token\)/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("claw-auth's yes carries something else (a list): refused, no seal asked, no claim", async () => {
    signer.mode = "with-list";
    const before = k8s.claimBodies.length;
    const seals = signer.seals.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/git-scope check \(claw-auth\) returned an unusable answer: members other than allowed/);
    expect(signer.seals.length).toBe(seals);
    expect(k8s.claimBodies.length).toBe(before);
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

  it("a run with no data plane run: no claim, and claw-auth is not asked", async () => {
    const before = k8s.claimBodies.length;
    const asked = signer.requests.length;
    const { sealForClaim: _none, ...noPlane } = chat({ sandboxRepo: "proj-a" });
    const out = await sandboxCreate.execute({}, noPlane);
    expect(out).toMatch(/git bundle seal \(data plane\) cannot be asked from this run/);
    expect(signer.requests.length).toBe(asked);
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

  it("pinned and signer down: no claim, error names the signer", async () => {
    const before = k8s.claimBodies.length;
    const out = await sandboxRun.execute({ cmd: "echo hi" }, chat({ sandboxRepo: "proj-a" }, "http://127.0.0.1:1"));
    expect(out).toMatch(/git-scope check \(claw-auth\) could not be reached/);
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

  it("no-repo profile: gets a list too", async () => {
    const before = k8s.claimBodies.length;
    const out = JSON.parse(await sandboxRepoSetup.execute({}, chat({ sandboxRepo: "browser-test" })));
    expect(out.status).toBe("ready");
    expectVerifiedList(claimsSince(before)[0]!, "browser-test");
  });

  it("signer down: error names the signer, no claim, no read-only fallback", async () => {
    const before = k8s.claimBodies.length;
    const out = await setup(chat({}, "http://127.0.0.1:1"), "proj-a");
    expect(out).toMatch(/^Error: The git-scope check \(claw-auth\) could not be reached/);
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

  it("a reused sandbox whose fetch fails is still returned, as before", async () => {
    const ctx = chat();
    const first = JSON.parse(await setup(ctx, "proj-a"));
    expect(first.sessionId).toBeTypeOf("string");
    router.refuseFetch = { exitCode: 1, stderr: "fatal: could not read from remote repository.\n" };
    const again = JSON.parse(await setup(ctx, "proj-a"));
    expect(again.sessionId).toBe(first.sessionId);
    expect(again.log.join("\n")).toContain("Checked out feat/x on existing session.");
  }, 30_000);

  it("sbx-git: with no profile of its own (one without a workspace owner), the shared read-only sandbox is not created, even when a workspace has a profile of that name", async () => {
    // a workspace's own profile that carries the shared sandbox's key, on the shared sandbox's template
    setRepoConfigLoader(async () => ({
      ...PROFILES,
      [SHARED_SANDBOX_PROFILE_KEY]: { ...profile("sandbox-sbx-git-setup", { template: SBX_GIT.template }), workspaceId: "ws-a" },
    }));
    try {
      const claimsBefore = k8s.claimBodies.length;
      const askedBefore = signer.requests.length;
      const out = await sandboxRepoSetup.execute({ repoName: "proj-a" }, chat({ eventType: "automation", workspaceId: "ws-a" }));
      expect(out).toMatch(/^Error: The shared read-only sandbox has no profile "sbx-git" of its own yet/);
      expect(k8s.claimBodies.length).toBe(claimsBefore);
      expect(signer.requests.length).toBe(askedBefore);
    } finally {
      setRepoConfigLoader(async () => PROFILES);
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
      const asked = signer.requests.length;
      const out = await sandboxCreate.execute({ template }, chat());
      expect(out, template).toMatch(/^Error: A sandbox with no profile can only use a template that holds no code \(kata-workspace-template, kata-workspace-docker-dev-template, agent-workspace-browser-template\)/);
      expect(out, template).toContain(`"${template}"`);
      expect(k8s.claimBodies.length, template).toBe(before);
      expect(signer.requests.length, template).toBe(asked);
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
      const asked = signer.requests.length;
      expect(JSON.parse(await sandboxCreate.execute({ template }, chat())).status, template).toBe("ready");
      const [claim] = claimsSince(before);
      expect(claim!.spec.sandboxTemplateRef.name, template).toBe(template);
      expect(claim!.metadata.annotations, template).toBeUndefined();
      // no profile, so claw-auth is not asked for a list
      expect(signer.requests.length, template).toBe(asked);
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
      setRepoConfigLoader(async () => PROFILES);
    }
  }

  it.each(SHARED_KEYS)("%s: refused by sandbox-create, sandbox-run and sandbox-repo-setup; no sandbox, claw-auth not asked", async (key) => {
    await withBothSharedProfiles(async () => {
      const before = k8s.claimBodies.length;
      const asked = signer.requests.length;
      const refusal = new RegExp(`^Error: Sandbox profile "${key}" is the repo list of the shared read-only sandbox`);
      expect(await sandboxCreate.execute({}, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(await sandboxRun.execute({ cmd: "echo hi" }, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({ repoName: key, write: true, branchName: "feat/x" }, chat())).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({ repoName: key }, chat())).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({}, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(k8s.claimBodies.length).toBe(before);
      expect(signer.requests.length).toBe(asked);
    });
  });

  it.each(SHARED_KEYS)("%s: an agent pinned to it gets no sandbox with its list, even when a repoUrl names another profile", async (key) => {
    await withBothSharedProfiles(async () => {
      const before = k8s.claimBodies.length;
      const asked = signer.requests.length;
      const refusal = new RegExp(`^Error: Sandbox profile "${key}" is the repo list of the shared read-only sandbox`);
      // the repoUrl matches exactly one other profile (proj-aux), so the name checked first is that one;
      // the pin would still decide the profile further down
      const aux = "ssh://git@example.test/acme/aux-app.git";
      expect(await sandboxRepoSetup.execute({ repoUrl: aux }, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(await sandboxRepoSetup.execute({ repoUrl: aux, write: true, branchName: "feat/x" }, chat({ sandboxRepo: key }))).toMatch(refusal);
      expect(k8s.claimBodies.length).toBe(before);
      expect(signer.requests.length).toBe(asked);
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
