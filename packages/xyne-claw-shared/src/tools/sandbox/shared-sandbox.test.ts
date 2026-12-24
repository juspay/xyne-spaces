import { describe, expect, it } from "vitest";
import { gitReadArgProblem, gitReadRefProblem } from "./git-read-rules.js";
import {
  ensureSharedRepoReady,
  forgetSharedSandboxSession,
  noSharedSandboxError,
  pickSharedSandbox,
  SHARED_REPO_LOOK_MS,
  SHARED_SANDBOX_CLONE_SCRIPT,
  SHARED_SANDBOX_READY_DIR,
  sharedSandboxes,
  sharedSandboxResultMessage,
  sharedSandboxSessionKey,
  type SharedRepoSession,
  type SharedSandboxProfile,
  type SharedSandboxRepo,
} from "./shared-sandbox.js";

// made-up hosts and names throughout
const entry = (name: string, url: string) => ({ name, url, defaultBranch: "main", workDir: `/workspace/${name}` });
const PRIVATE: SharedSandboxProfile = {
  template: "sbx-git-template",
  auxRepos: [entry("billing", "ssh://git@ssh.git.example.test/pay/billing.git"), entry("ledger", "git@github.example.test:acme/ledger.git")],
};
const PUBLIC: SharedSandboxProfile = {
  template: "sbx-git-public-template",
  auxRepos: [entry("docs", "https://github.example.test/open/docs.git")],
};
const CONFIGS: Record<string, SharedSandboxProfile> = {
  "sbx-git": PRIVATE,
  "sbx-git-public": PUBLIC,
  // ordinary profiles: the key is not the folder name
  billingTeam: { template: "billing-tpl", repoUrl: "ssh://git@ssh.git.example.test/pay/billing.git" },
  docsSite: { template: "docs-tpl", repoUrl: "git@github.example.test:open/docs.git" },
  lonely: { template: "lonely-tpl", repoUrl: "ssh://git@ssh.git.example.test/else/lonely.git" },
  noRepo: { template: "browser-tpl" },
};

describe("which shared sandboxes exist", () => {
  it("one per shared profile key that has no workspace owner, each described by its profile", () => {
    const found = sharedSandboxes(CONFIGS);
    expect(found.map((s) => [s.profileKey, s.template, s.sessionKey])).toEqual([
      ["sbx-git", "sbx-git-template", "sbx-git:shared"],
      ["sbx-git-public", "sbx-git-public-template", "sbx-git-public:shared"],
    ]);
    expect(found[0]!.repos).toEqual([
      { name: "billing", workDir: "/workspace/billing", repo: "git.example.test/pay/billing" },
      { name: "ledger", workDir: "/workspace/ledger", repo: "github.example.test/acme/ledger" },
    ]);
    expect(sharedSandboxSessionKey("sbx-git")).toBe("sbx-git:shared");
  });

  it("a workspace's own profile under a shared key is not a shared sandbox", () => {
    expect(sharedSandboxes({ "sbx-git": { ...PRIVATE, workspaceId: "ws-a" } })).toEqual([]);
    expect(sharedSandboxes({ "sbx-git": { ...PRIVATE, workspaceId: "ws-a" }, "sbx-git-public": PUBLIC }).map((s) => s.profileKey)).toEqual(["sbx-git-public"]);
  });

  it("an entry whose name is not a plain folder name is left out", () => {
    const odd = { template: "t", auxRepos: [entry("ok", "https://h.example.test/a/b.git"), { ...entry("x", "https://h.example.test/a/c.git"), name: "../up" }, { ...entry("y", "https://h.example.test/a/d.git"), name: "a b" }] };
    expect(sharedSandboxes({ "sbx-git": odd })[0]!.repos.map((r) => r.name)).toEqual(["ok"]);
  });
});

