/**
 * What git-read may ask of git: it only reads the repository it is in. Each subcommand has the
 * options it takes, and anything else is refused.
 *
 * Kept the same in four places: this file, the workspace server's copy of it
 * (claw-deployments/kata-infra/agent-workspace/src/git-read-rules.ts, and the private repository's
 * agent-workspace), and the data plane, which checks a sealed call before it seals it (private
 * apps/claw-encryption/src/plane/git_read.rs). The messages name an argument by its place, never
 * by its text: the runtime may read them.
 */

interface Options {
  /** Groups whose options it takes too. */
  readonly use?: readonly string[];
  /** Letters as getopt has them: "n:" takes a value, "M::" one written right after it. */
  readonly short: string;
  /** Takes a count as an option: -5. */
  readonly number?: boolean;
  /** "--x", "--x=" for one that takes a value, "--x[=]" for one that may. */
  readonly long: readonly string[];
}

// JSON, so that the data plane's copy (git_read.json) can be compared with it.
const OPTIONS: Readonly<Record<string, Options>> = {
  "+patch": { "short": "pusabwRWzU:M::C::B::S:G:I:l:", "long": [
    "--patch --no-patch --patch-with-stat --patch-with-raw --raw --stat[=] --stat-width=",
    "--stat-name-width= --stat-count= --compact-summary --shortstat --numstat --dirstat[=] --summary",
    "--name-only --name-status --unified= --inter-hunk-context= --function-context --minimal",
    "--patience --histogram --diff-algorithm= --indent-heuristic --no-indent-heuristic --word-diff[=]",
    "--word-diff-regex= --color-words[=] --color[=] --no-color --color-moved[=] --no-color-moved",
    "--renames --no-renames --find-renames[=] --find-copies[=] --find-copies-harder --diff-filter=",
    "--find-object= --pickaxe-regex --pickaxe-all --ignore-all-space --ignore-space-change",
    "--ignore-space-at-eol --ignore-cr-at-eol --ignore-blank-lines --ignore-matching-lines= --text",
    "--binary --full-index --abbrev[=] --no-abbrev --relative[=] --no-relative --src-prefix=",
    "--dst-prefix= --line-prefix= --no-prefix --default-prefix --output-indicator-new=",
    "--output-indicator-old= --output-indicator-context= --exit-code --check --submodule[=]",
    "--ignore-submodules[=] --no-ext-diff --no-textconv --skip-to= --rotate-to="
  ] },
  "+commits": { "short": "n:iEFPcmgt", "number": true, "long": [
    "--max-count= --skip= --since= --after= --until= --before= --author= --committer= --grep=",
    "--all-match --invert-grep --regexp-ignore-case --basic-regexp --extended-regexp --fixed-strings",
    "--perl-regexp --all --branches[=] --tags[=] --remotes[=] --glob= --exclude= --not --merges",
    "--no-merges --min-parents= --max-parents= --first-parent --reverse --date= --date-order",
    "--topo-order --author-date-order --format= --pretty[=] --abbrev-commit --no-abbrev-commit",
    "--oneline --graph --decorate[=] --no-decorate --decorate-refs= --decorate-refs-exclude= --source",
    "--parents --children --left-right --left-only --right-only --cherry --cherry-pick --cherry-mark",
    "--ancestry-path[=] --boundary --full-history --dense --sparse --simplify-merges",
    "--simplify-by-decoration --show-pulls --walk-reflogs --no-walk[=] --do-walk --cc --diff-merges=",
    "--no-diff-merges --root --follow --no-notes --no-mailmap --mailmap --full-diff --expand-tabs[=]",
    "--no-expand-tabs --encoding="
  ] },
  "log": { "use": ["+patch", "+commits"], "short": "L:", "long": [] },
  "show": { "use": ["+patch", "+commits"], "short": "", "long": [] },
  "diff": { "use": ["+patch"], "short": "0123", "long": [
    "--cached --staged --merge-base --quiet --cc --base --ours --theirs"
  ] },
  "shortlog": { "use": ["+commits"], "short": "snew::", "long": [
    "--summary --numbered --email --group="
  ] },
  "grep": { "short": "iInhHlLcvwWpEFGPaoqrze:A:B:C:m:", "number": true, "long": [
    "--cached --untracked --recurse-submodules --exclude-standard --no-exclude-standard --ignore-case",
    "--word-regexp --invert-match --line-number --column --count --files-with-matches",
    "--files-without-match --name-only --only-matching --basic-regexp --extended-regexp",
    "--fixed-strings --perl-regexp --text --no-textconv --heading --break --show-function",
    "--function-context --context= --after-context= --before-context= --max-depth= --max-count= --and",
    "--or --not --all-match --recursive --no-recursive --full-name --null --threads= --color[=]",
    "--no-color --quiet"
  ] },
  "ls-tree": { "short": "drtlz", "long": [
    "--long --name-only --name-status --object-only --full-name --full-tree --abbrev[=] --format="
  ] },
  "ls-files": { "short": "cdmosiuktvzx:", "long": [
    "--cached --deleted --modified --others --stage --ignored --unmerged --killed --directory",
    "--no-empty-directory --deduplicate --exclude= --exclude-standard --error-unmatch --full-name",
    "--recurse-submodules --with-tree= --abbrev[=] --eol --format="
  ] },
  "blame": { "short": "wltsepfnbcL:M::C::", "long": [
    "--porcelain --line-porcelain --incremental --show-name --show-number --show-email --show-stats",
    "--root --date= --since= --reverse --first-parent --ignore-rev= --abbrev= --color-lines",
    "--color-by-age --minimal --no-progress"
  ] },
  "rev-parse": { "short": "q", "long": [
    "--verify --quiet --short[=] --abbrev-ref[=] --symbolic --symbolic-full-name --all --branches[=]",
    "--tags[=] --remotes[=] --show-toplevel --show-prefix --show-cdup --git-dir --absolute-git-dir",
    "--git-common-dir --is-inside-work-tree --is-inside-git-dir --is-bare-repository",
    "--is-shallow-repository --show-object-format[=]"
  ] },
  "cat-file": { "short": "ptse", "long": [
    "--batch[=] --batch-check[=] --batch-all-objects --unordered"
  ] },
  "describe": { "short": "", "long": [
    "--all --tags --long --always --contains --exact-match --first-parent --abbrev[=] --candidates=",
    "--match= --exclude= --dirty[=] --broken[=]"
  ] },
  "branch": { "short": "arvqil", "long": [
    "--all --remotes --verbose --quiet --list --contains= --no-contains= --merged= --no-merged=",
    "--points-at= --show-current --sort= --format= --ignore-case --column[=] --no-column --abbrev[=]",
    "--no-abbrev --color[=] --no-color --omit-empty"
  ] },
  "tag": { "short": "lin::", "long": [
    "--list --contains= --no-contains= --merged= --no-merged= --points-at= --sort= --format=",
    "--ignore-case --column[=] --no-column --color[=] --no-color --omit-empty"
  ] },
  "fetch": { "short": "pqvtnak46j:", "long": [
    "--all --prune --tags --no-tags --depth= --deepen= --shallow-since= --shallow-exclude=",
    "--unshallow --update-shallow --filter= --refetch --no-recurse-submodules --jobs= --quiet",
    "--verbose --progress --no-progress --dry-run --append --atomic --keep --ipv4 --ipv6 --porcelain"
  ] }
};

