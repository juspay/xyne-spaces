/**
 * The shared read-only sandboxes through the REAL tools: the real kata-sdk client against a
 * stand-in Kubernetes API and sandbox router, and a stand-in data plane that signs real lists.
 * Each test loads the tools afresh, so no shared sandbox is left over from the test before.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyGitScope } from "../../git-scope/token.js";
import type { ToolExecutionContext } from "../types.js";
import type { RepoSetupConfig } from "./tools.js";
import { startFakeK8s, startFakeRouter, fakeSigner, type ClaimBody, type FakeK8s, type FakeRouter, type FakeSigner } from "./__tests__/fakes.js";

vi.mock("@xyne/kata-sdk", async (importActual) => (await import("./__tests__/unspaced-sdk.js")).unspacedSdk(await importActual()));

const ANNOTATION = "xyne.ai/git-scope";
// made-up hosts and names
const PRIV_URL = "ssh://git@ssh.git.example.test/pay/billing.git";
const PRIV2_URL = "ssh://git@ssh.git.example.test/pay/ledger.git";
const PUB_URL = "https://github.example.test/open/docs.git";

function profile(slug: string, extra: Partial<RepoSetupConfig> = {}): RepoSetupConfig {
  return { slug, name: slug, description: slug, repoUrl: PRIV_URL, defaultBranch: "main", workDir: "/workspace/app", template: "test-tpl", steps: [], ...extra };
}
const aux = (name: string, url: string, workDir = `/workspace/${name}`) => ({ name, url, defaultBranch: "main", workDir });
const noRepo = ({ repoUrl: _none, ...rest }: RepoSetupConfig): RepoSetupConfig => rest;

/** A deployment with both shared sandboxes: neither profile has a workspace owner. */
function profiles(overrides: { privateExtra?: Partial<RepoSetupConfig>; publicExtra?: Partial<RepoSetupConfig> } = {}): Record<string, RepoSetupConfig> {
  return {
    "proj-priv": profile("sandbox-proj-priv-setup"),
    "proj-priv2": profile("sandbox-proj-priv2-setup", { repoUrl: PRIV2_URL, template: "test-tpl-2" }),
    "proj-pub": profile("sandbox-proj-pub-setup", { repoUrl: "git@github.example.test:open/docs.git", template: "test-pub-tpl" }),
    "proj-none": profile("sandbox-proj-none-setup", { repoUrl: "ssh://git@ssh.git.example.test/else/lonely.git", template: "test-none-tpl" }),
    "sbx-git": noRepo(profile("sandbox-sbx-git", { template: "sbx-git-template", workDir: "/workspace", auxRepos: [aux("billing", PRIV_URL), aux("ledger", PRIV2_URL)], ...overrides.privateExtra })),
    "sbx-git-public": noRepo(profile("sandbox-sbx-git-public", { template: "sbx-git-public-template", workDir: "/workspace", auxRepos: [aux("docs", PUB_URL)], ...overrides.publicExtra })),
  };
}

let k8s: FakeK8s;
let router: FakeRouter;
const signer: FakeSigner = fakeSigner();
let conversation = 0;

beforeAll(async () => {
  [k8s, router] = await Promise.all([startFakeK8s(), startFakeRouter()]);
  k8s.useAsKubeconfig();
});
afterAll(async () => {
  k8s.unref();
  await router.close();
});
// what the stand-in vault puts on each profile's list: each shared sandbox has its own
const PRIVATE_LIST = ["git.example.test/pay/billing", "git.example.test/pay/ledger"];
const PUBLIC_LIST = ["github.example.test/open/docs"];
beforeEach(() => {
  signer.reposFor = {
    "sbx-git": PRIVATE_LIST.map((repo) => ({ repo, access: "r" as const })),
    "sbx-git-public": PUBLIC_LIST.map((repo) => ({ repo, access: "r" as const })),
  };
  signer.mode = "sign";
  router.refuseFetch = null;
  router.sharedRepoState = null;
  router.sharedRepoFailReason = "";
  router.jobStatus = null;
  router.execute = null;
  router.files = {};
});

/** The tools, loaded afresh, with these profiles as what claw-auth gives the runtime. */
async function freshTools(configs: Record<string, RepoSetupConfig> = profiles()) {
  vi.resetModules();
  const source = await import("./repo-config-source.js");
  source.setRepoConfigLoader(async () => configs);
  return import("./tools.js");
}

/** A fresh chat of a read-only (automation) run, unless `meta` says otherwise. */
function chat(meta: Record<string, string> = {}): ToolExecutionContext {
  conversation += 1;
  return {
    signSandboxCall: () => ({}),
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: "user-1", orgId: "org-a", conversationId: `routing-conv-${conversation}`, agentSlug: "test-agent", eventType: "automation", ...meta },
    sessionId: `routing-run-${conversation}`,
    ...signer.forRun(`routing-run-${conversation}`),
  };
}

