/**
 * What git-read may ask of git: it only reads the repository it is in. The sandbox's workspace
 * server applies these rules to a sealed call and the runtime to a plain one, so the server has its
 * own copy of this file (claw-deployments/kata-infra/agent-workspace/src/git-read-rules.ts, and the
 * private repository's agent-workspace). The copies are the same, byte for byte.
 */

const SUBCOMMANDS = new Set([
  "fetch", "show", "grep", "diff", "log", "ls-tree", "ls-files",
  "blame", "branch", "rev-parse", "cat-file", "shortlog", "describe", "tag",
]);
// Flags that could change something even under an allowed subcommand (`branch -D`).
const DENIED_FLAGS = new Set([
  "-d", "-D", "--delete", "-m", "-M", "--move", "-f", "--force",
  "--set-upstream", "--set-upstream-to", "-u", "--track",
]);

/** Why git-read doesn't run these arguments, the subcommand first; null when it may. */
export function gitReadProblem(args: readonly unknown[]): string | null {
  const texts = args.filter((a) => typeof a === "string");
  if (texts.length !== args.length) return "all args must be strings.";
  const [sub, ...rest] = texts;
  if (sub === undefined) return "args required.";
  if (!SUBCOMMANDS.has(sub)) return `'${sub}' is not a read-only git subcommand. Allowed: ${[...SUBCOMMANDS].join(", ")}.`;
  let afterSeparator = false;
  for (const a of rest) {
    if (DENIED_FLAGS.has(a)) return `flag '${a}' can mutate state and is not allowed in git-read.`;
    // nothing that makes git run a program, read config or programs from somewhere else, or write a file
    const problem = gitReadArgProblem(sub, a, afterSeparator);
    if (problem) return `${problem}, so it is not allowed in git-read.`;
    if (a === "--") afterSeparator = true;
  }
  const refProblem = gitReadRefProblem(texts);
  return refProblem && `${refProblem}, so it is not allowed in git-read.`;
}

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
  // change a local branch or tag: the long spellings of DENIED_FLAGS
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
// single flags (-d, -D, -m, -M, -f, -u) are DENIED_FLAGS; this is the same flags, and the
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
