/**
 * Who uses which of a thread's sandboxes, end to end through the real tools (fakes as in
 * git-scope-sandbox.test.ts): one that can push goes to runs that may push, the rest get a fetch-only one.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { REPO_CONFIGS } from "./repo-configs.js";
import {
  getSandboxSession,
  gitRead,
  buildSandboxStoreKey,
  sandboxCreate,
  sandboxDestroy,
  sandboxPollJob,
  sandboxReadFile,
  sandboxRepoSetup,
  sandboxRun,
  sandboxRunDetached,
  sandboxWriteFile,
  type RepoSetupConfig,
} from "./tools.js";
import { startFakeK8s, startFakeRouter, fakeSigner, type FakeK8s, type FakeRouter, type FakeSigner } from "./__tests__/fakes.js";

const base: RepoSetupConfig = {
  slug: "sandbox-app-setup", name: "app", description: "app", repoUrl: "ssh://git@example.test/acme/app.git",
  defaultBranch: "main", workDir: "/workspace/app", template: "test-tpl", steps: [],
};
const { repoUrl: _none, ...noRepo } = base;
const noRepoProfile = { ...noRepo, slug: "sandbox-browser-setup", template: "test-browser-tpl" };
const PROFILES: Record<string, RepoSetupConfig> = { app: base, "no-repo": noRepoProfile, custom: { ...base, slug: "sandbox-custom-setup", workspaceId: "ws-1" }, "custom-no-repo": { ...noRepoProfile, workspaceId: "ws-1" } };

let k8s: FakeK8s;
let router: FakeRouter;
const signer: FakeSigner = fakeSigner();
let n = 0;
/** Session ids whose runs may push. */
const listed = new Set<string>();
let reason = "not-listed";

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  k8s.useAsKubeconfig();
  REPO_CONFIGS["app"] = base;
  setRepoConfigLoader(async () => PROFILES);
  signer.reposFor["app"] = [{ repo: "example.test/acme/app", access: "rw" }];
});
afterAll(async () => {
  setRepoConfigLoader(null);
  delete REPO_CONFIGS["app"];
  k8s.unref();
  await router.close();
});
beforeEach(() => {
  n += 1;
  reason = "not-listed";
  listed.clear();
  signer.pushAsked.length = 0;
  signer.requests.length = 0;
  signer.mode = "sign";
  signer.pushAnswer = (sessionId) => (listed.has(sessionId) ? { mayPush: true } : { mayPush: false, reason });
});

/** One run in this test's thread, by a person who is on the push list or not. */
function run(name: string, onList: boolean, profile = "app"): ToolExecutionContext {
  const sessionId = `run-${n}-${name}`;
  if (onList) listed.add(sessionId);
  return {
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: name, conversationId: `push-conv-${n}`, agentSlug: "test-agent", sandboxRepo: profile, workspaceId: "ws-1" },
    sessionId,
    ...signer.forRun(sessionId),
  };
}
const setup = async (ctx: ToolExecutionContext) => JSON.parse(await sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, ctx)) as { sessionId: string; push?: string; reused?: boolean };
const create = async (ctx: ToolExecutionContext) => JSON.parse(await sandboxCreate.execute({}, ctx)) as { sessionId: string; push?: string; reused?: boolean };
const key = () => buildSandboxStoreKey("x", `push-conv-${n}`, "test-agent")!;

