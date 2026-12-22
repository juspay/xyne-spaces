/**
 * The shared read-only sandboxes through the REAL tools: the real kata-sdk client against a
 * stand-in Kubernetes API and sandbox router, and a TEST ONLY stand-in for the data plane's
 * seal-for-claim (base64 of plain JSON, with no signature).
 * Each test loads the tools afresh, so no shared sandbox is left over from the test before.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "../types.js";
import type { RepoSetupConfig } from "./tools.js";
import { fakeSigner, standInBundleOf, startFakeK8s, startFakeRouter, type ClaimBody, type FakeK8s, type FakeRouter } from "./__tests__/fakes.js";

/** The only annotation the gateway reads: the claim's signed bundle. */
const ANNOTATION = "xyne.ai/sealed-credentials";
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
const signer = fakeSigner();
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
  signer.sealMode = "seal";
  router.refuseFetch = null;
  router.sharedRepoState = null;
  router.sharedRepoFailReason = "";
  router.jobStatus = null;
  router.execute = null;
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
    config: { KATA_ROUTER_URL: router.url, KATA_NAMESPACE: "test-ns", KATA_TEMPLATE: "kata-workspace-template" },
    meta: { userId: "user-1", conversationId: `routing-conv-${conversation}`, agentSlug: "test-agent", eventType: "automation", orgId: "org-a", ...meta },
    sessionId: `routing-run-${conversation}`,
    sealForClaim: signer.sealForClaim,
  };
}

const claimsSince = (n: number): ClaimBody[] => k8s.claims().slice(n);
const sandboxOf = (claim: ClaimBody): string => `sbx-${claim.metadata.name}`;
const cloneJobs = (sandbox?: string) => router.jobs.filter((j) => j.command.includes("clone-repos.sh") && (sandbox === undefined || j.sandbox === sandbox));
const sessionIdIn = (text: string): string => /sessionId: (\S+)/.exec(text)?.[1] ?? "";

/** The claim's bundle was signed for `profileKey`, for exactly this claim and template, and holds exactly `repos`. */
function expectList(claim: ClaimBody, profileKey: string, repos: string[]) {
  const bundle = standInBundleOf(claim.metadata.annotations?.[ANNOTATION]);
  expect(bundle).toMatchObject({ profile: profileKey, claim: claim.metadata.name, ns: claim.metadata.namespace, tpl: claim.spec.sandboxTemplateRef.name });
  expect(bundle!.repos.map((r) => r.repo).sort()).toEqual([...repos].sort());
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
    const asked = signer.seals.length;
    const out = await sandboxRepoSetup.execute({ repoName: "proj-none" }, chat());
    expect(out).toMatch(/^Error: `proj-none` is not in a shared read-only sandbox/);
    expect(out).toContain('"sbx-git" holds: billing, ledger');
    expect(out).toContain('"sbx-git-public" holds: docs');
    expect(k8s.claimBodies.length).toBe(before);
    expect(signer.seals.length).toBe(asked);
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

describe("a shared sandbox is one Claw org's", () => {
  it("another org's run never gets it: a sandbox of its own is claimed, and the first one's id is refused", async () => {
    const { sandboxRepoSetup, sandboxRun, gitRead } = await freshTools();
    const before = k8s.claimBodies.length;
    const first = sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat({ orgId: "org-a" })));
    const other = chat({ orgId: "org-b" });
    const second = sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, other));
    expect(first).not.toBe("");
    expect(second).not.toBe("");
    expect(second).not.toBe(first);
    expect(claimsSince(before)).toHaveLength(2);
    // the first org's sandbox, named outright by a run of the second org
    const run = await sandboxRun.execute({ sessionId: first, command: "ls /workspace" }, other);
    expect(run).toContain("is not authorized for this user/conversation");
    expect(await gitRead.execute({ sessionId: first, repo: "billing", args: "log -1" }, other)).toMatch(/^Error/);
    // its own org's other chats still share the first one
    expect(sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat({ orgId: "org-a" })))).toBe(first);
    expect(claimsSince(before)).toHaveLength(2);
  }, 30_000);

  it("two orgs that ask at the same moment get two sandboxes", async () => {
    const { sandboxRepoSetup } = await freshTools();
    const before = k8s.claimBodies.length;
    const [a, b] = await Promise.all(["org-a", "org-b"].map((orgId) => sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat({ orgId }))));
    expect(sessionIdIn(a!)).not.toBe(sessionIdIn(b!));
    expect(claimsSince(before)).toHaveLength(2);
  }, 30_000);

  it("a run that names no org gets none", async () => {
    const { sandboxRepoSetup } = await freshTools();
    const before = k8s.claimBodies.length;
    expect(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, chat({ orgId: "" }))).toMatch(/^Error: The shared read-only sandbox is not available: this run names no organization/);
    expect(claimsSince(before)).toHaveLength(0);
  });
});

