/**
 * End to end through the real sandbox tools and the real kata-sdk client:
 * claims go to a fake Kubernetes API (via KUBECONFIG), commands to a fake
 * sandbox router, list requests to a fake data plane that signs with a test key.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { gitScopeReposForProfile } from "../../git-scope/repos.js";
import { verifyGitScope } from "../../git-scope/token.js";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { SHARED_SANDBOX_PROFILE_KEY } from "./shared-profile-keys.js";
import { REPO_CONFIGS, SBX_GIT } from "./repo-configs.js";
import { postmanSbxRunCollection } from "../postman-sbx/tools.js";
import { analyzeSkillRecording } from "../record-skill/tools.js";
import { createVideoExplainer } from "../video-explainer/tools.js";
import { sandboxCreate, sandboxListProfiles, sandboxRepoSetup, sandboxRun, sandboxWriteFile, type RepoSetupConfig } from "./tools.js";
import { startFakeK8s, startFakeRouter, fakeSigner, type ClaimBody, type FakeK8s, type FakeRouter, type FakeSigner } from "./__tests__/fakes.js";

vi.mock("@xyne/kata-sdk", async (importActual) => (await import("./__tests__/unspaced-sdk.js")).unspacedSdk(await importActual()));

const ANNOTATION = "xyne.ai/git-scope";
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
    cloneTimeoutMs: 3_000,
    auxRepos: [{ name: "lib", url: "ssh://git@example.test/acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }],
  }),
  "browser-test": (({ repoUrl: _none, ...noRepo }) => noRepo)(
    profile("sandbox-browser-test-setup", { template: "test-browser-tpl", workDir: "/workspace" }),
  ),
};

let k8s: FakeK8s;
let router: FakeRouter;
const signer: FakeSigner = fakeSigner();
let conversation = 0;

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  k8s.useAsKubeconfig();
  setRepoConfigLoader(async () => PROFILES);
  // the vault has its own copy of every profile here
  for (const [key, config] of Object.entries(PROFILES)) signer.reposFor[key] = gitScopeReposForProfile(config).map((repo) => ({ repo, access: "rw" }));
  signer.reposFor[SHARED_SANDBOX_PROFILE_KEY] = [{ repo: "example.test/acme/app", access: "r" }];
});
afterAll(async () => {
  setRepoConfigLoader(null);
  // Sessions destroy their claims when the worker exits (SIGTERM handler), so
  // the fake Kubernetes API stays up (unref'd) until then.
  k8s.unref();
  await router.close();
});
beforeEach(() => {
  signer.mode = "sign";
  router.refuseFetch = null;
  router.sharedRepoState = null;
  router.jobStatus = null;
  router.execute = null;
});

/** A fresh chat in a run; `meta` adds to it. `noRun` leaves out the data plane run. */
function chat(meta: Record<string, string> = {}, noRun = false): ToolExecutionContext {
  conversation += 1;
  return {
    signSandboxCall: () => ({}),
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: "user-1", orgId: `org-${conversation}`, conversationId: `conv-${conversation}`, agentSlug: "test-agent", ...meta },
    sessionId: `run-${conversation}`,
    ...(noRun ? {} : signer.forRun(`run-${conversation}`)),
  };
}

/** The data plane can't be reached: fetch's own error, which names no reason. */
const DOWN = new Error("connect ECONNREFUSED 127.0.0.1:1");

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

