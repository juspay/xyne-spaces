/**
 * The shared read-only sandboxes: which one holds a repository, where its folders are, what the
 * agent is told, and how a run waits for a repository to be cloned there.
 *
 * There is one shared sandbox per shared-sandbox profile (SHARED_SANDBOX_PROFILE_KEYS): one for
 * private repositories ("sbx-git") and one for public ones ("sbx-git-public"). A sandbox's signed
 * repo list is all private or all public, so the two can never be one sandbox. Each is described
 * by its PROFILE and by nothing else:
 *   - the profile key is the key the signed list is asked for,
 *   - the profile's template is the template the claim is made on,
 *   - the profile's extra repos are the folders: name -> folder, and the address behind each.
 * So there is one list of repos per sandbox, the profile's, wherever profiles come from (code or
 * the table). No second table of folders is read here.
 *
 * A shared sandbox starts EMPTY and does nothing with git while it is unclaimed: git-gateway
 * serves a sandbox only once a run has claimed it. The runtime, which is the one that knows the
 * claim exists, starts the clone script the sandbox's boot ConfigMap ships
 * (SHARED_SANDBOX_CLONE_SCRIPT). The script clones the list in one pass and writes one ready mark
 * per repository (SHARED_SANDBOX_READY_DIR/<name>), or <name>.failed when a clone fails. A run
 * that needs a repository waits for that repository's mark, not for the whole pass.
 */
import { normalizeRepoUrl } from "./repo-url.js";
import { SHARED_SANDBOX_PROFILE_KEYS } from "./shared-profile-keys.js";

/** The clone script every shared sandbox's boot ConfigMap ships. `clone-repos.sh [name]` clones `name` first. */
export const SHARED_SANDBOX_CLONE_SCRIPT = "/etc/sandbox/clone-repos.sh";
/** Where the clone script writes one file per cloned repository. */
export const SHARED_SANDBOX_READY_DIR = "/workspace/.sbx-git-ready";
/**
 * The lock the clone script holds while a pass runs: it writes its own pid there and removes the
 * file when it ends (kata-infra/sbx-git/02 and 04, LOCK). A second start finds the lock and exits
 * at once, so whether a pass is running is read from the lock, not from the job the runtime started.
 */
export const SHARED_SANDBOX_CLONE_LOCK = "/tmp/sbx-git-clone-pass.pid";
/** At most this much of a .failed mark is shown to an agent: the last line git printed, nothing more. */
const FAILED_REASON_MAX = 200;

/**
 * How long a run waits for one repository to be cloned in a shared sandbox, when the profile sets
 * no cloneTimeoutMs of its own. The same ten minutes repo setup waits for a baked clone to appear
 * (tools.ts, "poll for the clone for up to 10 min").
 */
export const SHARED_REPO_WAIT_MS = 10 * 60_000;
/** How often the wait looks again. The same five seconds repo setup uses between looks at a job it started (pollUntilDone). */
export const SHARED_REPO_POLL_MS = 5_000;
/** How long one look inside the sandbox may take. The same five seconds the runtime gives its other one-line looks (probeSession, the ready-file read). */
export const SHARED_REPO_LOOK_MS = 5_000;

/** The part of a sandbox profile this file reads. */
export interface SharedSandboxProfile {
  template: string;
  workspaceId?: string | undefined;
  repoUrl?: string | undefined;
  cloneTimeoutMs?: number | undefined;
  auxRepos?: ReadonlyArray<{ name: string; url: string; workDir: string }> | undefined;
}

export interface SharedSandboxRepo {
  /** The folder's name, and the name of its ready mark. */
  readonly name: string;
  /** Where it is checked out inside the sandbox. */
  readonly workDir: string;
  /** Its address reduced to host/path (the form on the signed list); null when the address cannot be reduced. */
  readonly repo: string | null;
}

export interface SharedSandbox {
  /** The profile the signed list is asked for. */
  readonly profileKey: string;
  /** The template the claim is made on: the profile's own. */
  readonly template: string;
  /** The key the one shared session is kept under. */
  readonly sessionKey: string;
  readonly repos: readonly SharedSandboxRepo[];
  readonly cloneTimeoutMs: number | undefined;
}

