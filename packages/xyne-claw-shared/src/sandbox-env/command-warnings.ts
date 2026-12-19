/**
 *
 * Human explanation of this file :
 *
 * the lines of a sandbox environment request an admin of the org should look at twice: the boot steps, the extra build
 * commands and the variables, each line checked against the patterns below. A finding says "check this line" and why;
 * it is not proof of anything wrong, and a line without one is not proof of the opposite.
 *
 *   commandWarnings -> the lines found, each with where it is and the reasons
 *   PATTERNS        -> every pattern and its reason, in one place (command-warnings.test.ts has cases for each)
 *
 * The approval screen runs it on the very text it shows, so nobody on the way can leave a finding out.
 *
 * Nothing here refuses a request, and nothing here is part of what is approved or of its fingerprint. What a sandbox
 * can do is bounded by its network rules and by there being no key in it, not by this list: a person who wants to hide
 * a command from a pattern can.
 *
 * Browser-safe: no imports.
 */

/** A boot step as the checks read it: a request's, or any step of a profile. Every text in it is read. */
type CheckedStep = { readonly type: string } & Readonly<Record<string, unknown>>;

/** Where a command starts: at the start of a line, after a separator, or behind a word that runs another command. */
const START = String.raw`(?:^|[;&|({!\x60]|\b(?:then|do|else|sudo|exec|command|nohup|time|xargs|timeout\s+\S+|sh\s+-\w*c)\s)\s*(?:-\S+\s+)*["']?(?:[A-Za-z_]\w*=\S*\s+)*(?:/[\w./-]*/)?`;
/** Where a command's word ends: not inside a longer name ("ssh-keygen" is not ssh). */
const END = String.raw`(?![\w.:=/-])`;
const SHELL = `(?:ba|z|da|k|a)?sh${END}`;
/** A shell, or an interpreter that is given no file and so runs what it is fed. */
const FED_SHELL = String.raw`\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:/[\w./-]*/)?(?:env\s+)?(?:${SHELL}|(?:python[\d.]*|node|perl|ruby|php)\s*-?\s*(?:$|[;&|)"']))`;
const DOWNLOAD = String.raw`\b(?:curl|wget|aria2c)\b`;
const DECODE = new RegExp(String.raw`\bbase64\s+(?:\S+\s+)*(?:-\w*[dD]\w*|--decode)\b|\bxxd\s+(?:-\S+\s+)*-\w*r|\bopenssl\s+(?:base64|enc)\b.*\s-d\b`);
/** Runs text it is given: a pipe into a shell, eval, sh -c, bash <(…), source <(…). */
const RUNS_TEXT = new RegExp(String.raw`${FED_SHELL}|\beval\s|\b${SHELL}\s+(?:-\w*c\b|<\()|(?:\bsource|(?:^|[;&|]\s*)\.)\s+(?:<\(|/dev/stdin)`);
const PROXY_NAME = String.raw`(?:(?:https?|all|no|ftp)_proxy|npm_config_\w*proxy)`;

type Found = (text: string) => boolean;
const matches = (pattern: RegExp): Found => (text) => pattern.test(text);
/** `second` somewhere after the first `first`. Two searches, so a long line costs no more than its length. */
const inOrder = (first: RegExp, second: RegExp): Found => (text) => {
  const at = first.exec(text);
  return at !== null && second.test(text.slice(at.index + at[0].length));
};
const any = (...found: Found[]): Found => (text) => found.some((one) => one(text));

/** A command that writes one of its arguments, and which: any of them, or only the last one (where it copies to). */
const WRITERS: Readonly<Record<string, "any" | "last">> = { tee: "any", rm: "any", touch: "any", mkdir: "any", chmod: "any", chown: "any", truncate: "any", cp: "last", mv: "last", ln: "last", install: "last", rsync: "last" };