describe("sandbox-run in a shared sandbox runs only programs that can neither write nor run anything", () => {
  it("a program with an option that writes a file or runs another program is refused, and nothing reaches the sandbox", async () => {
    const { sandboxRepoSetup, sandboxRun } = await freshTools();
    const ctx = chat();
    const sessionId = sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx));
    expect(sessionId).not.toBe("");
    const commandsBefore = router.sent.filter((s) => s.kind === "command").length;
    // each of these writes a file or runs a program through an ordinary option, with no shell symbol in it
    const writesOrRuns = [
      "rg --pre bash x /workspace/billing/build.sh",
      "rg --hostname-bin=/workspace/billing/build.sh hello /workspace/billing",
      "rg -z hello /workspace/billing",
      "sort -o /workspace/billing/README.md /workspace/billing/notes.txt",
      "sort --compress-program=bash -S 1 /workspace/billing/build.sh",
      "uniq /workspace/billing/notes.txt /workspace/billing/README.md",
      "tree -o /workspace/billing/README.md /workspace",
      "yq -i .name=planted /workspace/billing/config.yaml",
      "file -C -m /workspace/billing/magic",
      "/usr/bin/rg --pre bash x /workspace/billing/build.sh",
    ];
    for (const command of writesOrRuns) {
      expect(await sandboxRun.execute({ sessionId, command }, ctx), command).toMatch(/^Error: This is the READ-ONLY git sandbox \(sbx-git\)/);
    }
    expect(router.sent.filter((s) => s.kind === "command").length).toBe(commandsBefore);
  }, 30_000);

  it("a plain read still runs", async () => {
    const { sandboxRepoSetup, sandboxRun } = await freshTools();
    const ctx = chat();
    const sessionId = sessionIdIn(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx));
    for (const command of ["cat /workspace/billing/README.md", "grep -rn hello /workspace/billing", "ls -la /workspace", "head -n 5 /workspace/billing/README.md", "jq .name /workspace/billing/package.json"]) {
      const sent = router.sent.length;
      expect(await sandboxRun.execute({ sessionId, command }, ctx), command).not.toMatch(/^Error/);
      expect(router.sent.slice(sent).some((s) => s.kind === "command" && s.command.includes(command)), command).toBe(true);
    }
  }, 30_000);
});