// a name that is safe as a folder name and as a file name of a ready mark
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The key the one shared session of a shared sandbox is kept under ("sbx-git:shared" for the private one). */
export function sharedSandboxSessionKey(profileKey: string): string {
  return `${profileKey}:shared`;
}

/**
 * The shared sandboxes this deployment has: one per shared-sandbox profile that has NO workspace
 * owner. A workspace's own profile that carries a shared key never makes a shared sandbox: every
 * workspace would get its list.
 */
export function sharedSandboxes(configs: Readonly<Record<string, SharedSandboxProfile>>): SharedSandbox[] {
  const found: SharedSandbox[] = [];
  for (const profileKey of SHARED_SANDBOX_PROFILE_KEYS) {
    const profile = Object.hasOwn(configs, profileKey) ? configs[profileKey] : undefined;
    if (!profile || profile.workspaceId) continue;
    const repos: SharedSandboxRepo[] = [];
    for (const entry of profile.auxRepos ?? []) {
      if (!SAFE_NAME.test(entry.name)) continue;
      repos.push({ name: entry.name, workDir: entry.workDir, repo: normalizeRepoUrl(entry.url) });
    }
    found.push({ profileKey, template: profile.template, sessionKey: sharedSandboxSessionKey(profileKey), repos, cloneTimeoutMs: profile.cloneTimeoutMs });
  }
  return found;
}

/** The message for a deployment that has no shared sandbox at all. */
export function noSharedSandboxError(): string {
  const [first] = SHARED_SANDBOX_PROFILE_KEYS;
  return `Error: The shared read-only sandbox has no profile "${first}" of its own yet (one with no workspace owner), so it is not available.`;
}

export type SharedSandboxChoice =
  | { readonly ok: true; readonly sandbox: SharedSandbox; readonly repo: SharedSandboxRepo }
  | { readonly ok: false; readonly error: string };

/**
 * Which shared sandbox holds what a run asked for. `requested` is a profile key (the run asked
 * for that profile's sandbox and is routed here instead) or a folder name.
 *   1. a profile key: the shared sandbox whose list has that profile's main repository;
 *   2. otherwise a folder name of a shared sandbox.
 * A repository that is in neither is NOT available in a shared sandbox, and the run is told so:
 * it is never sent to the other sandbox, where the repository is not on the list either.
 */
export function pickSharedSandbox(requested: string, configs: Readonly<Record<string, SharedSandboxProfile>>): SharedSandboxChoice {
  const sandboxes = sharedSandboxes(configs);
  if (sandboxes.length === 0) return { ok: false, error: noSharedSandboxError() };

  // 1. a profile's key: go by the address of its main repository
  const asked = Object.hasOwn(configs, requested) ? configs[requested] : undefined;
  const mainRepo = asked && !SHARED_SANDBOX_PROFILE_KEYS.includes(requested) && asked.repoUrl ? normalizeRepoUrl(asked.repoUrl) : null;
  if (mainRepo) {
    for (const sandbox of sandboxes) {
      const repo = sandbox.repos.find((entry) => entry.repo === mainRepo);
      if (repo) return { ok: true, sandbox, repo };
    }
  }
  // 2. a folder name
  for (const sandbox of sandboxes) {
    const repo = sandbox.repos.find((entry) => entry.name === requested);
    if (repo) return { ok: true, sandbox, repo };
  }

  const held = sandboxes.map((sandbox) => `"${sandbox.profileKey}" holds: ${sandbox.repos.map((entry) => entry.name).join(", ") || "(nothing)"}`).join(". ");
  return {
    ok: false,
    error:
      `Error: \`${requested}\` is not in a shared read-only sandbox, so it cannot be read there. ${held}. ` +
      `A repository that is on neither list is only reachable from its own profile's sandbox.`,
  };
}

/**
 * The result text an agent gets when its run is routed to a shared read-only sandbox, so the model
 * KNOWS it is read-only and adapts (grep and read, not run, build or write). It names the sandbox
 * it is in and lists only what that sandbox holds.
 */
