/**
 * A conversation's sandbox outlives the process that made it. A fresh copy of the tools' module
 * stands for the new process. Every KataClient here is given a client of the fake Kubernetes API, so
 * none is built from the machine's own login.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { KataClientOptions } from "@xyne/kata-sdk";
import type { ToolExecutionContext } from "../types.js";
import { setRepoConfigLoader } from "./repo-config-source.js";
import type { RepoSetupConfig } from "./tools.js";
import { startFakeK8s, startFakeRouter, fakeSigner, type FakeK8s, type FakeRouter } from "./__tests__/fakes.js";

const PROFILE: RepoSetupConfig = {
  slug: "sandbox-app-setup", name: "app", description: "app", repoUrl: "ssh://git@example.test/acme/app.git",
  defaultBranch: "main", workDir: "/workspace/app", template: "test-tpl", steps: [],
};
const signer = fakeSigner();
let k8s: FakeK8s;
let router: FakeRouter;
let conversation = 0;

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  signer.reposFor["app"] = [{ repo: "example.test/acme/app", access: "rw" }];
});
afterAll(async () => {
  setRepoConfigLoader(null);
  k8s.unref();
  await router.close();
});
beforeEach(() => {
  conversation += 1;
  signer.pushAnswer = () => ({ mayPush: true });
  signer.orgOf = () => "org-1";
  router.stdoutFor = null;
  router.starting = false;
});

async function newProcess() {
  vi.resetModules();
  vi.doMock("@xyne/kata-sdk", async (importActual) => {
    const sdk = await importActual<typeof import("@xyne/kata-sdk")>();
    const k8sClient = k8s.client() as NonNullable<KataClientOptions["k8sClient"]>;
    return {
      ...sdk,
      KataClient: class extends sdk.KataClient {
        constructor(options: KataClientOptions) {
          super({ ...options, k8sClient, minCreateSpacingMs: 0 });
        }
      },
    };
  });
  (await import("./repo-config-source.js")).setRepoConfigLoader(async () => ({ app: PROFILE }));
  return import("./tools.js");
}
const chat = (meta: Record<string, string> = {}): ToolExecutionContext => ({
  signSandboxCall: () => ({}),
  config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns" },
  meta: { userId: "user-1", conversationId: `conv-${conversation}`, agentSlug: "agent-1", sandboxRepo: "app", ...meta },
  sessionId: "run-1",
  ...signer.forRun("run-1"),
});

it("a new process uses the same sandbox, by its id, by its conversation and in its setup", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  const claims = k8s.claimBodies.length;

  expect(JSON.parse(await (await newProcess()).sandboxRun.execute({ sessionId, cmd: "ls" }, chat())).exitCode).toBe(0);
  expect(router.sent.at(-1)).toMatchObject({ sandbox: sessionId });
  await (await newProcess()).sandboxRun.execute({ cmd: "ls" }, chat());
  expect(router.sent.at(-1)).toMatchObject({ sandbox: sessionId });
  expect(JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()))).toMatchObject({ sessionId, reused: true });
  expect(k8s.claimBodies.length).toBe(claims);
});

it("is shared as inside one process: by a thread's people, for the same agent", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  await (await newProcess()).sandboxRun.execute({ cmd: "ls" }, chat({ userId: "user-2" }));
  expect(router.sent.at(-1)).toMatchObject({ sandbox: sessionId });
  for (const other of [{ conversationId: "another" }, { agentSlug: "agent-2" }]) {
    const said = await (await newProcess()).sandboxRun.execute({ sessionId, cmd: "ls" }, chat(other));
    expect(said).toContain(`Session ${sessionId} not found`);
    expect(said).toContain("uncommitted changes");
  }
});

it("an agent that keeps people apart finds only the person's own", async () => {
  const twin = { agentSlug: "digital-twin" };
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat(twin)));
  expect(await (await newProcess()).sandboxRun.execute({ sessionId, cmd: "ls" }, chat({ ...twin, userId: "user-2" }))).toContain("not found");
  expect(await (await newProcess()).sandboxRun.execute({ sessionId, cmd: "ls" }, chat(twin))).toContain('"exitCode":0');
});

it("using an older sandbox by its id leaves the thread with the one it uses", async () => {
  const [first, second] = [await newProcess(), await newProcess()];
  const old = JSON.parse(await first.sandboxCreate.execute({}, chat())).sessionId;
  k8s.hidden = true;
  const current = JSON.parse(await second.sandboxCreate.execute({}, chat())).sessionId;
  k8s.hidden = false;
  await second.sandboxRun.execute({ sessionId: old, cmd: "ls" }, chat());
  expect(router.sent.at(-1)).toMatchObject({ sandbox: old });
  await second.sandboxRun.execute({ cmd: "ls" }, chat());
  expect(router.sent.at(-1)).toMatchObject({ sandbox: current });
});

it("keeps what its git list allows: whether the run may push is asked again", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  signer.pushAnswer = () => ({ mayPush: false, reason: "not-listed" });
  const { sandboxRun } = await newProcess();
  expect(await sandboxRun.execute({ sessionId, cmd: "ls" }, chat())).toContain("this run only fetches");
});

it("keeps the org its git list is for: a run of another org can't use it", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  const { sandboxRun, sandboxCreate } = await newProcess();
  const theirs = { ...chat(), sessionId: "run-2", ...signer.forRun("run-2") };
  signer.orgOf = (id) => (id === "run-2" ? "org-2" : "org-1");
  for (const said of [await sandboxRun.execute({ sessionId, cmd: "ls -la" }, theirs), await sandboxRun.execute({ cmd: "ls -la" }, theirs), await sandboxCreate.execute({}, theirs)]) {
    expect(said).toContain("aren't known to be this run's organization's");
  }
  const reached = () => router.sent.filter((call) => call.sandbox === sessionId && call.kind === "command" && call.command.includes("ls -la")).length;
  expect(reached()).toBe(0);
  expect(JSON.parse(await sandboxRun.execute({ sessionId, cmd: "ls -la" }, chat())).exitCode).toBe(0);
  expect(reached()).toBe(1);
});

it("one whose git list can't be read is nobody's, and nothing is asked", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  const claim = k8s.claims().at(-1)!;
  const [name, list] = Object.entries(claim.metadata.annotations!).find(([, value]) => value.split(".").length === 3)!;
  const unreadable = { ...claim, metadata: { ...claim.metadata, annotations: { ...claim.metadata.annotations, [name]: list.split(".")[0] } } };
  await fetch(`${k8s.url}/apis/extensions.agents.x-k8s.io/v1alpha1/namespaces/test-ns/sandboxclaims`, { method: "POST", body: JSON.stringify(unreadable) });
  signer.readAsked.length = 0;
  expect(await (await newProcess()).sandboxRun.execute({ sessionId, cmd: "ls" }, chat())).toContain("aren't known to be this run's organization's");
  expect(signer.readAsked).toEqual([]);
});

it("a sandbox that is fetch only because of the run stays that", async () => {
  signer.pushAnswer = () => ({ mayPush: false, reason: "not-listed" });
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  const { sandboxRun, getSandboxSession, isLimitedSandbox, buildSandboxStoreKey } = await newProcess();
  await sandboxRun.execute({ sessionId, cmd: "ls" }, chat());
  const key = buildSandboxStoreKey("user-1", `conv-${conversation}`, "agent-1")!;
  expect(isLimitedSandbox((await getSandboxSession(key, chat()))!)).toBe(true);
});

it("the claim and its list last a little over the longest run", async () => {
  await (await newProcess()).sandboxCreate.execute({ timeoutMs: 60_000 }, chat());
  const claim = k8s.claims().at(-1)!;
  const hours = (Date.parse(claim.spec.lifecycle.shutdownTime) - Date.now()) / 3_600_000;
  expect(hours).toBeGreaterThan(3.4);
  expect(hours).toBeLessThan(3.6);
  expect(signer.requests.at(-1)!.exp).toBe(Math.ceil(Date.parse(claim.spec.lifecycle.shutdownTime) / 1000));
});

it("a sandbox made for one command says that nothing is kept", async () => {
  expect(JSON.parse(await (await newProcess()).sandboxRun.execute({ cmd: "ls" }, chat())).note).toContain("nothing it wrote is kept");
  expect(k8s.claims().at(-1)!.metadata.labels).toBeUndefined();
});

/** What the sandbox says of its setup and of the work in it. */
const sandboxSays = (ready: string, work: string) => {
  router.stdoutFor = (command) => (command.startsWith('cat "$HOME/.sandbox-ready"') ? ready : command.includes("--porcelain") && command.endsWith("echo none") ? work : undefined);
};
const setUpAgain = async (tools: Awaited<ReturnType<typeof newProcess>>) => {
  const before = router.jobs.length;
  const said = JSON.parse(await tools.sandboxRepoSetup.execute({ write: true, branchName: "feature" }, chat())) as { sessionId: string; note?: string };
  return { ...said, stepsStarted: router.jobs.slice(before).some((job) => job.sandbox === said.sessionId && job.command.includes("READY_FILE=")) };
};