describe("one thread, two people", () => {
  it.each([["sandbox-create", create], ["sandbox-repo-setup", setup]])("%s: each kind of run gets its own sandbox and later reuses it", async (_tool, make) => {
    const pushes = await make(run("asha", true));
    expect(pushes.push).toBeUndefined();
    const fetches = await make(run("ben", false));
    expect(fetches.sessionId).not.toBe(pushes.sessionId);
    expect(fetches.push).toMatch(/^Fetch only: .*isn't on the organization's push list\. An org admin can add their email or domain/);
    expect(await make(run("asha-again", true))).toMatchObject({ sessionId: pushes.sessionId, reused: true });
    const again = await make(run("cara", false));
    expect(again).toMatchObject({ sessionId: fetches.sessionId, reused: true });
    expect(again.push).toContain("Fetch only");
  }, 30_000);

  it("the fetch-only one first: a run that may push gets one that can, and the first stays", async () => {
    const fetches = await create(run("ben", false));
    const pushes = await create(run("asha", true));
    expect(pushes.sessionId).not.toBe(fetches.sessionId);
    expect(pushes.push).toBeUndefined();
    expect(await create(run("ben-again", false))).toMatchObject({ sessionId: fetches.sessionId, reused: true });
  });

  it("sandbox-run without a session id says when the thread's only sandbox is fetch only for someone else", async () => {
    await create(run("ben", false));
    const asha = run("asha", true);
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, asha))).toMatchObject({ exitCode: 0, push: expect.stringContaining("Call sandbox-repo-setup") });
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, run("ben-2", false)))).not.toHaveProperty("push");
    await create(asha);
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, asha))).not.toHaveProperty("push");
  });

  it("setups at the same time by both kinds of run make one sandbox each", async () => {
    const [a, a2, b] = await Promise.all([setup(run("asha", true)), setup(run("asha-2", true)), setup(run("ben", false))]);
    expect(a.sessionId).toBe(a2.sessionId);
    expect(b.sessionId).not.toBe(a.sessionId);
  }, 30_000);

  it("a session id reaches a sandbox that can push only from a run that may", async () => {
    const { sessionId } = await create(run("asha", true));
    const ben = run("ben", false);
    const calls: Array<[string, { execute: typeof sandboxRun.execute }, Record<string, unknown>]> = [
      ["run", sandboxRun, { cmd: "ls" }],
      ["detached", sandboxRunDetached, { cmd: "ls" }],
      ["poll", sandboxPollJob, { jobId: "job-0" }],
      ["write", sandboxWriteFile, { path: "/workspace/a", content: "a" }],
      ["read", sandboxReadFile, { path: "/workspace/a" }],
      ["git-read", gitRead, { repo: "app", args: ["log"] }],
      ["destroy", sandboxDestroy, {}],
    ];
    const sent = router.sent.length;
    for (const [name, tool, params] of calls) {
      expect(await tool.execute({ ...params, sessionId }, ben), name).toMatch(/^Error: Session .* can push, and this run only fetches\..*sandbox-repo-setup/);
    }
    expect(router.sent).toHaveLength(sent);
    // asked once for the whole run
    expect(signer.pushAsked.filter((id) => id === ben.sessionId)).toHaveLength(1);
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls", sessionId }, run("asha-again", true)))).toMatchObject({ exitCode: 0 });
  });

  it("look-ups by thread give each run its own kind", async () => {
    const pushes = await create(run("asha", true));
    expect(await getSandboxSession(key(), run("ben", false))).toBeUndefined();
    expect(await getSandboxSession(key(), {})).toBeUndefined();
    const fetches = await create(run("ben", false));
    expect((await getSandboxSession(key(), run("ben-2", false)))?.id).toBe(fetches.sessionId);
    expect((await getSandboxSession(key(), run("asha-2", true)))?.id).toBe(pushes.sessionId);
  });

  it("destroying one leaves the other", async () => {
    const asha = run("asha", true);
    const pushes = await create(asha);
    const fetches = await create(run("ben", false));
    expect(JSON.parse(await sandboxDestroy.execute({ sessionId: pushes.sessionId }, asha))).toMatchObject({ destroyed: true });
    expect((await getSandboxSession(key(), run("ben-2", false)))?.id).toBe(fetches.sessionId);
  });
});

describe("where the answer can't matter", () => {
  it("a profile with no repository, and no profile at all, are shared as before and nothing is asked", async () => {
    for (const profile of ["no-repo", "custom-no-repo", ""]) {
      n += 1;
      const first = await create(run("asha", true, profile));
      const second = await create(run("ben", false, profile));
      expect(second).toMatchObject({ sessionId: first.sessionId, reused: true });
      expect(second.push).toBeUndefined();
      expect(JSON.parse(await sandboxRun.execute({ cmd: "ls", sessionId: first.sessionId }, run("cara", false, profile)))).toMatchObject({ exitCode: 0 });
    }
    expect(signer.pushAsked).toEqual([]);
  });
});