describe("which shared sandbox a run is sent to", () => {
  it("a profile whose repository is on the private list goes to the private one, by its address", () => {
    const picked = pickSharedSandbox("billingTeam", CONFIGS);
    expect(picked).toMatchObject({ ok: true, sandbox: { profileKey: "sbx-git", template: "sbx-git-template" }, repo: { name: "billing", workDir: "/workspace/billing" } });
  });

  it("a profile whose repository is on the public list goes to the public one, whatever form its address has", () => {
    const picked = pickSharedSandbox("docsSite", CONFIGS);
    expect(picked).toMatchObject({ ok: true, sandbox: { profileKey: "sbx-git-public", template: "sbx-git-public-template", sessionKey: "sbx-git-public:shared" }, repo: { name: "docs" } });
  });

  it("a folder name works too, for each sandbox", () => {
    expect(pickSharedSandbox("ledger", CONFIGS)).toMatchObject({ ok: true, sandbox: { profileKey: "sbx-git" }, repo: { name: "ledger" } });
    expect(pickSharedSandbox("docs", CONFIGS)).toMatchObject({ ok: true, sandbox: { profileKey: "sbx-git-public" }, repo: { name: "docs" } });
  });

  it("a repository on neither list is not available, and the answer says what each sandbox holds", () => {
    for (const requested of ["lonely", "noRepo", "never-heard-of-it"]) {
      const picked = pickSharedSandbox(requested, CONFIGS);
      expect(picked.ok).toBe(false);
      if (picked.ok) continue;
      expect(picked.error).toContain(`\`${requested}\` is not in a shared read-only sandbox`);
      expect(picked.error).toContain('"sbx-git" holds: billing, ledger');
      expect(picked.error).toContain('"sbx-git-public" holds: docs');
    }
  });

  it("a shared profile's own key is not routed anywhere", () => {
    expect(pickSharedSandbox("sbx-git", CONFIGS).ok).toBe(false);
    expect(pickSharedSandbox("sbx-git-public", CONFIGS).ok).toBe(false);
  });

  it("with only one shared sandbox, a repository of the missing one is not sent to the other", () => {
    const onlyPrivate = { ...CONFIGS };
    delete (onlyPrivate as Record<string, unknown>)["sbx-git-public"];
    expect(pickSharedSandbox("docsSite", onlyPrivate).ok).toBe(false);
    expect(pickSharedSandbox("billingTeam", onlyPrivate).ok).toBe(true);
  });

  it("with no shared sandbox at all the run is told there is none", () => {
    const none = { billingTeam: CONFIGS["billingTeam"]!, "sbx-git": { ...PRIVATE, workspaceId: "ws-a" } };
    expect(pickSharedSandbox("billingTeam", none)).toEqual({ ok: false, error: noSharedSandboxError() });
    expect(noSharedSandboxError()).toMatch(/^Error: The shared read-only sandbox has no profile "sbx-git" of its own yet/);
  });
});

describe("what the agent is told", () => {
  it("names the sandbox it is in and lists only what that sandbox holds", () => {
    const picked = pickSharedSandbox("docsSite", CONFIGS);
    if (!picked.ok) throw new Error("expected a sandbox");
    const text = sharedSandboxResultMessage({ ...picked, requested: "docsSite", sessionId: "sbx-1" });
    expect(text).toContain("READ-ONLY git server (sbx-git-public)");
    expect(text).toContain("The repository of `docsSite` is checked out at `/workspace/docs` (folder `docs`).");
    expect(text).toContain("All repos present: docs (each at /workspace/<repo>).");
    expect(text).not.toContain("billing");
    expect(text.trimEnd().endsWith("sessionId: sbx-1")).toBe(true);
  });

  it("an operator's focus list only counts repos that sandbox holds", () => {
    const picked = pickSharedSandbox("billing", CONFIGS);
    if (!picked.ok) throw new Error("expected a sandbox");
    const text = sharedSandboxResultMessage({ ...picked, requested: "billing", sessionId: "s", focusRepos: ["ledger", "docs", "unknown"], reason: "no machine was free." });
    expect(text).toContain("`billing` is checked out at `/workspace/billing`.");
    expect(text).toContain("YOUR REPO CONTEXT (focus here — at /workspace/<repo>): ledger.");
    expect(text).toContain("but no machine was free.");
  });
});

// ── waiting for a repository ──────────────────────────────────────────────────