export function sharedSandboxResultMessage(args: {
  sandbox: SharedSandbox;
  repo: SharedSandboxRepo;
  requested: string;
  sessionId: string;
  focusRepos?: readonly string[] | undefined;
  reason?: string | undefined;
}): string {
  const { sandbox, repo, requested, sessionId, reason } = args;
  const names = sandbox.repos.map((entry) => entry.name);
  const available = names.join(", ");
  const repoLine =
    repo.name === requested
      ? `\`${requested}\` is checked out at \`${repo.workDir}\`.`
      : `The repository of \`${requested}\` is checked out at \`${repo.workDir}\` (folder \`${repo.name}\`).`;
  // Operator-selected repo context (agent.config.sbxGitRepos). Advisory: the pod is shared, so
  // every repo of this sandbox is on disk; the agent is told which ones are its focus.
  const focus = (args.focusRepos ?? []).filter((name) => names.includes(name));
  const scopeLine =
    focus.length > 0
      ? `YOUR REPO CONTEXT (focus here — at /workspace/<repo>): ${focus.join(", ")}. Other repos exist on disk but are out of scope for this agent unless the task clearly needs them.`
      : `All repos present: ${available} (each at /workspace/<repo>).`;
  // Why the agent landed here. Default = the scheduled/automation read-only routing; the
  // write-unavailable fallback passes its own reason.
  const reasonLine = reason
    ? `You asked for the \`${requested}\` dev sandbox, but ${reason} You are now in the SHARED read-only multi-repo GIT SERVER (${sandbox.profileKey}) — NOT a per-project dev sandbox.`
    : `You asked for the \`${requested}\` sandbox, but this is a scheduled/automation run, so you are in the SHARED read-only multi-repo GIT SERVER (${sandbox.profileKey}) — NOT a per-project dev sandbox.`;
  return [
    `🔒 READ-ONLY git server (${sandbox.profileKey}) — NOT the main dev sandbox.`,
    "",
    reasonLine,
    "",
    repoLine,
    scopeLine,
    "",
    "You CAN: search, list and read any branch with `git-read`, read files in /workspace with `sandbox-read-file`, and query Bitbucket / Grafana via their tools.",
    "You CANNOT: run commands (`sandbox-run` is refused here), start services, build, run `npm`, edit/write files, or commit/push — those tools are disabled here. Do code inspection only.",
    "",
    "READING A SPECIFIC BRANCH (do NOT `git checkout` — this sandbox is shared & read-only; checkout would corrupt other runs):",
    "• For a PR's diff / files on its source branch, use the Bitbucket tools (get_pull_request_diff, file-at-ref) — they serve any branch live, no local checkout.",
    "• To grep a branch locally, read it by ref (never checkout): `git-read -C /workspace/<repo> fetch --depth 1 origin <branch>` then `git-read -C /workspace/<repo> grep origin/<branch> <pattern>` / `... show origin/<branch>:<path>`.",
    "• The local clones default to each repo's main branch (for broad code context).",
    "• This sandbox holds only the repositories listed above. A repository of the other shared sandbox is reached by asking for it with sandbox-repo-setup.",
    "",
    `sessionId: ${sessionId}`,
  ].join("\n");
}

// ── waiting for a repository to be cloned ─────────────────────────────────────

/** The part of a sandbox session the wait uses. */
export interface SharedRepoSession {
  readonly id: string;
  readonly commands: {
    run(cmd: string, timeoutMs?: number): Promise<{ stdout?: string | null }>;
    runDetached(cmd: string): Promise<string>;
    pollJob(jobId: string): Promise<{ done: boolean; exitCode: number | null; stderr?: string | null }>;
  };
}

export type SharedRepoReady = { readonly ok: true } | { readonly ok: false; readonly error: string };

// The clone pass the runtime started in each shared sandbox, by sandbox id.
const CLONE_PASS_JOB = new Map<string, string>();
// "Is a pass running there, and if not start one" is decided by one run at a time per sandbox,
// so two runs that arrive together never start two passes.
const CLONE_PASS_TURN = new Map<string, Promise<unknown>>();

function inTurn<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const before = CLONE_PASS_TURN.get(sessionId) ?? Promise.resolve();
  const mine = before.then(fn, fn);
  CLONE_PASS_TURN.set(sessionId, mine.catch(() => undefined));
  return mine;
}