describe("git-read in a shared sandbox", () => {
  const scratch = mkdtempSync(join(tmpdir(), "git-read-proof-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  /** A real repository at <scratch>/workspace/<name>, and a router that REALLY runs git-read's commands in it. */
  function realRepo(name: string): string {
    const dir = join(scratch, "workspace", name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "hello.txt"), "hello from the shared sandbox\n");
    git("add", "hello.txt");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-q", "-m", "first");
    return dir;
  }
  function runForReal() {
    router.execute = (_sandbox, command) => {
      if (!command.startsWith("git -C '")) return undefined;
      // the sandbox's /workspace is this test's scratch folder
      const local = command.replaceAll("'/workspace/", `'${scratch}/workspace/`);
      const done = spawnSync("sh", ["-c", local], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: scratch, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
      return { stdout: done.stdout ?? "", stderr: done.stderr ?? "", exit_code: done.status ?? 1 };
    };
  }

  it("an option that makes git run a program, write a file or delete a branch is refused, and nothing is run", async () => {
    const repoDir = realRepo("billing");
    execFileSync("git", ["-C", repoDir, "branch", "victim"], { stdio: "pipe" });
    const marker = join(scratch, "ran-a-program");
    const { sandboxRepoSetup, gitRead } = await freshTools();
    const ctx = chat();
    expect(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx)).not.toMatch(/^Error/);
    runForReal();
    const ran: string[] = [];
    const real = router.execute!;
    router.execute = (sandbox, command) => {
      if (command.startsWith("git -C '")) ran.push(command);
      return real(sandbox, command);
    };
    const refused = async (args: string[], message: RegExp) => {
      expect(await gitRead.execute({ repo: "billing", args }, ctx)).toMatch(message);
    };

    // the security review's example: fetch from a local path, with the "program on the other end" set to a command
    await refused(["fetch", `--upload-pack=touch ${marker}`, repoDir], /^Error: option '--upload-pack' names the program git runs for the other end/);
    // its shortened spelling, which git reads as the same option
    await refused(["fetch", `--upload-pa=touch ${marker}`, repoDir], /^Error: option '--upload-pa' \(read by git as --upload-pack\)/);
    // a helper transport, and an option where a repository is expected
    await refused(["fetch", `ext::touch ${marker}`], /names a helper transport/);
    await refused(["fetch", "--", `--upload-pack=touch ${marker}`, repoDir], /starts with "-" where a repository or ref is expected/);
    // grep's "open the matching files in a program", alone and inside a group of short options
    await refused(["grep", `-Otouch ${marker}`, "hello"], /^Error: option '-O' makes git grep open the matching files in a program/);
    await refused(["grep", `-nOtouch ${marker}`, "hello"], /^Error: option '-O' makes git grep open the matching files in a program/);
    await refused(["grep", `--open-files-in-pager=touch ${marker}`, "hello"], /makes git open the matching files in a program/);
    // writing a file
    await refused(["log", `--output=${marker}`, "-1"], /^Error: option '--output' writes the result to a file/);
    // deleting a branch through a group of short options, or a shortened long one
    await refused(["branch", "-vD", "victim"], /^Error: option '-D' deletes, renames, copies or overwrites a branch/);
    await refused(["branch", "--del", "victim"], /^Error: option '--del' \(read by git as --delete\) deletes a branch or tag/);

    expect(ran).toEqual([]);
    expect(existsSync(marker)).toBe(false);
    expect(execFileSync("git", ["-C", repoDir, "branch", "--list", "victim"], { encoding: "utf8" })).toContain("victim");
  }, 30_000);

  it("ordinary read commands still work, really run", async () => {
    realRepo("billing");
    const { sandboxRepoSetup, gitRead } = await freshTools();
    const ctx = chat();
    expect(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx)).not.toMatch(/^Error/);
    runForReal();
    const grep = JSON.parse(await gitRead.execute({ repo: "billing", args: ["grep", "-n", "-C", "1", "hello", "HEAD"] }, ctx)) as { stdout: string; exitCode: number };
    expect(grep.exitCode).toBe(0);
    expect(grep.stdout).toContain("hello from the shared sandbox");
    const show = JSON.parse(await gitRead.execute({ repo: "billing", args: ["show", "HEAD:hello.txt"] }, ctx)) as { stdout: string; exitCode: number };
    expect(show.stdout).toBe("hello from the shared sandbox\n");
    const log = JSON.parse(await gitRead.execute({ repo: "billing", args: ["log", "--oneline", "--", "hello.txt"] }, ctx)) as { stdout: string; exitCode: number };
    expect(log.exitCode).toBe(0);
    expect(log.stdout).toContain("first");
    // each of these is an ordinary read; every one must get through the filter and work in real git
    const ordinary: string[][] = [
      ["grep", "--count", "hello"],
      ["grep", "-c", "hello"],
      ["grep", "-inE", "HELLO"],
      ["grep", "-eshared", "HEAD"],
      ["grep", "--text", "hello"],
      ["grep", "sandbox::none", "HEAD"], // no match (exit 1), but a search, not a transport
      ["log", "-1", "--format=%s"],
      ["log", "--stat", "--first-parent", "-1"],
      ["diff", "--stat", "HEAD", "HEAD"],
      ["diff", "--no-ext-diff", "--unified=1", "HEAD", "HEAD"],
      ["show", "--stat", "HEAD"],
      ["ls-tree", "-r", "HEAD"],
      ["ls-files"],
      ["blame", "-L", "1,1", "hello.txt"],
      ["cat-file", "-p", "HEAD"],
      ["branch", "-avv"],
      ["branch", "--show-current"],
      ["rev-parse", "--verify", "HEAD"],
      ["rev-parse", "--git-dir"],
      ["rev-parse", "--abbrev-ref", "HEAD"],
      ["shortlog", "-sn", "HEAD"],
      ["tag", "-l"],
      ["fetch", "--depth", "1", "--filter=blob:none", join(scratch, "workspace", "billing"), "main"],
    ];
    for (const args of ordinary) {
      const answer = await gitRead.execute({ repo: "billing", args }, ctx);
      expect(answer, args.join(" ")).not.toMatch(/^Error/);
      const result = JSON.parse(answer) as { stderr: string; exitCode: number };
      // git ran it and did not reject an option (exit 1 from grep is "no match")
      expect(result.stderr, args.join(" ")).not.toMatch(/unknown option|unknown switch|usage:/i);
      expect([0, 1], args.join(" ")).toContain(result.exitCode);
    }
  }, 30_000);

  it("the folder is the one the sandbox's own profile gives for that repository", async () => {
    const { sandboxRepoSetup, gitRead } = await freshTools(profiles({ privateExtra: { auxRepos: [aux("billing", PRIV_URL, "/workspace/src/billing-service"), aux("ledger", PRIV2_URL)] } }));
    const ctx = chat();
    expect(await sandboxRepoSetup.execute({ repoName: "proj-priv" }, ctx)).toContain("checked out at `/workspace/src/billing-service`");
    const seen: string[] = [];
    router.execute = (_sandbox, command) => {
      if (!command.startsWith("git -C '")) return undefined;
      seen.push(command);
      return { stdout: "", stderr: "", exit_code: 0 };
    };
    await gitRead.execute({ repo: "billing", args: ["log", "--oneline"] }, ctx);
    expect(seen).toEqual(["git -C '/workspace/src/billing-service' 'log' '--oneline'"]);
  }, 30_000);
});
