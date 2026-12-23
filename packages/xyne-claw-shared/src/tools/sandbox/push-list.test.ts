/**
 * Who uses which of a thread's sandboxes, end to end through the real tools (fakes as in
 * git-scope-sandbox.test.ts): one that can push goes to runs that may push, the rest get a fetch-only one.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ToolExecutionContext } from "../types.js";
import { runPush } from "./git-scope-signer.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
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
import { startFakeK8s, startFakeRouter, startFakeSigner, type FakeK8s, type FakeRouter, type FakeSigner } from "./__tests__/fakes.js";

const base: RepoSetupConfig = {
  slug: "sandbox-app-setup", name: "app", description: "app", repoUrl: "ssh://git@example.test/acme/app.git",
  defaultBranch: "main", workDir: "/workspace/app", template: "test-tpl", steps: [],
};
const { repoUrl: _none, ...noRepo } = base;
const PROFILES: Record<string, RepoSetupConfig> = { app: base, browser: { ...noRepo, slug: "sandbox-browser-setup", template: "test-browser-tpl" } };

let k8s: FakeK8s;
let router: FakeRouter;
let signer: FakeSigner;
let n = 0;
/** Session ids whose runs may push. */
const listed = new Set<string>();
let reason = "not-listed";

beforeAll(async () => {
  [k8s, router, signer] = await Promise.all([startFakeK8s(), startFakeRouter(), startFakeSigner()]);
  k8s.useAsKubeconfig();
  setRepoConfigLoader(async () => PROFILES);
  signer.reposFor["app"] = [{ repo: "example.test/acme/app", access: "rw" }];
});
afterAll(async () => {
  setRepoConfigLoader(null);
  k8s.unref();
  await Promise.all([router.close(), signer.close()]);
});
beforeEach(() => {
  n += 1;
  reason = "not-listed";
  listed.clear();
  signer.pushAsked.length = 0;
  signer.pushAnswer = (sessionId) => (listed.has(sessionId) ? { mayPush: true } : { mayPush: false, reason });
});

/** One run in this test's thread, by a person who is on the push list or not. */
function run(name: string, onList: boolean, profile = "app"): ToolExecutionContext {
  const sessionId = `run-${n}-${name}`;
  if (onList) listed.add(sessionId);
  const transport = {
    authUrl: signer.url,
    serviceAuth: (method: string, url: string) => ({ "x-service-assertion": `proof ${method} ${new URL(url).pathname}` }),
    runSessionId: sessionId,
    sessionToken: `token-of-${name}`,
  };
  return {
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template", XYNE_CLAW_AUTH_URL: signer.url },
    meta: { userId: name, conversationId: `push-conv-${n}`, agentSlug: "test-agent", sandboxRepo: profile },
    sessionId,
    sessionToken: transport.sessionToken,
    serviceAuth: transport.serviceAuth,
    push: runPush(transport),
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
    for (const profile of ["browser", ""]) {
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

  it("a claw-auth that can't say counts as no", async () => {
    const { sessionId } = await create(run("asha", true));
    signer.pushAnswer = null;
    expect(await sandboxRun.execute({ cmd: "ls", sessionId }, run("asha-again", true))).toMatch(/couldn't be confirmed/);
  });

  it("a one-shot sandbox-run says when it is fetch only", async () => {
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, run("ben", false)))).toMatchObject({ exitCode: 0, push: expect.stringContaining("Fetch only") });
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, run("asha", true)))).not.toHaveProperty("push");
  });
});