/** Forget a shared sandbox that is gone. */
export function forgetSharedSandboxSession(sessionId: string): void {
  CLONE_PASS_JOB.delete(sessionId);
  CLONE_PASS_TURN.delete(sessionId);
}

const sq = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

type RepoState = "ready" | "failed" | "waiting" | "no-script";
interface RepoLook {
  readonly state: RepoState;
  /** For "failed": the last line git printed, as the clone script kept it (printable text only, capped). */
  readonly reason: string;
  /** Whether a clone pass holds the script's lock right now; undefined when the sandbox did not say. */
  readonly passRunning: boolean | undefined;
}

/**
 * One look at a repository's state in the sandbox.
 *   ready     its ready mark is there and its folder is a git checkout
 *   failed    the clone pass tried it and wrote <name>.failed (which holds why)
 *   waiting   neither yet
 * A sandbox whose template does not ship the clone script (one that still clones at boot) is
 * "ready" for a repository whose folder is already a checkout, and "no-script" otherwise.
 */
async function lookAtRepo(session: SharedRepoSession, repo: SharedSandboxRepo): Promise<RepoLook> {
  const mark = `${SHARED_SANDBOX_READY_DIR}/${repo.name}`;
  const checkout = `${repo.workDir}/.git`;
  // first line: the state, then whether a pass holds the clone script's lock (its pid is alive)
  const cmd =
    `if p=$(cat ${sq(SHARED_SANDBOX_CLONE_LOCK)} 2>/dev/null) && [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then r=running; else r=stopped; fi; ` +
    `if [ -e ${sq(mark)} ] && [ -d ${sq(checkout)} ]; then echo "ready $r"; ` +
    `elif [ -e ${sq(`${mark}.failed`)} ]; then echo "failed $r"; tail -n 1 ${sq(`${mark}.failed`)}; ` +
    `elif [ -e ${sq(SHARED_SANDBOX_CLONE_SCRIPT)} ]; then echo "waiting $r"; ` +
    `elif [ -d ${sq(checkout)} ]; then echo "ready $r"; ` +
    `else echo "no-script $r"; fi`;
  const [first = "", ...rest] = ((await session.commands.run(cmd, SHARED_REPO_LOOK_MS)).stdout ?? "").trim().split("\n");
  const [state = "", lock = ""] = first.trim().split(/\s+/);
  const passRunning = lock === "running" ? true : lock === "stopped" ? false : undefined;
  if (state === "failed") {
    // the mark's text is shown to other runs' agents: printable characters only, and short
    const reason = rest.join(" ").replace(/[^\x20-\x7e]/g, "").trim().slice(0, FAILED_REASON_MAX);
    return { state, reason, passRunning };
  }
  return { state: state === "ready" || state === "no-script" ? state : "waiting", reason: "", passRunning };
}

/** Whether the pass the runtime started has ended; an answer that cannot be had counts as "not ended". */
async function jobEnded(session: SharedRepoSession, jobId: string | null): Promise<{ ended: boolean; exitCode: number | null }> {
  if (jobId === null) return { ended: true, exitCode: null };
  try {
    const job = await session.commands.pollJob(jobId);
    return { ended: job.done, exitCode: job.exitCode };
  } catch {
    return { ended: false, exitCode: null };
  }
}

/**
 * Make sure `repo` is cloned in the shared sandbox `session`, and wait for it.
 *
 * The first run in a new sandbox starts the clone pass (with its own repository first, so it waits
 * for one clone, not for the whole list). A later run finds the pass running and only waits for
 * its repository's mark. When no pass is running and the repository is not there (the pass ended
 * without it, or its clone failed earlier), one new pass is started for it.
 */