const REPO: SharedSandboxRepo = { name: "billing", workDir: "/workspace/billing", repo: "git.example.test/pay/billing" };
const OTHER: SharedSandboxRepo = { name: "ledger", workDir: "/workspace/ledger", repo: "github.example.test/acme/ledger" };

/** A sandbox as the wait sees it: what a state check answers, the jobs started, and whether a job is done. */
function fakeSandbox(id: string, opts: { state: (name: string, started: number) => string; reason?: string; jobDone?: (jobId: string) => { done: boolean; exitCode: number | null } }) {
  const ran: string[] = [];
  const started: string[] = [];
  const session: SharedRepoSession = {
    id,
    commands: {
      async run(cmd) {
        ran.push(cmd);
        if (cmd.startsWith("rm -f")) return { stdout: "" };
        const name = /\.sbx-git-ready\/([A-Za-z0-9._-]+)' \]/.exec(cmd)?.[1] ?? "?";
        const state = opts.state(name, started.length);
        // the real answer for "failed" is that word, then the last line of <name>.failed
        return { stdout: state === "failed" ? `failed\n${opts.reason ?? ""}\n` : `${state}\n` };
      },
      async runDetached(cmd) {
        started.push(cmd);
        return `job-${started.length}`;
      },
      async pollJob(jobId) {
        return opts.jobDone ? opts.jobDone(jobId) : { done: false, exitCode: null };
      },
    },
  };
  return { session, ran, started };
}
const FAST = { pollIntervalMs: 5, timeoutMs: 200 };

