/** biome-ignore-all lint/suspicious/noConsole: CLI script intentionally uses console for output */
// Picks the Gauge specs a change needs, from the files it changed and config/impact-map.json.
// Prints the runner targets on stdout ("tests" means the full suite) and the reasoning on stderr,
// so CI can do: pnpm run test $(ts-node scripts/select-tests.ts --base=<sha>)

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const FULL_SUITE = 'tests';
const AUTOMATION_PREFIX = 'tools/xyne-automation/';

interface ImpactRule {
  name: string;
  paths: string[];
  keywords?: string[];
  groups: string[];
}

interface ImpactMap {
  groups: Record<string, string[]>;
  alwaysRun: string[];
  ignore: string[];
  runAll: string[];
  keywordRoots: string[];
  rules: ImpactRule[];
  uncovered: { paths: string[]; keywords?: string[] };
}

type Decision =
  | { kind: 'ignore' }
  | { kind: 'runAll'; reason: string }
  | { kind: 'targets'; reason: string; targets: string[] }
  | { kind: 'uncovered' }
  | { kind: 'unmatched' };

interface CLIArgs {
  base?: string;
  head: string;
  worktree: boolean;
  json: boolean;
  files: string[];
}

const automationDir = join(__dirname, '..');
const testsDir = join(automationDir, 'tests');

function parseArgs(argv: string[]): CLIArgs {
  const result: CLIArgs = { head: 'HEAD', worktree: false, json: false, files: [] };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--base=')) result.base = arg.slice('--base='.length);
    else if (arg.startsWith('--head=')) result.head = arg.slice('--head='.length);
    else if (arg === '--worktree') result.worktree = true;
    else if (arg === '--json') result.json = true;
    else if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (!arg.startsWith('--')) result.files.push(arg);
  }
  return result;
}

function printUsage(): void {
  console.log(`
Usage: ts-node scripts/select-tests.ts [--base=<ref>] [--head=<ref>] [--worktree] [--json] [files...]

  --base=<ref>   Diff against this ref (default: merge base of --head with origin/main)
  --head=<ref>   The change's tip (default: HEAD)
  --worktree     Also count uncommitted and untracked files
  --json         Print the full selection report as JSON instead of the targets
  files...       Repo-relative paths to use instead of a git diff (for trying the map)

Prints runner targets on stdout; "tests" means the full suite.
`);
}

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();
}

function lines(text: string): string[] {
  return text.split('\n').filter(Boolean);
}

function changedFiles(repoRoot: string, args: CLIArgs): string[] {
  if (args.files.length > 0) return args.files;
  const base = args.base ?? git(['merge-base', args.head, 'origin/main'], repoRoot);
  // --no-renames lists a rename as delete + add, so both the old and the new path are judged.
  const files = lines(git(['diff', '--name-only', '--no-renames', base, args.head], repoRoot));
  if (args.worktree) {
    files.push(...lines(git(['diff', '--name-only', '--no-renames', 'HEAD'], repoRoot)));
    files.push(...lines(git(['ls-files', '--others', '--exclude-standard'], repoRoot)));
  }
  return [...new Set(files)].sort();
}

// '**/' matches zero or more whole segments, '**' anything, '*' and '?' stay within a segment.
function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function matcher(globs: string[]): (file: string) => boolean {
  const res = globs.map(globToRegExp);
  return (file) => res.some((re) => re.test(file));
}

// Lowercased with '-' and '_' dropped, so "user-groups", "user_groups" and "userGroups" all match.
function normalize(text: string): string {
  return text.toLowerCase().replace(/[-_]/g, '');
}