it.each([
  ["cut off, nothing in it", "missing", "none", true],
  ["cut off, with work in it", "missing", "", true],
  ["running in the background", "syncing", "none", false],
  ["finished", "ready", "none", false],
])("a setup that is %s: the same sandbox, and its steps start only when they never did", async (_name, ready, work, started) => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  sandboxSays(ready, work);
  const before = router.jobs.length;
  expect(await setUpAgain(await newProcess())).toMatchObject({ sessionId, stepsStarted: started });
  // the first setup's reset only where there is nothing to lose
  expect(router.jobs.slice(before).some((job) => job.command.includes("reset --hard"))).toBe(ready === "missing" && work === "none");
}, 30_000);

it.each([["none", false], ["", true]])("a sandbox with less time left than a long run is replaced when it holds no work (%o)", async (work, kept) => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  sandboxSays("ready", work);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60 * 60_000 });
  try {
    const again = await setUpAgain(await newProcess());
    expect(again.sessionId === sessionId).toBe(kept);
    if (!kept) expect(again.note).toMatch(new RegExp(`${sessionId}.*ignored files and running jobs were not carried over.*reached by its id`));
    if (kept) expect(again.note).toMatch(/ends at .* in 1(49|50) minutes.*push before then/);
  } finally {
    vi.useRealTimers();
  }
}, 30_000);

