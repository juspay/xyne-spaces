/**
 * Who gets a sandbox with repositories, end to end through the real tools (fakes as in
 * push-list.test.ts): only a run whose person may read them, also when somebody else in the thread made it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import { REPO_CONFIGS } from "./repo-configs.js";
import {
  buildSandboxStoreKey,
  getSandboxSession,
  gitRead,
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
import { fakeSigner, startFakeK8s, startFakeRouter, type FakeK8s, type FakeRouter } from "./__tests__/fakes.js";

vi.mock("@xyne/kata-sdk", async (importActual) => (await import("./__tests__/unspaced-sdk.js")).unspacedSdk(await importActual()));

const base: RepoSetupConfig = {
  slug: "sandbox-app-setup", name: "app", description: "app", repoUrl: "ssh://git@example.test/acme/app.git",
  defaultBranch: "main", workDir: "/workspace/app", template: "test-tpl", steps: [],
};
const { repoUrl: _none, ...noRepo } = base;
const PROFILES: Record<string, RepoSetupConfig> = { app: base, "no-repo": { ...noRepo, slug: "sandbox-browser-setup", template: "test-browser-tpl" }, "aux-only": { ...noRepo, slug: "sandbox-aux-setup", auxRepos: [{ name: "lib", url: "ssh://git@example.test/acme/lib.git", workDir: "/workspace/lib", defaultBranch: "main" }] } };

let k8s: FakeK8s;
let router: FakeRouter;
const signer = fakeSigner();
let n = 0;
/** Session ids whose person may not read, with the data plane's reason. */
const refused = new Map<string, string>();
/** Session ids whose run is another org's than org-1. */
const orgs = new Map<string, string>();

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  k8s.useAsKubeconfig();
  REPO_CONFIGS["app"] = base;
  setRepoConfigLoader(async () => PROFILES);
  signer.reposFor["app"] = [{ repo: "example.test/acme/app", access: "rw" }];
  signer.reposFor["no-repo"] = [];
  signer.reposFor["aux-only"] = [{ repo: "example.test/acme/lib", access: "r" }];
  signer.pushAnswer = () => ({ mayPush: false, reason: "not-listed" });
});
afterAll(async () => {
  setRepoConfigLoader(null);
  delete REPO_CONFIGS["app"];
  k8s.unref();
  await router.close();
});
beforeEach(() => {
  n += 1;
  refused.clear();
  orgs.clear();
  signer.orgOf = (sessionId) => orgs.get(sessionId) ?? "org-1";
  signer.readAsked.length = 0;
  signer.readAnswer = (sessionId) => {
    const reason = refused.get(sessionId);
    return reason ? { mayRead: false, reason } : { mayRead: true };
  };
});

/** One run in this test's thread; with `reason`, by someone who may not read. */
function run(name: string, reason?: string, profile = "app"): ToolExecutionContext {
  const sessionId = `read-run-${n}-${name}`;
  if (reason) refused.set(sessionId, reason);
  return {
    signSandboxCall: () => ({}),
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: name, conversationId: `read-conv-${n}`, agentSlug: "test-agent", sandboxRepo: profile, workspaceId: "ws-1" },
    sessionId,
    ...signer.forRun(sessionId),
  };
}
const create = (ctx: ToolExecutionContext) => sandboxCreate.execute({}, ctx);
const setup = (ctx: ToolExecutionContext) => sandboxRepoSetup.execute({ write: true, branchName: "feat/x" }, ctx);
const made = (answer: string) => JSON.parse(answer) as { sessionId: string; reused?: boolean };
const key = () => buildSandboxStoreKey("x", `read-conv-${n}`, "test-agent")!;