const claimsSince = (n: number): ClaimBody[] => k8s.claims().slice(n);
const sandboxOf = (claim: ClaimBody): string => `sbx-${claim.metadata.name}`;
const cloneJobs = (sandbox?: string) => router.jobs.filter((j) => j.command.includes("clone-repos.sh") && (sandbox === undefined || j.sandbox === sandbox));
const sessionIdIn = (text: string): string => /sessionId: (\S+)/.exec(text)?.[1] ?? "";

/** The claim's list was signed for `profileKey`, for exactly this claim and template, and holds exactly `repos`. */
function expectList(claim: ClaimBody, profileKey: string, repos: string[]) {
  const result = verifyGitScope(claim.metadata.annotations?.[ANNOTATION], {
    keys: { [signer.kid]: signer.publicKeyPem },
    expected: { claim: claim.metadata.name, namespace: claim.metadata.namespace, template: claim.spec.sandboxTemplateRef.name },
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.scope.profile).toBe(profileKey);
  expect(result.scope.repos.map((r) => r.repo).sort()).toEqual([...repos].sort());
}

describe("a read-only run is sent to the shared sandbox that holds its repository", () => {
  it("a private repository: the private shared sandbox, claimed with the private list on its own template", async () => {
    const { sandboxRepoSetup } = await freshTools();
    const before = k8s.claimBodies.length;
    const jobsBefore = router.jobs.length;
    const out = await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat());
    expect(out).not.toMatch(/^Error/);
    expect(out).toContain("READ-ONLY git server (sbx-git)");
    expect(out).toContain("The repository of `proj-priv` is checked out at `/workspace/billing` (folder `billing`).");
    expect(out).toContain("All repos present: billing, ledger");
    const claims = claimsSince(before);
    expect(claims).toHaveLength(1);
    expect(claims[0]!.spec.sandboxTemplateRef.name).toBe("sbx-git-template");
    expectList(claims[0]!, "sbx-git", PRIVATE_LIST);
    // the list is the vault's own: no repository goes with the request
    expect(signer.requests.at(-1)).toMatchObject({ profileKey: "sbx-git", tpl: "sbx-git-template" });
    expect(signer.requests.at(-1)).not.toHaveProperty("repos");
    // the clone script was started once in that sandbox, right after the claim, with the asked repository first
    expect(router.jobs.slice(jobsBefore).map((j) => [j.sandbox, j.command])).toEqual([[sandboxOf(claims[0]!), "bash '/etc/sandbox/clone-repos.sh' 'billing'"]]);
  }, 30_000);

  it("a public repository: the public shared sandbox, claimed with the public list on its own template", async () => {
    const { sandboxRepoSetup } = await freshTools();
    const before = k8s.claimBodies.length;
    const jobsBefore = router.jobs.length;
    const out = await sandboxRepoSetup.execute({ repoName: "proj-pub" }, chat());
    expect(out).not.toMatch(/^Error/);
    expect(out).toContain("READ-ONLY git server (sbx-git-public)");
    expect(out).toContain("All repos present: docs (each at /workspace/<repo>).");
    expect(out).not.toContain("billing");
    const claims = claimsSince(before);
    expect(claims).toHaveLength(1);
    expect(claims[0]!.spec.sandboxTemplateRef.name).toBe("sbx-git-public-template");
    expectList(claims[0]!, "sbx-git-public", PUBLIC_LIST);
    expect(router.jobs.slice(jobsBefore).map((j) => [j.sandbox, j.command])).toEqual([[sandboxOf(claims[0]!), "bash '/etc/sandbox/clone-repos.sh' 'docs'"]]);
  }, 30_000);

  it("each org has a shared sandbox of its own, and one org's run can't name another's", async () => {
    const { sandboxRepoSetup, gitRead } = await freshTools();
    const before = k8s.claimBodies.length;
    const first = sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat()));
    const again = sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat()));
    const other = sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat({ orgId: "org-b" })));
    expect(again).toBe(first);
    expect(other).not.toBe(first);
    expect(claimsSince(before)).toHaveLength(2);
    expect(await gitRead.execute({ repo: "billing", args: "log", sessionId: first }, chat({ orgId: "org-b" }))).toContain("not authorized");
    expect(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat({ orgId: "" }))).toMatch(/^Error: .*organisation/);
  }, 30_000);

  it("one chat that asks for a private and then a public repository gets two sandboxes, each with only its own list", async () => {
    const { sandboxRepoSetup } = await freshTools();
    const before = k8s.claimBodies.length;
    const ctx = chat();
    const first = await sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx);
    const second = await sandboxRepoSetup.execute({ repoName: "proj-pub" }, ctx);
    const again = await sandboxRepoSetup.execute({ repoName: "proj-priv2" }, ctx);
    const claims = claimsSince(before);
    expect(claims.map((c) => c.spec.sandboxTemplateRef.name)).toEqual(["sbx-git-template", "sbx-git-public-template"]);
    expect(sessionIdIn(first)).toBe(sandboxOf(claims[0]!));
    expect(sessionIdIn(second)).toBe(sandboxOf(claims[1]!));
    // a second private repository: the same private sandbox, no third claim
    expect(sessionIdIn(again)).toBe(sandboxOf(claims[0]!));
    expectList(claims[0]!, "sbx-git", PRIVATE_LIST);
    expectList(claims[1]!, "sbx-git-public", PUBLIC_LIST);
  }, 60_000);

  it("a repository on neither list: the run is told so, no sandbox is made and no list is asked for", async () => {
    const { sandboxRepoSetup } = await freshTools();
    const before = k8s.claimBodies.length;
    const asked = signer.requests.length;
    const out = await sandboxRepoSetup.execute({ repoName: "proj-none" }, chat());
    expect(out).toMatch(/^Error: `proj-none` is not in a shared read-only sandbox/);
    expect(out).toContain('"sbx-git" holds: billing, ledger');
    expect(out).toContain('"sbx-git-public" holds: docs');
    expect(k8s.claimBodies.length).toBe(before);
    expect(signer.requests.length).toBe(asked);
  });

  it("with only the private shared sandbox, a public repository is not sent there", async () => {
    const only = profiles();
    delete only["sbx-git-public"];
    const { sandboxRepoSetup } = await freshTools(only);
    const before = k8s.claimBodies.length;
    const out = await sandboxRepoSetup.execute({ repoName: "proj-pub" }, chat());
    expect(out).toMatch(/^Error: `proj-pub` is not in a shared read-only sandbox/);
    expect(k8s.claimBodies.length).toBe(before);
  });
});