/** A clone of a repository with branches main and dev, and what runs in them. */
async function clone() {
  const { checkoutAgainCommand, unpushedWorkCommand } = await newProcess();
  const dir = mkdtempSync(join(tmpdir(), "take-up-"));
  const sh = (cmd: string) => execFileSync("bash", ["-c", cmd], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (where: string, text: string) => sh(`cd ${where} && git -c user.name=t -c user.email=t@example.test commit -q --allow-empty -m ${text}`);
  // What a push from `where` leaves on origin: origin fetches the branches itself, so nothing is pushed.
  const publish = (where: string, ...branches: string[]) => sh(`git -C origin.git fetch -q ../${where} ${branches.map((b) => `+${b}:${b}`).join(" ")}`);
  sh("git init -q --bare -b main origin.git && git init -q -b main other");
  commit("other", "one");
  sh("git -C other branch dev");
  publish("other", "main", "dev");
  sh("git clone -q --single-branch origin.git app");
  return {
    sh, commit, publish,
    checkout: (branch: string, base = "main") => sh(checkoutAgainCommand(`${dir}/app`, branch, base, "main")).split("\n").filter(Boolean),
    log: (branch: string) => sh(`cd app && git log --format=%s ${branch}`).split("\n"),
    work: () => { try { return sh(unpushedWorkCommand([`${dir}/app`])); } catch { return ""; } },
  };
}

it("checking a branch out again keeps the sandbox's own commits, and takes origin's when it has none", async () => {
  const { commit, publish, checkout, log } = await clone();
  expect(checkout("feature")).toEqual([]);
  commit("app", "mine");
  expect(checkout("feature")).toEqual(["kept feature"]);
  publish("app", "feature");
  commit("app", "more");
  expect(checkout("feature")).toEqual(["kept feature"]);
  expect(log("feature")).toEqual(["more", "mine", "one"]);
}, 30_000);

it("a branch rewritten on origin is taken, unless the sandbox added to it: then they are said to differ", async () => {
  const { sh, commit, publish, checkout, log } = await clone();
  const rewrite = (text: string) => {
    sh("cd other && git checkout -q -B feature main");
    commit("other", text);
    publish("other", "feature");
  };
  rewrite("first");
  checkout("feature");
  rewrite("second");
  expect(checkout("feature")).toEqual([]);
  expect(log("feature")).toEqual(["second", "one"]);
  commit("app", "mine");
  rewrite("third");
  expect(checkout("feature")).toEqual(["kept feature", "differs feature"]);
  expect(log("feature")).toEqual(["mine", "second", "one"]);
}, 30_000);

it("a new branch is cut from the sandbox's own commits on its base, but from origin's default branch", async () => {
  const { sh, commit, publish, checkout, log, work } = await clone();
  checkout("dev");
  commit("app", "mine");
  checkout("feature", "dev");
  expect(log("feature")).toEqual(["mine", "one"]);
  checkout("main");
  commit("app", "stray");
  const stray = sh("cd app && git rev-parse --short HEAD");
  publish("app", "dev", "feature");
  expect(checkout("other-feature", "main")).toEqual([`saved main refs/claw/dropped/main-${stray}`]);
  expect(log("other-feature")).toEqual(["one"]);
  expect(log(`refs/claw/dropped/main-${stray}`)).toEqual(["stray", "one"]);
  expect(work()).toBe("");
}, 30_000);

it("knows whether a sandbox holds work that origin doesn't have", async () => {
  const { sh, commit, publish, checkout, work } = await clone();
  checkout("feature");
  expect(work()).toBe("none");
  sh("touch app/new");
  expect(work()).toBe("");
  sh("rm app/new");
  commit("app", "mine");
  expect(work()).toBe("");
  publish("app", "feature");
  expect(work()).toBe("none");
  sh("cd app && git worktree add -q --detach ../tree");
  expect(work()).toBe("none");
  sh("touch tree/new");
  expect(work()).toBe("");
}, 30_000);

it("a new sandbox in place of a dead one says that the work in it is lost", async () => {
  const { sandboxCreate, sandboxRepoSetup } = await newProcess();
  const { sessionId } = JSON.parse(await sandboxCreate.execute({}, chat()));
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 9 * 60_000 });
  const send = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (new Headers(init?.headers).get("X-Sandbox-ID") === sessionId) throw new Error("socket hang up");
    return send(url, init);
  });
  try {
    const again = JSON.parse(await sandboxRepoSetup.execute({ write: true, branchName: "feature" }, chat()));
    expect(again.sessionId).not.toBe(sessionId);
    expect(again.note).toContain("uncommitted changes");
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}, 30_000);