describe("waiting for a repository in a shared sandbox", () => {
  it("already cloned: nothing is started", async () => {
    const box = fakeSandbox("s-ready", { state: () => "ready" });
    expect(await ensureSharedRepoReady(box.session, REPO, FAST)).toEqual({ ok: true });
    expect(box.started).toEqual([]);
    expect(box.ran[0]).toContain(`${SHARED_SANDBOX_READY_DIR}/billing`);
    expect(box.ran[0]).toContain("/workspace/billing/.git");
  });

  it("a new sandbox: the clone script is started once, with the asked repository first, and the run waits for its mark", async () => {
    let looks = 0;
    const box = fakeSandbox("s-new", { state: (_n, started) => (started === 0 ? "waiting" : (looks += 1) >= 3 ? "ready" : "waiting") });
    expect(await ensureSharedRepoReady(box.session, REPO, FAST)).toEqual({ ok: true });
    expect(box.started).toEqual([`bash '${SHARED_SANDBOX_CLONE_SCRIPT}' 'billing'`]);
    // a second run, for another repository, while that pass is still running: no second pass
    expect(await ensureSharedRepoReady(box.session, OTHER, FAST)).toEqual({ ok: true });
    expect(box.started).toHaveLength(1);
    forgetSharedSandboxSession("s-new");
  });

  it("not cloned in time: an error that names the repository", async () => {
    const box = fakeSandbox("s-slow", { state: () => "waiting" });
    const result = await ensureSharedRepoReady(box.session, REPO, { pollIntervalMs: 5, timeoutMs: 40 });
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Error: `billing` is not available in the shared read-only sandbox: it was not cloned within 0s\. The clone pass is still running/) });
    expect(box.started).toHaveLength(1);
  });

  it("its clone failed: an error that names the repository and says why, in git's words", async () => {
    const why = "fatal: remote error: git-gateway: refused (made-up-reason): a made-up refusal";
    const box = fakeSandbox("s-fail", { state: (_n, started) => (started === 0 ? "waiting" : "failed"), reason: why });
    const result = await ensureSharedRepoReady(box.session, REPO, FAST);
    expect(result).toEqual({ ok: false, error: `Error: \`billing\` is not available in the shared read-only sandbox: its clone failed: ${why}. Ask again to have it tried again.` });
    expect(box.started).toHaveLength(1);
  });

  it("its clone failed and the script kept no reason: still an error that names it", async () => {
    const box = fakeSandbox("s-fail-2", { state: (_n, started) => (started === 0 ? "waiting" : "failed") });
    const result = await ensureSharedRepoReady(box.session, REPO, FAST);
    expect(result).toEqual({ ok: false, error: "Error: `billing` is not available in the shared read-only sandbox: its clone failed. Ask again to have it tried again." });
  });

  it("a start of ours that found the lock taken and ended at once: the run keeps waiting while the lock is held, then gets its repository", async () => {
    let looks = 0;
    const box = fakeSandbox("s-lock", {
      state: (_n, started) => (started === 0 ? "waiting stopped" : (looks += 1) >= 3 ? "ready running" : "waiting running"),
      // our job is the second start: the script found the lock and exited at once
      jobDone: () => ({ done: true, exitCode: 0 }),
    });
    expect(await ensureSharedRepoReady(box.session, REPO, FAST)).toEqual({ ok: true });
    expect(box.started).toHaveLength(1);
    forgetSharedSandboxSession("s-lock");
  });

  it("the lock says a pass is running: no second pass is started, the run waits for that one", async () => {
    let looks = 0;
    const box = fakeSandbox("s-lock-2", { state: () => ((looks += 1) >= 3 ? "ready running" : "waiting running") });
    expect(await ensureSharedRepoReady(box.session, REPO, FAST)).toEqual({ ok: true });
    expect(box.started).toEqual([]);
  });

  it("the runtime cannot ask about its job: no wrong 'ended' answer; while the lock is held the run waits for its repository", async () => {
    let looks = 0;
    const box = fakeSandbox("s-poll-err", { state: (_n, started) => (started === 0 ? "waiting stopped" : (looks += 1) >= 3 ? "ready running" : "waiting running") });
    box.session.commands.pollJob = async () => {
      throw new Error("job lookup failed");
    };
    expect(await ensureSharedRepoReady(box.session, REPO, FAST)).toEqual({ ok: true });
    forgetSharedSandboxSession("s-poll-err");
  });

  it("the runtime cannot ask about its job and no lock is held: it waits to its time limit, never says the pass ended", async () => {
    const box = fakeSandbox("s-poll-err-2", { state: () => "waiting stopped" });
    box.session.commands.pollJob = async () => {
      throw new Error("job lookup failed");
    };
    const result = await ensureSharedRepoReady(box.session, REPO, { pollIntervalMs: 5, timeoutMs: 40 });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("it was not cloned within") });
    forgetSharedSandboxSession("s-poll-err-2");
  });

  it("a failed mark is shown to an agent as printable text only, at most 200 characters", async () => {
    const box = fakeSandbox("s-fail-text", {
      state: (_n, started) => (started === 0 ? "waiting" : "failed"),
      reason: `fatal: \u001b[31mred\u0007 ${"x".repeat(500)}`,
    });
    const result = await ensureSharedRepoReady(box.session, REPO, FAST);
    if (result.ok) throw new Error("expected a refusal");
    const shown = /its clone failed: (.*)\. Ask again/.exec(result.error)?.[1] ?? "";
    expect(shown.length).toBeLessThanOrEqual(200);
    expect(shown).not.toMatch(/[^\x20-\x7e]/);
    expect(shown.startsWith("fatal: [31mred ")).toBe(true);
  });

  it("a look inside the sandbox is given five seconds, the runtime's usual time for a one-line look", async () => {
    const limits: (number | undefined)[] = [];
    const box = fakeSandbox("s-limit", { state: () => "ready" });
    const run = box.session.commands.run;
    box.session.commands.run = async (cmd, timeoutMs) => {
      limits.push(timeoutMs);
      return run(cmd, timeoutMs);
    };
    await ensureSharedRepoReady(box.session, REPO, FAST);
    expect(limits).toEqual([SHARED_REPO_LOOK_MS]);
    expect(SHARED_REPO_LOOK_MS).toBe(5_000);
  });

  it("the pass ended without cloning it: an error with the pass's exit code", async () => {
    const box = fakeSandbox("s-ended", { state: () => "waiting", jobDone: () => ({ done: true, exitCode: 2 }) });
    const result = await ensureSharedRepoReady(box.session, REPO, FAST);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("the clone pass ended without cloning it (exit 2)") });
  });

  it("failed in an earlier pass and no pass is running: the failed mark is removed and one new pass is started for it", async () => {
    // first call: start a pass that ends in failure
    let phase: "first" | "second" = "first";
    const box = fakeSandbox("s-retry", {
      state: (_n, started) => (phase === "first" ? (started === 0 ? "waiting" : "failed") : started < 2 ? "failed" : "ready"),
      jobDone: () => ({ done: true, exitCode: 1 }),
    });
    expect((await ensureSharedRepoReady(box.session, REPO, FAST)).ok).toBe(false);
    phase = "second";
    expect(await ensureSharedRepoReady(box.session, REPO, FAST)).toEqual({ ok: true });
    expect(box.started).toHaveLength(2);
    expect(box.ran.filter((c) => c.startsWith("rm -f"))).toEqual([`rm -f '${SHARED_SANDBOX_READY_DIR}/billing.failed'`]);
    forgetSharedSandboxSession("s-retry");
  });

  it("failed in a pass that is still running: no second pass, and the run is told to ask again", async () => {
    const box = fakeSandbox("s-running", { state: (_n, started) => (started === 0 ? "waiting" : "failed"), jobDone: () => ({ done: false, exitCode: null }) });
    await ensureSharedRepoReady(box.session, OTHER, FAST); // starts the pass; OTHER fails in it
    const result = await ensureSharedRepoReady(box.session, REPO, FAST);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("its clone failed in the clone pass that is still running") });
    expect(box.started).toHaveLength(1);
    forgetSharedSandboxSession("s-running");
  });

  it("a sandbox from a template without the clone script: fine when the checkout is there, an error when it is not", async () => {
    const withCheckout = fakeSandbox("s-old-1", { state: () => "ready" });
    expect(await ensureSharedRepoReady(withCheckout.session, REPO, FAST)).toEqual({ ok: true });
    const without = fakeSandbox("s-old-2", { state: () => "no-script" });
    const result = await ensureSharedRepoReady(without.session, REPO, FAST);
    expect(result).toEqual({ ok: false, error: expect.stringContaining(`the sandbox has no clone script (${SHARED_SANDBOX_CLONE_SCRIPT}) and no checkout at /workspace/billing`) });
    expect(without.started).toEqual([]);
  });

  it("the state check is one shell line that cannot be broken by a folder with a quote in it", async () => {
    const box = fakeSandbox("s-quote", { state: () => "ready" });
    await ensureSharedRepoReady(box.session, { name: "billing", workDir: "/workspace/it's", repo: null }, FAST);
    expect(box.ran[0]).toContain(`'/workspace/it'\\''s/.git'`);
  });
});