/** The claim's annotation verifies, with the signer's public key, for exactly this claim. */
function expectVerifiedList(claim: ClaimBody, profileKey: string) {
  const token = claim.metadata.annotations?.[ANNOTATION];
  expect(token).toBeTypeOf("string");
  const result = verifyGitScope(token, {
    keys: { [signer.kid]: signer.publicKeyPem },
    expected: { claim: claim.metadata.name, namespace: claim.metadata.namespace, template: claim.spec.sandboxTemplateRef.name },
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.scope.profile).toBe(profileKey);
  expect(result.scope.ns).toBe("test-ns");
  // the list ends at the claim's end time, rounded up to a whole second
  expect(result.scope.exp).toBe(Math.ceil(Date.parse(claim.spec.lifecycle.shutdownTime) / 1000));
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
    expect(Object.keys(claim!.metadata)).toEqual(["name", "namespace", "labels"]);
    expect(claim!.spec.sandboxTemplateRef.name).toBe("kata-workspace-template");
    expect(signer.requests.length).toBe(requests);
  });

  it("a sandbox lives at most a day, whatever the model asks for", async () => {
    const before = k8s.claimBodies.length;
    await sandboxCreate.execute({ timeoutMs: 30 * 24 * 3600_000, idleTimeoutMs: 2 ** 31 }, chat());
    const [claim] = claimsSince(before);
    const left = Date.parse(claim!.spec.lifecycle.shutdownTime) - Date.now();
    expect(left).toBeGreaterThan(23 * 3600_000);
    expect(left).toBeLessThanOrEqual(24 * 3600_000 + 60_000);
    expect(claim!.metadata.labels!["xyne.ai/sandbox-idle-ms"]).toBe(String(3 * 3600_000));
  });

  it("with a template named by the agent and no profile: no annotation", async () => {
    const before = k8s.claimBodies.length;
    await sandboxCreate.execute({ template: "kata-workspace-template" }, chat());
    expect(claimsSince(before)[0]!.metadata.annotations).toBeUndefined();
  });

  it("with a pinned profile: the claim carries a list that verifies for it", async () => {
    const before = k8s.claimBodies.length;
    const ctx = chat({ sandboxRepo: "proj-a" });
    const out = await sandboxCreate.execute({}, ctx);
    expect(JSON.parse(out).status).toBe("ready");
    const claims = claimsSince(before);
    expect(claims).toHaveLength(1);
    expectVerifiedList(claims[0]!, "proj-a");
    // a built-in: only its key is sent, no repositories
    expect(signer.requests.at(-1)).toEqual({
      profileKey: "proj-a",
      ns: "test-ns",
      claim: claims[0]!.metadata.name,
      tpl: "test-tpl",
      exp: Math.ceil(Date.parse(claims[0]!.spec.lifecycle.shutdownTime) / 1000),
    });
  });

  it("a refusal (e.g. unknown profile): no claim, its reason is in the error", async () => {
    signer.mode = new Error("data plane /v1/sandbox/seal-for-claim: 403 refused by the fake vault");
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/^Error: The sandbox's git list \(signed by the vault, asked for through the data plane\) was refused or could not be asked for \(data plane .*: 403 refused by the fake vault\); the sandbox for profile "proj-a" was not created\.$/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("a profile the model names is ignored: only the agent's pin decides", async () => {
    const before = k8s.claimBodies.length;
    await sandboxCreate.execute({ repoUrl: REPO_URL, profile: "proj-b" }, chat({ sandboxRepo: "proj-a" }));
    expectVerifiedList(claimsSince(before)[0]!, "proj-a");
  });

  it("data plane down: no claim, the error names it", async () => {
    signer.mode = DOWN;
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/^Error: The sandbox's git list \(.*data plane\) was refused or could not be asked for; .*profile "proj-a" was not created/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("a built-in, while the run's profiles can't be loaded: no claim and nothing asked, since the org may have switched it off", async () => {
    const [key] = Object.entries(REPO_CONFIGS).find(([, config]) => config.repoUrl)!;
    setRepoConfigLoader(async () => { throw new Error("down"); });
    try {
      const before = k8s.claimBodies.length;
      const asked = signer.requests.length;
      expect(await sandboxCreate.execute({}, chat({ sandboxRepo: key }))).toMatch(/is unknown or disabled, or the profiles could not be loaded/);
      expect(await sandboxRepoSetup.execute({ write: true, branchName: "x" }, chat({ sandboxRepo: key }))).toMatch(/^Error: .*could not be loaded/);
      expect(k8s.claimBodies.length).toBe(before);
      expect(signer.requests.length).toBe(asked);
    } finally {
      setRepoConfigLoader(async () => PROFILES);
    }
  });

  it("no data plane run: no claim, the error says so", async () => {
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }, true));
    expect(out).toMatch(/cannot be asked for here \(no data plane run\)/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  it("signer returns a list for another claim: refused, no claim", async () => {
    signer.mode = "other-claim";
    const before = k8s.claimBodies.length;
    const out = await sandboxCreate.execute({}, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/is unusable: token is for another claim/);
    expect(k8s.claimBodies.length).toBe(before);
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

  it("pinned and data plane down: no claim, the error names it", async () => {
    signer.mode = DOWN;
    const before = k8s.claimBodies.length;
    const out = await sandboxRun.execute({ cmd: "echo hi" }, chat({ sandboxRepo: "proj-a" }));
    expect(out).toMatch(/data plane\) was refused or could not be asked for/);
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
    const profiles = claimsSince(before).map((c) => {
      const payload = c.metadata.annotations![ANNOTATION]!.split(".")[1]!;
      return (JSON.parse(Buffer.from(payload, "base64url").toString()) as { profile: string }).profile;
    });
    expect(profiles.sort()).toEqual(["proj-a", "proj-b"]);
  }, 30_000);

  it("no-repo profile: gets a list too", async () => {
    const before = k8s.claimBodies.length;
    const out = JSON.parse(await sandboxRepoSetup.execute({}, chat({ sandboxRepo: "browser-test" })));
    expect(out.status).toBe("ready");
    expectVerifiedList(claimsSince(before)[0]!, "browser-test");
  });

  it("data plane down: the error names it, no claim, no read-only fallback", async () => {
    signer.mode = DOWN;
    const before = k8s.claimBodies.length;
    const out = await setup(chat(), "proj-a");
    expect(out).toMatch(/^Error: The sandbox's git list .* could not be asked for/);
    expect(k8s.claimBodies.length).toBe(before);
  });

  // A failed git fetch never fails the setup.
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

  it("an extra repo that was never fetched gets the time of a clone, and the answer says when it isn't there", async () => {
    const auxSetup = (ctx: ToolExecutionContext) =>
      sandboxRepoSetup.execute({ write: true, branchName: "feat/y" }, { ...ctx, meta: { ...ctx.meta!, sandboxRepo: "proj-aux" } });
    const dir = mkdtempSync(join(tmpdir(), "aux-"));
    execFileSync("bash", ["-c", `git init -q ${dir}/lib && git -C ${dir}/lib remote add origin ${dir}/none.git`]);
    let running = false;
    router.jobStatus = (job) => {
      if (!job.command.includes("/workspace/lib")) return undefined;
      const { status, stdout } = spawnSync("bash", ["-c", job.command.replaceAll("/workspace/lib", `${dir}/lib`)], { encoding: "utf8" });
      return running ? { done: false, exitCode: null, stdout } : { done: true, exitCode: status, stdout };
    };
    try {
      const ctx = chat();
      const out = JSON.parse(await auxSetup(ctx));
      expect(out.sessionId).toBeTypeOf("string");
      expect(out.note).toBe("Repository lib is not in this sandbox: /workspace/lib has no files, because fetching main failed (exit 1). Call this tool again to retry, or work without it.");
      expect(out.log.join("\n")).toContain("Aux lib: WARN not in the sandbox");
      expect(out.log.join("\n")).not.toContain("baked default");
      running = true;
      const again = JSON.parse(await auxSetup(ctx));
      expect(again.sessionId).toBe(out.sessionId);
      expect(again.note).toContain("Repository lib is not in this sandbox: /workspace/lib has no files, because fetching main is still running after 3s.");
    } finally {
      router.jobStatus = null;
      rmSync(dir, { recursive: true });
    }
  }, 30_000);

  it("a reused sandbox whose fetch fails is still returned, and says so", async () => {
    const ctx = chat();
    const first = JSON.parse(await setup(ctx, "proj-a"));
    expect(first.sessionId).toBeTypeOf("string");
    router.refuseFetch = { exitCode: 1, stderr: "fatal: could not read from remote repository.\n" };
    const again = JSON.parse(await setup(ctx, "proj-a"));
    expect(again.sessionId).toBe(first.sessionId);
    expect(again.log.join("\n")).toContain("WARN feat/x was not checked out (exit 1)");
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

  it("sbx-git: with a profile that has no workspace owner, the shared read-only sandbox gets the vault's list for it", async () => {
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

  it("keeps a delegated sandbox read-only even when setup asks to write", async () => {
    await withSharedSandboxBuiltIn(async () => {
      const ctx = chat({
        forceReadOnlySandbox: "true",
        taskCommand: "/record-skill",
        recordingFiles: JSON.stringify([{ fileName: "clip.mp4", mimeType: "video/mp4", attachmentId: "clip" }]),
      });
      expect(await setup(ctx, "proj-a")).not.toMatch(/^Error/);
      const before = router.sent.length;
      expect(await postmanSbxRunCollection.execute({ collectionJson: "{}" }, ctx)).toContain("read-only");
      expect(await analyzeSkillRecording.execute({}, ctx)).toContain("read-only");
      const story = { title: "Demo", scenes: [{ kind: "title", narration: "Hello." }] };
      expect(await createVideoExplainer.execute(story, ctx)).toContain("read-only");
      expect(router.sent).toHaveLength(before);
    });
  });

  it("lets an automation with write access claim its profile sandbox", async () => {
    const ctx = chat({ eventType: "automation", allowWriteInReadOnlyJob: "true" });
    const { sessionId } = JSON.parse(await setup(ctx, "proj-a"));
    const result = await sandboxWriteFile.execute({ sessionId, path: "/workspace/note.txt", content: "hello" }, ctx);
    expect(JSON.parse(result)).toMatchObject({ written: true });
  }, 30_000);

  it("a failed video render gives its error with secrets masked", async () => {
    const ctx = chat();
    expect(await setup(ctx, "proj-a")).not.toMatch(/^Error/);
    const secret = randomBytes(24).toString("hex");
    router.execute = (_sandbox, command) =>
      command.includes("command -v ffmpeg") ? { stdout: "", stderr: `render failed\nAPI_TOKEN=${secret}`, exit_code: 1 } : undefined;
    const out = await createVideoExplainer.execute({ title: "Demo", scenes: [{ kind: "title", narration: "Hello." }] }, ctx);
    expect(out).toContain("render failed");
    expect(out).not.toContain(secret);
  }, 30_000);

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
      // no profile, so no list is asked for
      expect(signer.requests.length, template).toBe(asked);
    }
  });

  it("with a profile in play the profile's own template is used, whatever name the model passes", async () => {
    const before = k8s.claimBodies.length;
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

  it.each(SHARED_KEYS)("%s: refused by sandbox-create, sandbox-run and sandbox-repo-setup; no sandbox, no list asked for", async (key) => {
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
      expect(claimsSince(before).filter((claim) => claim.metadata.annotations?.["xyne.ai/git-scope"] && JSON.parse(Buffer.from(String(claim.metadata.annotations["xyne.ai/git-scope"]).split(".")[1]!, "base64url").toString()).profile === key).length).toBe(0);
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