it("a sandbox that is still starting is waited for before it is used, and its setup is done", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  sandboxSays("missing", "none");
  router.starting = true;
  const again = setUpAgain(await newProcess());
  expect(await Promise.race([again, new Promise((r) => setTimeout(() => r("waiting"), 5_000))])).toBe("waiting");
  router.starting = false;
  expect(await again).toMatchObject({ sessionId, stepsStarted: true });
}, 30_000);

it("a sandbox that never started is replaced without a word on lost work", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  const tools = await newProcess();
  const { Session } = await import("@xyne/kata-sdk");
  vi.spyOn(Session.prototype, "waitUntilReady").mockRejectedValue(new Error("Timed out"));
  const again = JSON.parse(await tools.sandboxCreate.execute({}, chat()));
  expect(again.sessionId).not.toBe(sessionId);
  expect(again.note).toBe(`The conversation's previous sandbox ${sessionId} didn't start in time.`);
});

it("a setup whose state can't be read is not taken for a finished one", async () => {
  const tools = await newProcess();
  await tools.sandboxCreate.execute({}, chat());
  router.starting = true;
  const jobs = router.jobs.length;
  expect(await tools.sandboxRepoSetup.execute({ write: true, branchName: "feature" }, chat())).toContain("how far its setup got is unknown");
  expect(router.jobs.length).toBe(jobs);
}, 30_000);