describe("someone who may not read", () => {
  it.each([["sandbox-create", create], ["sandbox-repo-setup", setup]])("%s: gets no sandbox, and is told who can change that", async (_tool, make) => {
    const claims = k8s.claims().length;
    expect(await make(run("ben", "not-listed"))).toMatch(/was not created\. The person who started this run isn't on the organization's list of who can read its repositories\. An org admin can add/);
    expect(k8s.claims()).toHaveLength(claims);
  }, 30_000);

  it.each([["sandbox-create", create], ["sandbox-repo-setup", setup]])("%s: isn't handed the one a listed person made in the thread, which stays theirs", async (_tool, make) => {
    const { sessionId } = made(await make(run("asha")));
    const claims = k8s.claims().length;
    const answer = await make(run("ben", "not-listed"));
    expect(answer).toMatch(/^Error: This thread's sandbox holds repositories, and this run can't use it\./);
    expect(answer).not.toContain(sessionId);
    expect(k8s.claims()).toHaveLength(claims);
    expect(made(await make(run("asha-again")))).toMatchObject({ sessionId, reused: true });
  }, 30_000);

  it("isn't handed one whose profile has only additional repositories", async () => {
    const { sessionId } = made(await setup(run("asha", undefined, "aux-only")));
    const sent = router.sent.length;
    const answer = await setup(run("ben", "not-listed", "aux-only"));
    expect(answer).toMatch(/^Error: This thread's sandbox holds repositories/);
    expect(answer).not.toContain(sessionId);
    expect(router.sent).toHaveLength(sent);
    expect(made(await setup(run("asha-again", undefined, "aux-only")))).toMatchObject({ sessionId, reused: true });
  }, 30_000);

  it("reaches it with none of the tools, by its id or through the thread, and nothing is sent to it", async () => {
    const { sessionId } = made(await create(run("asha")));
    const ben = run("ben", "not-listed");
    const calls: Array<[string, { execute: typeof sandboxRun.execute }, Record<string, unknown>]> = [
      ["run", sandboxRun, { cmd: "ls" }],
      ["detached", sandboxRunDetached, { cmd: "ls" }],
      ["poll", sandboxPollJob, { jobId: "job-0" }],
      ["write", sandboxWriteFile, { path: "/workspace/a", content: "a" }],
      ["read", sandboxReadFile, { path: "/workspace/a" }],
      ["git-read", gitRead, { repo: "app", args: "log" }],
      ["destroy", sandboxDestroy, {}],
    ];
    const sent = router.sent.length;
    for (const [name, tool, params] of calls) {
      expect(await tool.execute({ ...params, sessionId }, ben), name).toMatch(/^Error: This thread's sandbox holds repositories/);
    }
    expect(await sandboxRun.execute({ cmd: "ls" }, ben)).toMatch(/^Error: This thread's sandbox holds repositories/);
    // the browser, recording, Postman and video tools take the thread's sandbox from here
    expect(await getSandboxSession(key(), ben)).toBeUndefined();
    expect(await getSandboxSession(key(), {})).toBeUndefined();
    expect(router.sent).toHaveLength(sent);
    expect((await getSandboxSession(key(), run("asha-again")))?.id).toBe(sessionId);
  });

  it("still gets a sandbox without repositories, and shares it, and nothing is asked", async () => {
    const first = made(await create(run("ben", "not-listed", "no-repo")));
    expect(made(await create(run("cara", "not-listed", "no-repo")))).toMatchObject({ sessionId: first.sessionId, reused: true });
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, run("dev", "not-listed", "no-repo")))).toMatchObject({ exitCode: 0 });
    expect(signer.readAsked).toEqual([]);
  });
});