// ── read-only git ─────────────────────────────────────────────────────────────

describe("git-read: what an argument may not be", () => {
  it.each([
    // names a program to run
    ["fetch", "--upload-pack=touch /tmp/marker"],
    ["fetch", "--upload-pack"],
    ["fetch", "--receive-pack=x"],
    ["fetch", "--exec=x"],
    ["grep", "--open-files-in-pager=less"],
    ["grep", "-Oless"],
    ["grep", "-O"],
    // a configured program: diff, conversion, filter, signature check, editor
    ["diff", "--ext-diff"],
    ["show", "--textconv"],
    ["cat-file", "--filters"],
    ["log", "--show-signature"],
    ["branch", "--edit-description"],
    ["tag", "--sign"],
    ["tag", "--verify"],
    ["tag", "--edit"],
    ["tag", "--annotate"],
    ["tag", "--local-user=someone"],
    // where git reads config or finds its programs
    ["log", "--config-env=a=B"],
    ["log", "--git-dir=/elsewhere"],
    ["log", "--work-tree=/elsewhere"],
    ["log", "--exec-path=/elsewhere"],
    ["log", "--namespace=x"],
    // copies a branch
    ["branch", "-c"],
    ["branch", "-vc"],
    // writes a file
    ["diff", "--output=/workspace/x"],
    ["log", "--output"],
  ])("git %s %s is refused", (sub, arg) => {
    expect(gitReadArgProblem(sub, arg, false)).toBeTypeOf("string");
  });

  it.each([
    ["fetch", "--upload-pa=x", "--upload-pack"],
    ["fetch", "--upl", "--upload-pack"],
    ["fetch", "--rec", "--receive-pack"],
    ["grep", "--open=less", "--open-files-in-pager"],
    ["diff", "--ext", "--ext-diff"],
    ["diff", "--out=/workspace/x", "--output"],
    ["branch", "--del", "--delete"],
    ["branch", "--mov", "--move"],
    ["branch", "--cop", "--copy"],
    ["branch", "--forc", "--force"],
    ["branch", "--set-upstream", "--set-upstream-to"],
    ["fetch", "--update-head", "--update-head-ok"],
  ])("git %s %s is refused: git reads it as %s", (sub, arg, full) => {
    expect(gitReadArgProblem(sub, arg, false)).toContain(`read by git as ${full}`);
  });

  it.each([
    ["grep", "-nOless"],
    ["grep", "-inO"],
    ["branch", "-vD"],
    ["branch", "-vd"],
    ["branch", "-rM"],
    ["branch", "-C"],
    ["branch", "-vc"],
    ["branch", "-avf"],
    ["fetch", "-pu"],
    ["fetch", "-qf"],
    ["tag", "-ld"],
    ["tag", "-s"],
    ["tag", "-v"],
    ["tag", "-a"],
    ["tag", "-lf"],
  ])("git %s %s is refused: a refused flag inside a group of short options", (sub, arg) => {
    expect(gitReadArgProblem(sub, arg, false)).toBeTypeOf("string");
  });

  it.each([
    ["grep", "--no-index"],
    ["diff", "--no-index"],
    ["grep", "-f/proc/1/cmdline"],
    ["grep", "--file=/proc/1/cmdline"],
    ["blame", "--contents=/etc/hosts"],
    ["blame", "-S/etc/hosts"],
    ["ls-files", "--exclude-from=/etc/hosts"],
    ["ls-files", "-X/etc/hosts"],
    ["tag", "-F"],
    ["diff", "/proc/1/cmdline"],
    ["diff", "../other/file"],
    ["diff", "src/../../other"],
  ])("git %s %s is refused: it reads a file that is not the repository's", (sub, arg) => {
    expect(gitReadArgProblem(sub, arg, false)).toBeTypeOf("string");
    if (sub === "diff" && !arg.startsWith("-")) expect(gitReadArgProblem(sub, arg, true)).toBeTypeOf("string");
  });

  it.each([["grep", "/api/v1"], ["grep", "-F"], ["diff", "origin/main..origin/next"], ["diff", "..origin/next"], ["log", "--exclude=wip"], ["log", "-S/api"]])("git %s %s still passes", (sub, arg) => {
    expect(gitReadArgProblem(sub, arg, false)).toBeNull();
  });

  it("a helper transport is refused where a repository is expected, and only there", () => {
    expect(gitReadArgProblem("fetch", "ext::sh -c id", false)).toContain("helper transport");
    expect(gitReadArgProblem("fetch", "fd::3", false)).toContain("helper transport");
    expect(gitReadArgProblem("fetch", "ext::sh", true)).toContain("helper transport");
    // a search for code that has "::" in it is a search
    expect(gitReadArgProblem("grep", "std::vector", false)).toBeNull();
    expect(gitReadArgProblem("log", "tokio::spawn", true)).toBeNull();
  });

  it("after -- an argument that starts with - is refused for fetch, where a repository is expected", () => {
    expect(gitReadArgProblem("fetch", "--upload-pack=x", true)).toContain('starts with "-"');
    expect(gitReadArgProblem("fetch", "-x", true)).toContain('starts with "-"');
    expect(gitReadArgProblem("fetch", "origin", true)).toBeNull();
    // for every other subcommand what follows -- is a path, never an option
    expect(gitReadArgProblem("log", "src/file.ts", true)).toBeNull();
    expect(gitReadArgProblem("log", "-odd-file-name", true)).toBeNull();
  });

  it.each([
    ["fetch", "--depth"],
    ["fetch", "1"],
    ["fetch", "origin"],
    ["fetch", "--filter=blob:none"],
    ["fetch", "--update-shallow"],
    ["fetch", "--unshallow"],
    ["fetch", "--prune"],
    ["fetch", "--tags"],
    ["fetch", "--recurse-submodules=no"],
    ["fetch", "-p"],
    ["fetch", "-j4"],
    ["grep", "-n"],
    ["grep", "-C"],
    ["grep", "3"],
    ["grep", "-C3"],
    ["grep", "-inE"],
    ["grep", "--count"],
    // -c after a subcommand is never "config": a count, or a combined diff
    ["grep", "-c"],
    ["grep", "-ic"],
    ["log", "-c"],
    ["show", "-c"],
    ["grep", "--text"],
    ["grep", "-e"],
    ["grep", "-eTODO"],
    ["grep", "--or"],
    ["grep", "--only-matching"],
    ["grep", "--files-with-matches"],
    ["grep", "--extended-regexp"],
    ["grep", "origin/main"],
    ["grep", "std::vector"],
    ["diff", "--stat"],
    ["diff", "--name-only"],
    ["diff", "--name-status"],
    ["diff", "--no-ext-diff"],
    ["diff", "--output-indicator-new=+"],
    ["diff", "--word-diff"],
    ["diff", "--unified=3"],
    ["log", "--oneline"],
    ["log", "-p"],
    ["log", "-5"],
    ["log", "--"],
    ["log", "--graph"],
    ["log", "--grep=fix"],
    ["log", "--format=%H"],
    ["log", "--follow"],
    ["log", "--first-parent"],
    ["log", "--since=1.week"],
    ["log", "--merges"],
    ["log", "--decorate"],
    ["log", "--date=iso"],
    ["log", "--cc"],
    ["show", "origin/main:path/to/file.ts"],
    ["show", "--stat"],
    ["ls-tree", "-r"],
    ["ls-files", "--exclude-standard"],
    ["blame", "-L"],
    ["blame", "-C"],
    ["cat-file", "-p"],
    ["cat-file", "--batch-check"],
    ["branch", "--contains"],
    ["branch", "-a"],
    ["branch", "-avv"],
    ["branch", "-r"],
    ["branch", "--merged"],
    ["branch", "--show-current"],
    ["branch", "--sort=-committerdate"],
    ["rev-parse", "HEAD"],
    ["rev-parse", "--verify"],
    ["rev-parse", "--git-dir"],
    ["rev-parse", "--show-toplevel"],
    ["rev-parse", "--abbrev-ref"],
    ["describe", "--tags"],
    ["describe", "--exclude=v0*"],
    ["tag", "-l"],
    ["tag", "-n5"],
    ["tag", "--list"],
    ["tag", "--sort=-creatordate"],
    ["tag", "--contains"],
    ["shortlog", "-sn"],
  ])("git %s %s still passes", (sub, arg) => {
    expect(gitReadArgProblem(sub, arg, false)).toBeNull();
  });
});