export async function ensureSharedRepoReady(
  session: SharedRepoSession,
  repo: SharedSandboxRepo,
  options: { timeoutMs?: number | undefined; pollIntervalMs?: number | undefined } = {},
): Promise<SharedRepoReady> {
  const timeoutMs = options.timeoutMs ?? SHARED_REPO_WAIT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? SHARED_REPO_POLL_MS;
  const fail = (why: string): SharedRepoReady => ({
    ok: false,
    error: `Error: \`${repo.name}\` is not available in the shared read-only sandbox: ${why}`,
  });

  const first = await lookAtRepo(session, repo);
  let { state } = first;
  if (state === "ready") return { ok: true };
  if (state === "no-script") {
    return fail(`the sandbox has no clone script (${SHARED_SANDBOX_CLONE_SCRIPT}) and no checkout at ${repo.workDir}.`);
  }

  // Is a clone pass the runtime started still running in this sandbox? If not, start one for this
  // repository. One run at a time decides this, per sandbox.
  const pass = await inTurn(session.id, async (): Promise<{ jobId: string | null } | "ready" | "failed-in-running-pass"> => {
    const known = CLONE_PASS_JOB.get(session.id);
    // a pass is running when the script's lock says so (whoever started it); a sandbox that does
    // not report its lock falls back to the job the runtime started
    let running = first.passRunning;
    if (running === undefined && known !== undefined) running = !(await jobEnded(session, known)).ended;
    if (running) return state === "failed" ? "failed-in-running-pass" : { jobId: known ?? null };
    if (known !== undefined) {
      // that pass has ended: it may have cloned this repository since the first look
      ({ state } = await lookAtRepo(session, repo));
      if (state === "ready") return "ready";
    }
    // an earlier pass failed on this repository: take its failed mark away, so a mark seen
    // below can only be the new pass's
    if (state === "failed") await session.commands.run(`rm -f ${sq(`${SHARED_SANDBOX_READY_DIR}/${repo.name}.failed`)}`, SHARED_REPO_LOOK_MS);
    const started = await session.commands.runDetached(`bash ${sq(SHARED_SANDBOX_CLONE_SCRIPT)} ${sq(repo.name)}`);
    CLONE_PASS_JOB.set(session.id, started);
    return { jobId: started };
  });
  if (pass === "ready") return { ok: true };
  if (pass === "failed-in-running-pass") return fail("its clone failed in the clone pass that is still running. Ask again when that pass has ended; it is then tried again.");
  const { jobId } = pass;

  // Look, then wait, then look again: a repository that is already there is found at once.
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const look = await lookAtRepo(session, repo);
    if (look.state === "ready") return { ok: true };
    if (look.state === "failed") {
      // why, in git's own words (a refusal by git-gateway, or the git host could not be reached)
      return fail(`its clone failed${look.reason ? `: ${look.reason}` : ""}. Ask again to have it tried again.`);
    }
    // Has the pass ended? While the script's lock is held, no: that covers a pass someone else
    // started, and a start of ours that found the lock taken and exited at once. Without a lock
    // answer, our own job decides, and a job that cannot be asked about counts as still running.
    const job = look.passRunning === true ? { ended: false, exitCode: null } : await jobEnded(session, jobId);
    if (job.ended && look.passRunning !== true) {
      // the pass may have ended between the two looks, or another may have taken over
      const last = await lookAtRepo(session, repo);
      if (last.state === "ready") return { ok: true };
      if (last.state === "failed") return fail(`its clone failed${last.reason ? `: ${last.reason}` : ""}. Ask again to have it tried again.`);
      if (last.passRunning !== true) {
        return fail(`the clone pass ended without cloning it${job.exitCode === null ? "" : ` (exit ${job.exitCode})`}. Ask again to have it tried again.`);
      }
    }
    if (Date.now() + pollIntervalMs >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  return fail(`it was not cloned within ${Math.round(timeoutMs / 1000)}s. The clone pass is still running; ask again shortly.`);
}

// ── read-only git: what an argument may not be ───────────────────────────────

// Long options git-read refuses, and why. An option is refused when it is one of these OR a
// shortening of one: git accepts any unambiguous start of a long option (--upload-pa=x is
// --upload-pack=x), so a check on the exact name is not a check. `only` limits an entry to the
// subcommands where the option has that meaning (--verify checks a signature for tag, and only
// resolves a name for rev-parse).
const GIT_READ_DENY_LONG: ReadonlyArray<{ readonly option: string; readonly why: string; readonly only?: readonly string[] }> = [
  // run a program
  { option: "--upload-pack", why: "names the program git runs for the other end, which is run here for a local path" },
  { option: "--receive-pack", why: "names the program git runs for the other end" },
  { option: "--exec", why: "names the program git runs for the other end" },
  { option: "--open-files-in-pager", why: "makes git open the matching files in a program" },
  { option: "--ext-diff", why: "runs an external diff program" },
  { option: "--textconv", why: "runs a conversion program" },
  { option: "--filters", why: "runs filter programs" },
  { option: "--show-signature", why: "runs a signature-checking program" },
  { option: "--edit-description", why: "opens an editor" },
  { option: "--sign", why: "runs a signing program", only: ["tag"] },
  { option: "--local-user", why: "runs a signing program", only: ["tag"] },
  { option: "--verify", why: "runs a signature-checking program", only: ["tag"] },
  { option: "--edit", why: "opens an editor", only: ["tag"] },
  { option: "--annotate", why: "opens an editor", only: ["tag"] },
  // change where git reads config or finds its programs
  { option: "--config-env", why: "changes where git reads config from" },
  { option: "--exec-path", why: "changes where git finds its programs" },
  { option: "--git-dir", why: "changes which repository (and config) git reads" },
  { option: "--work-tree", why: "changes which folder git works in" },
  { option: "--namespace", why: "changes which refs git reads" },
  // read a file that is not the repository's
  { option: "--no-index", why: "reads files outside the repository" },
  { option: "--contents", why: "reads a file outside the repository" },
  { option: "--ignore-revs-file", why: "reads a file outside the repository" },
  { option: "--exclude-from", why: "reads a file outside the repository" },
  { option: "--file", why: "reads a file outside the repository" },
  // write a file
  { option: "--output", why: "writes the result to a file" },
  // change a local branch or tag: the long spellings of the short flags tools.ts refuses
  { option: "--delete", why: "deletes a branch or tag" },
  { option: "--move", why: "renames a branch" },
  { option: "--copy", why: "copies a branch" },
  { option: "--force", why: "overwrites a branch or tag" },
  { option: "--set-upstream-to", why: "changes a branch's settings" },
  { option: "--track", why: "changes a branch's settings" },
  { option: "--update-head-ok", why: "lets a fetch move the checked-out branch" },
];
// Real options whose name is the start of a refused one, and that git therefore never reads as a
// shortening of it: --text (of --textconv), --filter (of --filters), --exclude (of --exclude-from).
const GIT_READ_REAL_OPTIONS = new Set(["--text", "--filter", "--exclude"]);

// Short options that take a value, per subcommand: in "-xVALUE" what follows x is x's value, not
// more options ("-eTODO" is a pattern, not -e -T -O -D -O).
const GIT_READ_SHORT_WITH_VALUE: Readonly<Record<string, string>> = { grep: "efABCmO", blame: "L", fetch: "jo", branch: "u", tag: "mFun" };
// Short options refused inside a group of short options ("-vD" is "-v -D"), per subcommand. The
// single flags (-d, -D, -m, -M, -f, -u) are refused in tools.ts; this is the same flags, and the
// ones below, when they are written inside a group.
const GIT_READ_SHORT_DENIED: Readonly<Record<string, { readonly letters: string; readonly why: string }>> = {
  grep: { letters: "Of", why: "makes git grep open the matching files in a program, or reads patterns from a file" },
  blame: { letters: "S", why: "reads a file outside the repository" },
  "ls-files": { letters: "X", why: "reads a file outside the repository" },
  fetch: { letters: "fu", why: "lets a fetch overwrite a branch or move the checked-out one" },
  branch: { letters: "dDmMcCfu", why: "deletes, renames, copies or overwrites a branch, or changes its settings" },
  tag: { letters: "dfmFusvea", why: "deletes, overwrites, signs, checks or writes a tag, which can run a program" },
};

/** The option letters of a group of short options, up to and including the first one that takes a value. */
function shortOptionLetters(sub: string, arg: string): string {
  const withValue = GIT_READ_SHORT_WITH_VALUE[sub] ?? "";
  let letters = "";
  for (const letter of arg.slice(1)) {
    letters += letter;
    if (withValue.includes(letter)) break;
  }
  return letters;
}

/** The options that make git branch and git tag list: a name after one is a pattern, not a new branch or tag. */
const LISTS = /^(?:-l|--list|--(?:no-)?contains|--(?:no-)?merged|--points-at)(?:=|$)/;

/**
 * Why these git-read arguments (the subcommand first) would change a branch or tag, or null.
 * fetch takes the remote's name and refs only: "a:b" says which local ref to write. branch and tag
 * take a name only once a listing option came, with nothing before it that could take it as a value.
 */
export function gitReadRefProblem(args: readonly string[]): string | null {
  const [sub, ...rest] = args;
  if (sub === "fetch") {
    const bad = rest.find((a) => a.startsWith("+") || (!a.startsWith("-") && a.includes(":")) || /^--(?:refm|stdi)/.test(a));
    return bad === undefined ? null : `'${bad}' can write a local ref: fetch a branch by its name`;
  }
  if (sub !== "branch" && sub !== "tag") return null;
  const unlist = rest.find((a) => /^--no-l/.test(a));
  if (unlist) return `option '${unlist}' turns listing off`;
  const first = rest.find((a) => !/^-[avrq]+$/.test(a));
  if (first !== undefined && LISTS.test(first)) return null;
  const name = rest.find((a) => !a.startsWith("-"));
  return name === undefined ? null : `git ${sub} would create '${name}': pass --list first to look for it`;
}

/**
 * Why a git-read argument is refused, or null when it may pass. Checked for every argument after
 * the subcommand. `sub` is the subcommand; `afterSeparator` says a "--" came before this argument.
 *
 * Refused: every way of making git run a program (an option that names one, a helper transport,
 * an editor, a signing or diff program), every option that says where git reads config or finds
 * its programs, an option that writes a file, and every spelling of the flags that change a
 * local branch or tag, and every way of reading a file that is not the repository's.
 */
export function gitReadArgProblem(sub: string, arg: string, afterSeparator: boolean): string | null {
  if (sub === "fetch") {
    // "<helper>::<address>" makes git run a helper program for the transport (ext:: runs any command).
    // Only fetch takes a repository; elsewhere "a::b" is a search pattern or a path.
    if (/^[A-Za-z0-9+.-]+::/.test(arg)) return `'${arg}' names a helper transport, which runs a program`;
    // after "--" every argument is a repository or a ref: one that starts with "-" is an option in disguise
    if (afterSeparator && arg.startsWith("-")) return `'${arg}' starts with "-" where a repository or ref is expected`;
  }
  // git diff compares any two files when one is outside the repository
  if (sub === "diff" && (afterSeparator || !arg.startsWith("-")) && (arg.startsWith("/") || /(?:^|\/)\.\.(?:\/|$)/.test(arg))) {
    return `'${arg}' is not a path inside the repository`;
  }
  // after "--" nothing is an option
  if (afterSeparator || !arg.startsWith("-") || arg === "-" || arg === "--") return null;

  if (arg.startsWith("--")) {
    const name = arg.split("=")[0]!;
    // a real option of its own, which git never reads as a shortening of a longer one
    if (GIT_READ_REAL_OPTIONS.has(name)) return null;
    // rev-parse --git-dir only prints where the repository is
    if (sub === "rev-parse" && arg === "--git-dir") return null;
    for (const denied of GIT_READ_DENY_LONG) {
      if (denied.only && !denied.only.includes(sub)) continue;
      if (denied.option.startsWith(name)) return `option '${name}' ${name === denied.option ? "" : `(read by git as ${denied.option}) `}${denied.why}`;
    }
    return null;
  }

  // "-c" needs no rule of its own. As "config" it only exists BEFORE the subcommand, and git-read's
  // first argument must be the subcommand. After one it is a count (grep), a combined diff (log,
  // show, diff) or "copy a branch", and that last one is refused with the other branch letters below.
  const denied = GIT_READ_SHORT_DENIED[sub];
  if (denied) {
    const hit = [...shortOptionLetters(sub, arg)].find((letter) => denied.letters.includes(letter));
    if (hit) return `option '-${hit}' ${denied.why}`;
  }
  return null;
}