describe("the answer", () => {
  it.each([
    ["not-listed", /org admin can add their email or domain/],
    ["no-email", /resets their passkeys.*set one up again/],
    ["not-signed", /Scheduled and automated runs only fetch/],
    ["something-new", /couldn't be confirmed/],
  ])("%s is put in words", async (code, text) => {
    reason = code;
    expect((await create(run("ben", false))).push).toMatch(text);
  });

  it("a may-push that fails counts as no", async () => {
    const { sessionId } = await create(run("asha", true));
    signer.pushAnswer = null;
    expect(await sandboxRun.execute({ cmd: "ls", sessionId }, run("asha-again", true))).toMatch(/couldn't be confirmed/);
  });

  it("a may-push that failed once is asked again, and the run keeps its thread's sandbox", async () => {
    const { sessionId } = await create(run("asha", true));
    const again = run("asha-again", true);
    const answers = signer.pushAnswer;
    signer.pushAnswer = null;
    expect(await sandboxRun.execute({ cmd: "ls", sessionId }, again)).toMatch(/couldn't be confirmed/);
    signer.pushAnswer = answers;
    expect(await create(again)).toMatchObject({ sessionId, reused: true });
  });

  it("a one-shot sandbox-run says when it is fetch only", async () => {
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, run("ben", false)))).toMatchObject({ exitCode: 0, push: expect.stringContaining("Fetch only") });
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, run("asha", true)))).not.toHaveProperty("push");
  });
});

describe("a custom profile", () => {
  it.each([["sandbox-create", create], ["sandbox-repo-setup", setup]])("%s: one fetch-only sandbox for everyone in the thread, and the run's own answer is left as it is", async (_tool, make) => {
    const asha = run("asha", true, "custom");
    const first = await make(asha);
    expect(first.push).toMatch(/^Fetch only: This agent uses a custom sandbox profile/);
    const again = await make(run("ben", false, "custom"));
    expect(again).toMatchObject({ sessionId: first.sessionId, reused: true, push: first.push });
    expect(await make(run("asha-again", true, "custom"))).toMatchObject({ sessionId: first.sessionId, reused: true });
    expect(signer.requests.map((r) => r.repos)).toEqual([["example.test/acme/app"]]);
    expect(await asha.push!.get()).toEqual({ mayPush: true });
  }, 30_000);

  it("setups at the same time by both kinds of run make one sandbox", async () => {
    const [a, b] = await Promise.all([setup(run("asha", true, "custom")), setup(run("ben", false, "custom"))]);
    expect(a.sessionId).toBe(b.sessionId);
  }, 30_000);

  it("on a template nothing is on record for: the refusal is passed on, with what an admin can do", async () => {
    signer.mode = new Error('data plane /v1/sandbox/seal-for-claim: 403 template-disk: what the disk of template "test-tpl" holds is not on record');
    const out = await sandboxCreate.execute({}, run("asha", true, "custom"));
    expect(out).toContain('403 template-disk: what the disk of template "test-tpl"');
    expect(out).toMatch(/An admin has to move the profile to a template that holds no code \(kata-workspace-template, .*built-in profile's template with all of that profile's repositories/);
  });

  it("a one-shot sandbox-run says it is fetch only", async () => {
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, run("asha", true, "custom")))).toMatchObject({ push: expect.stringContaining("custom sandbox profile") });
  });
});

describe("a built-in the org edited", () => {
  const edited = (over: Partial<RepoSetupConfig>) => setRepoConfigLoader(async () => ({ ...PROFILES, app: { ...base, ...over } }));
  afterEach(() => setRepoConfigLoader(async () => PROFILES));

  it("is asked for as the built-in: nothing of the edit is sent", async () => {
    edited({ repoUrl: "ssh://git@example.test/acme/other.git" });
    expect((await create(run("asha", true))).push).toBeUndefined();
    expect(Object.keys(signer.requests[0]!).sort()).toEqual(["claim", "exp", "ns", "profileKey", "tpl"]);
  });

  it("a template it shares with another built-in: the advice is not to move or edit it", async () => {
    signer.mode = new Error('data plane /v1/sandbox/seal-for-claim: 403 template-disk: the disk of template "test-tpl" holds code of a repository that is not on this profile\'s list');
    const out = await sandboxCreate.execute({}, run("asha", true));
    expect(out).toContain('The built-in profile "app" shares its template');
    expect(out).not.toContain("An admin has to move the profile");
  });

  it("another template: the refusal is passed on, and says what to change", async () => {
    edited({ template: "test-other-tpl" });
    signer.mode = new Error('data plane /v1/sandbox/seal-for-claim: 400 tpl is not the template of profile "app"');
    const out = await sandboxCreate.execute({}, run("asha", true));
    expect(out).toContain('400 tpl is not the template of profile "app"');
    expect(out).toContain('This organization\'s edit of the built-in profile "app" uses template "test-other-tpl", but a built-in profile only gets a sandbox on its own, "test-tpl".');
  });
});