/** Writing under /etc: sent there (>), named as an output file, or an argument of a command that writes. */
function writesEtc(text: string): boolean {
  if (/>\s*["']?\/etc\/|\s(?:-o|-O|--output|--output-document|-C)[\s=]*["']?\/etc\b|\bof=["']?\/etc\//.test(text)) return true;
  return text.split(/[;&|()]/).some((command) => {
    const words = command.trim().split(/\s+/).map((word) => word.replace(/^["']+|["']+$/g, ""));
    const inEtc = (word: string | undefined): boolean => word === "/etc" || (word?.startsWith("/etc/") ?? false);
    if (!words.some(inEtc)) return false;
    if (words.includes("sed") && words.some((word) => /^-\w*i/.test(word) || word.startsWith("--in-place"))) return true;
    const writer = words.map((word) => word.slice(word.lastIndexOf("/") + 1)).find((word) => Object.hasOwn(WRITERS, word));
    return writer !== undefined && (WRITERS[writer] === "any" || inEtc(words.at(-1)));
  });
}

interface Pattern {
  id: string;
  /** Why the line should be read: shown with "Check this line". */
  reason: string;
  found: Found;
}

export const PATTERNS: readonly Pattern[] = [
  {
    id: "download-to-shell",
    reason: "runs what it downloads, without keeping or checking it",
    found: any(
      inOrder(new RegExp(DOWNLOAD), new RegExp(FED_SHELL)),
      matches(new RegExp(String.raw`(?:\b${SHELL}(?:\s+-\w+)*|\bsource|\beval|(?:^|[;&|]\s*)\.)\s+["']?(?:<\(|\$\(|\x60)\s*${DOWNLOAD}`)),
    ),
  },
  { id: "decode-and-run", reason: "decodes hidden text and runs it", found: any(inOrder(DECODE, RUNS_TEXT), inOrder(RUNS_TEXT, DECODE)) },
  { id: "eval", reason: "uses eval, which runs text that isn't written out here", found: matches(new RegExp(`${START}eval${END}`)) },
  {
    id: "key-path",
    reason: "names a place where keys or secrets are kept",
    found: matches(
      /\/\.ssh\b|\.git-credentials\b|\.netrc\b|\/run\/secrets\b|\/proc\/[^\s/]+\/environ\b|\bid_(?:rsa|dsa|ecdsa|ed25519)\b|\/\.aws\/credentials\b|\/\.kube\/config\b|\/\.docker\/config\.json\b|\b169\.254\.169\.254\b|\bmetadata\.google\.internal\b/,
    ),
  },
  {
    id: "environment-dump",
    reason: "prints every variable of the sandbox",
    found: matches(new RegExp(String.raw`${START}(?:printenv${END}|(?:env|set)(?:\s+-0)?\s*(?:$|[|>;&)"'\x60])|(?:export|declare|typeset)\s+-p${END})|\bprocess\.env\s*[,)]|\bos\.environ\s*[,)]`)),
  },
  {
    id: "git-or-proxy-settings",
    reason: "changes how git signs in, or which proxy is used; both are the platform's",
    found: any(
      inOrder(
        /\bgit\b/i,
        /(?:\bconfig\b.*\b|\s-c\s+["']?|^\s+)(?:credential(?=[.\s-]|$)|url\.\S*\.(?:pushInsteadOf|insteadOf)\b|http\.(?:\S*\.)?(?:proxy|extraHeader|sslVerify|sslCAInfo)\b|core\.(?:sshCommand|askPass|gitProxy)\b)/i,
      ),
      matches(new RegExp(String.raw`\bGIT_(?:ASKPASS|SSH|SSH_COMMAND|PROXY_COMMAND|SSL_\w+|CONFIG\w*)=|\b${PROXY_NAME}\s*=|\bunset\b.*\b${PROXY_NAME}\b|\b(?:npm|pnpm|yarn|pip\d*)\s+config\b.*\bproxy\b|\s--(?:no)?proxy\b`, "i")),
    ),
  },
  {
    id: "network-tool",
    reason: "uses a tool that opens its own connection",
    found: matches(new RegExp(String.raw`${START}(?:nc|ncat|netcat|socat|ssh|scp|sftp|telnet)${END}|/dev/(?:tcp|udp)/`)),
  },
  { id: "writes-etc", reason: "writes under /etc, where the system's own settings are", found: writesEtc },
];

/** Patterns that read an assignment: for a variable they are tried on NAME=value too. */
const ASSIGNMENT = new Set(["git-or-proxy-settings"]);

export interface CommandWarning {
  /** Where the line is: "Boot step 2 (migrate)", "Extra build commands, line 4", "Variable APP_MODE". */
  where: string;
  /** The line as it was typed; a line carried on over several is shown whole. */
  line: string;
  reasons: string[];
}

/** Longest line shown; the request itself shows the whole text. */
const SHOWN = 400;
/** Longest line the patterns read, and the most text of one request: so that no request keeps claw-auth busy. */
const LONGEST_LINE = 1000;
const MOST_TEXT = 100_000;
export const TOO_LONG = "is too long to be checked here: read all of it";

/** Commands as joined below. `last`: the number of its last line. `hash`: one of its lines starts with "#". */
interface Joined {
  line: number;
  last: number;
  text: string;
  hash: boolean;
}

/** A line that ends in "\", "|", "&&" or "||" goes on in the next one, so that "curl … | \" and "sh" below it are one. */
function joined(text: string, comments: "left out" | "kept"): Joined[] {
  const out: Joined[] = [];
  let open: Joined | null = null;
  for (const [index, raw] of text.split(/\r\n|\r|\n/).entries()) {
    const part = raw.trim();
    const hash = part.startsWith("#");
    if ((hash && comments === "left out") || (part === "" && !open)) continue;
    const current: Joined = open ? { line: open.line, last: index + 1, text: `${open.text} ${part}`.trim(), hash: open.hash || hash } : { line: index + 1, last: index + 1, text: part, hash };
    const goesOn = /\\$/.test(part);
    if (goesOn) current.text = current.text.replace(/\s*\\$/, "");
    if (goesOn || /(?:\||&&)$/.test(part) || (part === "" && open)) {
      open = current;
      continue;
    }
    out.push(current);
    open = null;
  }
  if (open) out.push(open);
  return out;
}

/** The commands of a text, as a shell reads them. A comment is left out, also between the parts of a command. `line`: the number of the first one. */
export const commandLines = (text: string): Array<{ line: number; text: string }> => joined(text, "left out").map(({ line, text: command }) => ({ line, text: command }));

/**
 * The same text with every line that starts with "#" read as a command too: inside quotes or a here-document it is no
 * comment, and only a shell can tell for sure. Only the commands such a line is part of.
 */
const hashLines = (text: string): Joined[] => joined(text, "kept").filter((command) => command.hash);

/** Every text in a value, wherever it is. */
const textsIn = (value: unknown): string[] => (typeof value === "string" ? [value] : value !== null && typeof value === "object" ? Object.values(value).flatMap(textsIn) : []);

const shown = (text: string): string => (text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text);

/**
 * Every line to check of a request's boot steps, extra build commands and variables, in the order they are shown.
 * `isNewStep`: for a profile's change, whether the step with this number in the list (from 0) is one it brings; only those are checked.
 */
export function commandWarnings(
  settings: { steps: readonly CheckedStep[]; extraBuildCommands?: string | undefined; env: ReadonlyArray<{ name: string; value: string }> },
  isNewStep: (index: number) => boolean = () => true,
): CommandWarning[] {
  const out: CommandWarning[] = [];
  let left = MOST_TEXT;
  const reasonsFor = (text: string, only?: ReadonlySet<string>): string[] => {
    if (text.length > left) return [TOO_LONG];
    left -= text.length;
    const read = text.slice(0, LONGEST_LINE);
    return [...PATTERNS.filter((pattern) => (!only || only.has(pattern.id)) && pattern.found(read)).map((pattern) => pattern.reason), ...(text.length > LONGEST_LINE ? [TOO_LONG] : [])];
  };
  const add = (where: string, line: string, reasons: string[]): void => {
    if (reasons.length > 0) out.push({ where, line: shown(line), reasons: [...new Set(reasons)] });
  };
  /** Every command of a text. One with a "#" line in it is added only for what the others don't say about the same lines. */
  const addText = (text: string, where: (line: number) => string): void => {
    const found = joined(text, "left out").map((command) => ({ ...command, reasons: reasonsFor(command.text) }));
    for (const command of hashLines(text)) {
      const said = new Set(found.filter((other) => other.line <= command.last && other.last >= command.line).flatMap((other) => other.reasons));
      found.push({ ...command, reasons: reasonsFor(command.text).filter((reason) => !said.has(reason)) });
    }
    for (const command of found.sort((a, b) => a.line - b.line)) add(where(command.line), command.text, command.reasons);
  };
  for (const [index, step] of settings.steps.entries()) {
    if (!isNewStep(index)) continue;
    const { type, label, name, ...rest } = step;
    const called = type === "run" ? label : type === "devserver" ? name : type;
    // not only the command: the packages of an install step, the folder of a command and a health check run as well
    for (const text of textsIn(rest)) addText(text, () => `Boot step ${index + 1} (${typeof called === "string" ? called : type})`);
  }
  addText(settings.extraBuildCommands ?? "", (line) => `Extra build commands, line ${line}`);
  for (const { name, value } of settings.env) {
    const assignment = `${name}=${value}`;
    add(`Variable ${name}`, assignment, [...value.split("\n").flatMap((line) => reasonsFor(line)), ...reasonsFor(assignment, ASSIGNMENT)]);
  }
  return out;
}