type Takes = "nothing" | "value" | "maybe";
interface Known {
  readonly names: ReadonlyMap<string, Takes>;
  readonly number: boolean;
}

function known(sub: string): Known {
  const names = new Map<string, Takes>();
  let number = false;
  for (const { short, long, number: count } of [...(OPTIONS[sub]!.use ?? []), sub].map((group) => OPTIONS[group]!)) {
    for (const [, letter, colons] of short.matchAll(/([^:])(:*)/g)) names.set(`-${letter!}`, colons === "" ? "nothing" : colons === ":" ? "value" : "maybe");
    for (const name of long.flatMap((line) => line.split(" "))) {
      if (name.endsWith("[=]")) names.set(name.slice(0, -3), "maybe");
      else if (name.endsWith("=")) names.set(name.slice(0, -1), "value");
      else names.set(name, "nothing");
    }
    number ||= count === true;
  }
  return { names, number };
}
const SUBCOMMANDS = Object.keys(OPTIONS).filter((name) => !name.startsWith("+"));
const KNOWN: ReadonlyMap<string, Known> = new Map(SUBCOMMANDS.map((sub) => [sub, known(sub)]));

/** The options that make git branch and git tag list: without one, a name is a new branch or tag. */
const LISTS = new Set(["-l", "--list", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"]);

/** Why git-read doesn't run these arguments, the subcommand first; null when it may. */
export function gitReadProblem(args: readonly unknown[]): string | null {
  const texts = args.filter((a) => typeof a === "string");
  if (texts.length !== args.length) return "all args must be strings.";
  if (texts.length === 0) return "args required.";
  const sub = texts[0]!;
  const options = KNOWN.get(sub);
  if (!options) return `the first of args is not a read-only git subcommand. Allowed: ${SUBCOMMANDS.join(", ")}.`;

  const names: number[] = [];
  let lists = false;
  let separated = false;
  let value = false; // the option before this argument takes it as its value
  for (let i = 1; i < texts.length; i++) {
    const arg = texts[i]!;
    const at = `argument ${i + 1}`;
    const option = !separated && arg.startsWith("-") && arg !== "-";
    if (!option) {
      // Also of an option's value: git may read it as a name.
      if (sub === "diff" && (arg.startsWith("/") || arg.split("/").includes(".."))) return `${at} is not a path inside the repository.`;
      if (sub === "fetch" && (arg.startsWith("-") || arg.startsWith("+") || arg.includes(":"))) return `${at} is not the name of a remote or a branch: fetch takes "origin" and branch names, and an option's value after "=".`;
      if (!value) names.push(i);
      value = false;
      continue;
    }
    if (value) return `${at} starts with "-" where the option before it takes a value: write the two as one argument.`;
    if (arg === "--") {
      separated = true;
      continue;
    }
    if (options.number && /^-[0-9]+$/.test(arg)) continue;
    const refused = `${at} is not an option git-read takes for ${sub}. Write an option's name in full, or leave it out.`;
    if (arg.startsWith("--")) {
      const end = arg.indexOf("=");
      const name = end < 0 ? arg : arg.slice(0, end);
      const takes = options.names.get(name);
      if (!takes || (takes === "nothing" && end >= 0)) return refused;
      value = takes === "value" && end < 0;
      lists ||= LISTS.has(name);
      continue;
    }
    const letters = [...arg.slice(1)];
    for (const [n, letter] of letters.entries()) {
      const takes = options.names.get(`-${letter}`);
      if (!takes) return refused;
      lists ||= LISTS.has(`-${letter}`);
      if (takes === "nothing") continue;
      value = takes === "value" && n === letters.length - 1;
      break; // the rest is its value
    }
  }
  if ((sub === "branch" || sub === "tag") && !lists && names.length > 0) return `argument ${names[0]! + 1} would be a new ${sub}: pass --list to look for one.`;
  // A remote by its name, never a path to another repository.
  if (sub === "fetch" && names.length > 0 && !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(texts[names[0]!]!)) return `argument ${names[0]! + 1} is not the name of a remote.`;
  return null;
}