describe("the clone is started by the runtime, once, after the claim", () => {
  it("two runs that arrive together share one sandbox and one clone pass", async () => {
    const { sandboxRepoSetup } = await freshTools();
    const before = k8s.claimBodies.length;
    const jobsBefore = router.jobs.length;
    // the pass keeps running; both repositories are there when asked
    router.jobStatus = (job) => (job.command.includes("clone-repos.sh") ? { done: false, exitCode: null } : undefined);
    const [a, b] = await Promise.all([
      sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat()),
      sandboxRepoSetup.execute({ repoName: "proj-priv2" }, chat()),
    ]);
    expect(a).not.toMatch(/^Error/);
    expect(b).not.toMatch(/^Error/);
    expect(claimsSince(before)).toHaveLength(1);
    expect(sessionIdIn(a)).toBe(sessionIdIn(b));
    expect(router.jobs.slice(jobsBefore).filter((j) => j.command.includes("clone-repos.sh"))).toHaveLength(1);
  }, 30_000);

  it("a later run for another repository of the same sandbox neither claims again nor starts a second pass while the first is running", async () => {
    const { sandboxRepoSetup } = await freshTools();
    router.jobStatus = (job) => (job.command.includes("clone-repos.sh") ? { done: false, exitCode: null } : undefined);
    const first = await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat());
    const before = k8s.claimBodies.length;
    const second = await sandboxRepoSetup.execute({ repoName: "proj-priv2" }, chat());
    expect(second).toContain("The repository of `proj-priv2` is checked out at `/workspace/ledger`");
    expect(k8s.claimBodies.length).toBe(before);
    expect(cloneJobs(sessionIdIn(first))).toHaveLength(1);
  }, 30_000);

  it("a repository whose clone failed: the agent gets an error that names it", async () => {
    const { sandboxRepoSetup } = await freshTools();
    router.sharedRepoState = (_sandbox, command) => (command.includes("/.sbx-git-ready/billing'") ? "failed" : "ready");
    router.sharedRepoFailReason = "fatal: remote error: git-gateway: refused (made-up-reason): a made-up refusal";
    const out = await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat());
    expect(out).toBe(
      "Error: `billing` is not available in the shared read-only sandbox: its clone failed: " +
        "fatal: remote error: git-gateway: refused (made-up-reason): a made-up refusal. Ask again to have it tried again.",
    );
    // another repository of the same sandbox is still served
    const other = await sandboxRepoSetup.execute({ repoName: "proj-priv2" }, chat());
    expect(other).not.toMatch(/^Error/);
  }, 30_000);

  it("a repository that is not cloned in time: an error that names it, bounded by the profile's clone timeout", async () => {
    const { sandboxRepoSetup } = await freshTools(profiles({ privateExtra: { cloneTimeoutMs: 1_000 } }));
    router.sharedRepoState = () => "waiting";
    router.jobStatus = (job) => (job.command.includes("clone-repos.sh") ? { done: false, exitCode: null } : undefined);
    const started = Date.now();
    const out = await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat());
    expect(out).toMatch(/^Error: `billing` is not available in the shared read-only sandbox: it was not cloned within 1s/);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  it("the clone pass ended without the repository: an error that names it", async () => {
    const { sandboxRepoSetup } = await freshTools();
    router.sharedRepoState = () => "waiting";
    router.jobStatus = (job) => (job.command.includes("clone-repos.sh") ? { done: true, exitCode: 2 } : undefined);
    const out = await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat());
    expect(out).toMatch(/^Error: `billing` is not available in the shared read-only sandbox: the clone pass ended without cloning it \(exit 2\)/);
  }, 30_000);
});