// Matches a rule's keywords against the part of the path below a keyword root.
function keywordMatcher(roots: string[], keywords: string[]): (file: string) => boolean {
  const words = keywords.map(normalize);
  return (file) => {
    const root = roots.find((r) => file.startsWith(r));
    if (!root || words.length === 0) return false;
    const below = normalize(file.slice(root.length));
    return words.some((w) => below.includes(w));
  };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// --- Step usage: which specs use the steps a changed .cpt or .steps.ts defines -----------------

interface GaugeFile {
  path: string; // relative to the automation dir
  steps: string[]; // "* ..." lines, without the bullet
}

function loadGaugeFiles(): {
  specs: GaugeFile[];
  concepts: (GaugeFile & { headings: string[] })[];
} {
  const all = walk(testsDir).filter((f) => f.endsWith('.spec') || f.endsWith('.cpt'));
  const specs: GaugeFile[] = [];
  const concepts: (GaugeFile & { headings: string[] })[] = [];
  for (const file of all) {
    const text = readFileSync(file, 'utf-8').split('\n');
    const steps = text
      .filter((l) => /^\s*\*\s/.test(l))
      .map((l) => l.replace(/^\s*\*\s+/, '').trim());
    const path = relative(automationDir, file);
    if (file.endsWith('.spec')) specs.push({ path, steps });
    else {
      const headings = text.filter((l) => /^#\s/.test(l)).map((l) => l.replace(/^#\s+/, '').trim());
      concepts.push({ path, steps, headings });
    }
  }
  return { specs, concepts };
}

function stepPatternsIn(file: string): string[] {
  const text = readFileSync(file, 'utf-8');
  if (file.endsWith('.cpt')) {
    return lines(text)
      .filter((l) => /^#\s/.test(l))
      .map((l) => l.replace(/^#\s+/, '').trim());
  }
  // String literals may hold escaped quotes, e.g. 'clicking on "[data-testid=\'x\']"'.
  const literal = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
  const patterns: string[] = [];
  for (const m of text.matchAll(
    /@Step\(\s*(\[(?:[^\]'"`]|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)*\]|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/g
  )) {
    for (const s of m[1].matchAll(literal)) {
      patterns.push((s[1] ?? s[2] ?? s[3]).replace(/\\(.)/g, '$1'));
    }
  }
  return patterns;
}

// A Gauge step text with <params> becomes a regex matching any call of it in a spec or concept.
// Case-insensitive on purpose: selecting a spec too many is cheap, missing one is not.
function stepRegExp(pattern: string): RegExp {
  const parts = pattern.split(/<[^>]+>/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('.+')}$`, 'i');
}

function specsUsingSteps(patterns: string[], gauge: ReturnType<typeof loadGaugeFiles>): string[] {
  const regexes = patterns.map(stepRegExp);
  const uses = (steps: string[]) => steps.some((s) => regexes.some((re) => re.test(s)));
  // A concept that calls a matched step is itself a matched step; repeat until nothing new.
  let grew = true;
  const seen = new Set<string>();
  while (grew) {
    grew = false;
    for (const c of gauge.concepts) {
      if (seen.has(c.path) || !uses(c.steps)) continue;
      seen.add(c.path);
      regexes.push(...c.headings.map(stepRegExp));
      grew = true;
    }
  }
  return gauge.specs.filter((s) => uses(s.steps)).map((s) => s.path);
}

// --- Per-file decision ---------------------------------------------------------------------------

function decide(
  file: string,
  map: ImpactMap,
  repoRoot: string,
  gauge: ReturnType<typeof loadGaugeFiles>,
  m: {
    ignore: (f: string) => boolean;
    runAll: (f: string) => boolean;
    uncovered: (f: string) => boolean;
    rules: { rule: ImpactRule; match: (f: string) => boolean }[];
  }
): Decision {
  if (m.ignore(file)) return { kind: 'ignore' };
  if (m.runAll(file)) return { kind: 'runAll', reason: 'foundational path (runAll)' };

  if (file.startsWith(`${AUTOMATION_PREFIX}tests/`)) {
    const local = file.slice(AUTOMATION_PREFIX.length);
    const onDisk = join(repoRoot, file);
    if (local.endsWith('.spec')) {
      return existsSync(onDisk)
        ? { kind: 'targets', reason: 'changed spec', targets: [local] }
        : { kind: 'ignore' };
    }
    if (local.endsWith('.cpt') || local.endsWith('.steps.ts')) {
      // Deleted: its steps are gone, so whatever still uses them must be checked by the full run.
      if (!existsSync(onDisk)) return { kind: 'runAll', reason: 'deleted step/concept file' };
      const specs = specsUsingSteps(stepPatternsIn(onDisk), gauge);
      return specs.length > 0
        ? { kind: 'targets', reason: 'specs using its steps', targets: specs }
        : { kind: 'runAll', reason: 'no spec found using its steps' };
    }
  }

  const hits = m.rules.filter((r) => r.match(file));
  if (hits.length > 0) {
    const targets = hits.flatMap((h) => h.rule.groups.flatMap((g) => map.groups[g] ?? []));
    return { kind: 'targets', reason: hits.map((h) => h.rule.name).join(' + '), targets };
  }
  if (m.uncovered(file)) return { kind: 'uncovered' };
  return { kind: 'unmatched' };
}

// Drops a target already covered by a folder target, e.g. a spec inside a selected folder.
function collapse(targets: Set<string>): string[] {
  const sorted = [...targets].sort();
  return sorted.filter((t) => !sorted.some((o) => o !== t && t.startsWith(`${o}/`)));
}

function main(): void {
  const args = parseArgs(process.argv);
  const repoRoot = git(['rev-parse', '--show-toplevel'], automationDir);
  const map: ImpactMap = JSON.parse(
    readFileSync(join(automationDir, 'config', 'impact-map.json'), 'utf-8')
  );
  for (const rule of map.rules) {
    for (const g of rule.groups) {
      if (!map.groups[g])
        throw new Error(`impact-map: rule "${rule.name}" uses unknown group "${g}"`);
    }
  }

  const m = {
    ignore: matcher(map.ignore),
    runAll: matcher(map.runAll),
    uncovered: (() => {
      const byPath = matcher(map.uncovered.paths);
      const byKeyword = keywordMatcher(map.keywordRoots, map.uncovered.keywords ?? []);
      return (f: string) => byPath(f) || byKeyword(f);
    })(),
    rules: map.rules.map((rule) => {
      const byPath = matcher(rule.paths);
      const byKeyword = keywordMatcher(map.keywordRoots, rule.keywords ?? []);
      return { rule, match: (f: string) => byPath(f) || byKeyword(f) };
    }),
  };
  const gauge = loadGaugeFiles();
  const files = changedFiles(repoRoot, args);

  const report = files.map((file) => ({ file, decision: decide(file, map, repoRoot, gauge, m) }));
  const runAllBecause = report.filter(
    (r) => r.decision.kind === 'runAll' || r.decision.kind === 'unmatched'
  );

  const selected = new Set<string>();
  for (const g of map.alwaysRun) for (const t of map.groups[g] ?? []) selected.add(t);
  for (const r of report)
    if (r.decision.kind === 'targets') for (const t of r.decision.targets) selected.add(t);

  const full = runAllBecause.length > 0 || files.length === 0;
  const targets = full ? [FULL_SUITE] : collapse(selected);

  const rows = report.map(({ file, decision }) => {
    switch (decision.kind) {
      case 'ignore':
        return [file, 'ignored', '-'];
      case 'runAll':
        return [file, 'FULL SUITE', decision.reason];
      case 'unmatched':
        return [file, 'FULL SUITE', 'no rule matches (add it to impact-map.json)'];
      case 'uncovered':
        return [file, 'smoke only', 'no spec covers this area yet'];
      default:
        return [file, decision.targets.join(', '), decision.reason];
    }
  });

  if (args.json) {
    console.log(JSON.stringify({ full, targets, files: report }, null, 2));
  } else {
    console.log(targets.join(' '));
  }

  console.error(
    `Changed files: ${files.length}${files.length === 0 ? ' (running full suite)' : ''}`
  );
  for (const [file, what, why] of rows) console.error(`  ${file}\n      -> ${what}  [${why}]`);
  console.error(`Selected: ${full ? 'FULL SUITE' : targets.join(' ')}`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    const table = rows.map((r) => `| \`${r[0]}\` | ${r[1]} | ${r[2]} |`).join('\n');
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Test selection\n\n**Running:** ${full ? 'full suite' : targets.map((t) => `\`${t}\``).join(', ')}\n\n` +
        `| File | Runs | Why |\n|---|---|---|\n${table}\n`
    );
  }
}

main();
