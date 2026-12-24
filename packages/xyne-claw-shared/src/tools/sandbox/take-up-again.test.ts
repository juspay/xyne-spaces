/**
 * A conversation's sandbox outlives the process that made it. A fresh copy of the tools' module
 * stands for the new process; the claims are in a fake Kubernetes API, as in git-scope-sandbox.test.ts.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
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
  k8s.useAsKubeconfig();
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
  router.stdoutFor = null;
});

async function newProcess() {
  vi.resetModules();
  (await import("./repo-config-source.js")).setRepoConfigLoader(async () => ({ app: PROFILE }));
  return import("./tools.js");
}
const chat = (meta: Record<string, string> = {}): ToolExecutionContext => ({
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

it.each([{ userId: "user-2" }, { conversationId: "another" }, { agentSlug: "agent-2" }])("isn't found by a run with %o", async (other) => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  const said = await (await newProcess()).sandboxRun.execute({ sessionId, cmd: "ls" }, chat(other));
  expect(said).toContain(`Session ${sessionId} not found`);
  expect(said).toContain("uncommitted changes");
});

it("keeps what its git list allows: whether the run may push is asked again", async () => {
  const { sessionId } = JSON.parse(await (await newProcess()).sandboxCreate.execute({}, chat()));
  signer.pushAnswer = () => ({ mayPush: false, reason: "not-listed" });
  const { sandboxRun } = await newProcess();
  expect(await sandboxRun.execute({ sessionId, cmd: "ls" }, chat())).toContain("this run only fetches");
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

it("setting up a sandbox again keeps the branch's commits that aren't on origin", async () => {
  await (await newProcess()).sandboxCreate.execute({}, chat());
  await (await newProcess()).sandboxRepoSetup.execute({ write: true, branchName: "feature" }, chat());
  const checkout = router.jobs.filter((job) => job.command.includes("git fetch origin feature")).at(-1)!.command;

  const dir = mkdtempSync(join(tmpdir(), "take-up-"));
  const sh = (cmd: string) => execFileSync("bash", ["-c", cmd], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const commit = (text: string) => `git -c user.name=t -c user.email=t@example.test commit -q --allow-empty -m ${text}`;
  sh(`git init -q -b main origin && cd origin && ${commit("one")} && cd .. && git clone -q origin app && cd app && git checkout -q -b feature && ${commit("mine")}`);
  const setUp = () => sh(`${checkout.replaceAll("/workspace/app", `${dir}/app`)} >/dev/null; cd ${dir}/app && git branch --show-current && git log -1 --format=%s`);
  // not on origin
  expect(setUp()).toBe("feature\nmine");
  // on origin, one commit behind
  sh(`cd app && git push -q origin feature && ${commit("more")}`);
  expect(setUp()).toBe("feature\nmore");
  // origin is ahead
  sh(`cd app && git push -q origin feature && cd ../origin && git checkout -q feature && ${commit("theirs")}`);
  expect(setUp()).toBe("feature\ntheirs");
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