describe("git-read in a shared sandbox", () => {
  it("goes sealed, with the folder the sandbox's own profile gives for that repository", async () => {
    const { sandboxRepoSetup, gitRead } = await freshTools(profiles({ privateExtra: { auxRepos: [aux("billing", PRIV_URL, "/workspace/src/billing-service"), aux("ledger", PRIV2_URL)] } }));
    const ctx = chat();
    expect(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx)).toContain("checked out at `/workspace/src/billing-service`");
    const calls: unknown[] = [];
    const sealed = {
      ...ctx,
      sealedSandboxCall: async ({ target, tool, args, timeoutMs }: { target: { readOnly: boolean; shared: boolean }; tool: string; args: unknown; timeoutMs: number }) => {
        calls.push({ readOnly: target.readOnly, shared: target.shared, tool, args, timeoutMs });
        return { text: "the result's marker", failed: false };
      },
    };
    router.sent.length = 0;
    expect(await gitRead.execute({ repo: "billing", args: "the marker" }, sealed)).toBe("the result's marker");
    expect(calls).toEqual([{ readOnly: true, shared: true, tool: "git", args: { folder: "/workspace/src/billing-service", args: "the marker" }, timeoutMs: 60_000 }]);
    // never as a plain command
    expect(await gitRead.execute({ repo: "billing", args: "log" }, ctx)).toMatch(/^Error: this run can't make sealed sandbox calls/);
    expect(router.sent).toEqual([]);
  }, 30_000);
});

describe("what an agent may use in a shared read-only sandbox", () => {
  const shared = async () => {
    const tools = await freshTools();
    const ctx = chat();
    const out = await tools.sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx);
    const sessionId = /sessionId: (\S+)/.exec(out)![1]!;
    router.sent.length = 0;
    return { tools, ctx, sessionId };
  };

  it("runs no command of the agent's", async () => {
    const { tools, ctx, sessionId } = await shared();
    for (const cmd of ["cat /workspace/billing/a", "ls", "id"]) {
      expect(await tools.sandboxRun.execute({ sessionId, cmd }, ctx)).toMatch(/runs no commands/);
      expect(await tools.sandboxRunDetached.execute({ sessionId, cmd }, ctx)).toMatch(/runs no commands/);
    }
    expect(await tools.sandboxRun.execute({ cmd: "ls" }, ctx)).toMatch(/runs no commands/);
    expect(await tools.sandboxPollJob.execute({ sessionId, jobId: "job-0" }, ctx)).toMatch(/runs no commands/);
    expect(router.sent).toEqual([]);
  });

  it("reads and delivers only files in /workspace, links followed", async () => {
    const { tools, ctx, sessionId } = await shared();
    const real: Record<string, string> = { "/workspace/link": "/etc/hosts", "/workspace/key": "/workspace/.ssh/id_rsa", "/workspace/none": "" };
    router.execute = (_sandbox, command) => {
      const path = /^realpath -- '(.*)'$/.exec(command)?.[1];
      return path === undefined ? undefined : { stdout: `${real[path] ?? path}\n`, stderr: "", exit_code: real[path] === "" ? 1 : 0 };
    };
    for (const path of ["/proc/1/cmdline", "/workspace/../etc/hosts", "workspace/a", "/workspacex/a", "/workspace/link"]) {
      expect(await tools.sandboxReadFile.execute({ sessionId, path }, ctx), path).toMatch(/not in \/workspace/);
      expect(await tools.sandboxDeliverFiles.execute({ sessionId, paths: [path] }, ctx), path).toMatch(/not in \/workspace/);
    }
    expect(await tools.sandboxReadFile.execute({ sessionId, path: "/workspace/key" }, ctx)).toMatch(/credential file/);
    expect(await tools.sandboxReadFile.execute({ sessionId, path: "/workspace/none" }, ctx)).toMatch(/was not found/);
    router.files = { "/workspace/billing/a.txt": "hello" };
    expect(JSON.parse(await tools.sandboxReadFile.execute({ sessionId, path: "/workspace/billing/a.txt" }, ctx))).toMatchObject({ content: "hello" });
  });
});