describe("setups at the same time", () => {
  it.each([[["asha", "ben"]], [["ben", "asha"]]])("%s: the one who may read gets a sandbox, the other one why not and nothing of it", async (names) => {
    const [first, second] = await Promise.all(names.map((name) => setup(run(name, name === "ben" ? "not-listed" : undefined))));
    const [asha, ben] = names[0] === "asha" ? [first!, second!] : [second!, first!];
    const { sessionId } = made(asha);
    expect(sessionId).toBeTruthy();
    expect(ben).toMatch(/isn't on the organization's list of who can read its repositories/);
    expect(ben).not.toContain(sessionId);
  }, 30_000);

  it("two people who may read share one, and one run's own calls share its refusal", async () => {
    const claims = k8s.claims().length;
    const [a, b] = await Promise.all([setup(run("asha")), setup(run("cara"))]);
    expect(made(b).sessionId).toBe(made(a).sessionId);
    expect(k8s.claims()).toHaveLength(claims + 1);
    n += 1;
    const ben = run("ben", "not-listed");
    signer.requests.length = 0;
    const [c, d] = await Promise.all([setup(ben), setup(ben)]);
    expect(d).toBe(c);
    expect(signer.requests).toHaveLength(1);
  }, 30_000);

  it("when there is no room for one, two runs share that answer", async () => {
    let asked = 0;
    const full = (name: string): ToolExecutionContext => ({
      ...run(name),
      sealForClaim: async () => {
        asked += 1;
        throw new Error("too many sandboxes are starting");
      },
    });
    const said = await Promise.all([setup(full("asha")), setup(full("cara"))]);
    expect(said[0]).toContain("too many sandboxes are starting");
    expect(said[1]).toBe(said[0]);
    expect(asked).toBe(1);
  });

  it("another org's run is told nothing of it", async () => {
    const raj = run("raj");
    orgs.set(raj.sessionId!, "org-2");
    const [asha, theirs] = await Promise.all([setup(run("asha")), setup(raj)]);
    expect(theirs).toMatch(/aren't known to be this run's organization's/);
    expect(theirs).not.toContain(made(asha).sessionId);
  }, 30_000);
});

describe("an agent whose profile was taken away, in a thread with a sandbox from before", () => {
  it("someone who may not read that one gets a sandbox without repositories, and it stays for those who may", async () => {
    const { sessionId } = made(await create(run("asha")));
    const sent = router.sent.length;
    const ben = run("ben", "not-listed", "");
    const plain = made(await create(ben));
    expect(plain.sessionId).not.toBe(sessionId);
    expect(plain).not.toHaveProperty("note");
    expect(router.sent.slice(sent).filter((call) => call.sandbox === sessionId)).toEqual([]);
    expect(made(await create(run("ben-again", "not-listed", "")))).toMatchObject({ sessionId: plain.sessionId, reused: true });
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls" }, ben))).toMatchObject({ exitCode: 0 });
    expect(await sandboxRun.execute({ cmd: "ls", sessionId }, ben)).toMatch(/^Error: This thread's sandbox holds repositories/);
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls", sessionId }, run("asha-again")))).toMatchObject({ exitCode: 0 });
  });

  it("another org's run, and one whose answer didn't come, don't take its place", async () => {
    const { sessionId } = made(await create(run("asha")));
    const raj = run("raj", undefined, "");
    orgs.set(raj.sessionId!, "org-2");
    expect(await create(raj)).toMatch(/aren't known to be this run's organization's/);
    const answers = signer.readAnswer;
    signer.readAnswer = null;
    expect(await create(run("cara", undefined, ""))).toMatch(/couldn't be confirmed/);
    signer.readAnswer = answers;
    expect((await getSandboxSession(key(), run("asha-again")))?.id).toBe(sessionId);
  });
});

describe("a run of another org in the same thread and agent, whose person may read its own org's", () => {
  const other = (name: string, profile = "app") => {
    const ctx = run(name, undefined, profile);
    orgs.set(ctx.sessionId!, "org-2");
    return ctx;
  };
  const REFUSED = /^Error: This thread's sandbox holds repositories, and this run can't use it\. Its repositories aren't known to be this run's organization's\./;

  it.each([["sandbox-create", create], ["sandbox-repo-setup", setup]])("%s: isn't handed it", async (_tool, make) => {
    const { sessionId } = made(await make(run("asha")));
    const answer = await make(other("raj"));
    expect(answer).toMatch(REFUSED);
    expect(answer).not.toContain(sessionId);
    expect(made(await make(run("asha-again")))).toMatchObject({ sessionId, reused: true });
  }, 30_000);

  it("reaches it with no tool, also one that can push, and nothing is sent to it", async () => {
    const mayNotPush = signer.pushAnswer;
    for (const push of [false, true]) {
      n += 1;
      signer.pushAnswer = () => ({ mayPush: push });
      const { sessionId } = made(await create(run("asha")));
      const raj = other("raj");
      const sent = router.sent.length;
      for (const tool of [sandboxRun, sandboxRunDetached, sandboxDestroy]) {
        expect(await tool.execute({ cmd: "ls", sessionId }, raj)).toMatch(REFUSED);
      }
      expect(await sandboxReadFile.execute({ path: "/workspace/a", sessionId }, raj)).toMatch(REFUSED);
      expect(await sandboxRun.execute({ cmd: "ls" }, raj)).toMatch(REFUSED);
      expect(await getSandboxSession(key(), raj)).toBeUndefined();
      expect(router.sent).toHaveLength(sent);
      expect((await getSandboxSession(key(), run("asha-again")))?.id).toBe(sessionId);
    }
    signer.pushAnswer = mayNotPush;
  }, 30_000);
});

describe("the answer", () => {
  it.each([
    ["not-listed", /org admin can add their email or domain/],
    ["no-email", /resets their passkeys.*set one up again/],
    ["no-person", /No person started this run/],
    ["something-new", /couldn't be confirmed/],
  ])("%s is put in words", async (code, text) => {
    expect(await create(run("ben", code))).toMatch(text);
    await create(run("asha"));
    expect(await create(run("ben", code))).toMatch(text);
  });

  it("is asked at every use: someone taken off the list stops at their next step", async () => {
    const asha = run("asha");
    const { sessionId } = made(await create(asha));
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls", sessionId }, asha))).toMatchObject({ exitCode: 0 });
    refused.set(asha.sessionId!, "not-listed");
    expect(await sandboxRun.execute({ cmd: "ls", sessionId }, asha)).toMatch(/isn't on the organization's list/);
  });

  it("counts as no when the data plane doesn't answer, and is asked again", async () => {
    const asha = run("asha");
    const { sessionId } = made(await create(asha));
    const answers = signer.readAnswer;
    signer.readAnswer = null;
    expect(await sandboxRun.execute({ cmd: "ls", sessionId }, asha)).toMatch(/couldn't be confirmed/);
    signer.readAnswer = answers;
    expect(JSON.parse(await sandboxRun.execute({ cmd: "ls", sessionId }, asha))).toMatchObject({ exitCode: 0 });
  });

  it("is no for a run that can't ask", async () => {
    const { sessionId } = made(await create(run("asha")));
    const { read: _read, ...mute } = run("asha-2");
    expect(await sandboxRun.execute({ cmd: "ls", sessionId }, mute)).toMatch(/couldn't be confirmed/);
  });
});