describe("git-read changes no branch or tag", () => {
  it.each([
    [["fetch", "origin", "+next:refs/remotes/origin/main"]],
    [["fetch", "origin", "next:main"]],
    [["fetch", "origin", "--", "+next"]],
    [["fetch", "--refmap=x:y", "origin"]],
    [["fetch", "--stdin", "origin"]],
    [["branch", "new"]],
    [["branch", "-v", "new", "main"]],
    [["branch", "--format", "--list", "new"]],
    [["branch", "--list", "--no-list", "new"]],
    [["branch", "--", "new"]],
    [["tag", "v9"]],
  ])("%j is refused", (args) => {
    expect(gitReadRefProblem(args)).toBeTypeOf("string");
  });

  it.each([
    [["fetch", "--depth", "1", "origin", "feature/x"]],
    [["fetch", "origin", "--prune"]],
    [["branch"]],
    [["branch", "-avv"]],
    [["branch", "-r", "--list", "origin/feat*"]],
    [["branch", "-a", "--contains", "HEAD"]],
    [["branch", "--show-current"]],
    [["tag", "-l", "v1*"]],
    [["tag", "--points-at", "HEAD"]],
    [["log", "a:b"]],
  ])("%j still passes", (args) => {
    expect(gitReadRefProblem(args)).toBeNull();
  });
});
