// The header of a Brain page or task: the `name: value` lines between its two `---` lines. It is YAML, but only the part
// these files use: one value or one list of values per name, written plain, quoted or folded over lines. Anything else
// (a nested value, a tag, an anchor) is refused, never guessed: the save tools refuse it with the same rules, so a file that
// was saved can be read. A message says the line and the rule, never the text, and nothing is ever printed.

export type HeaderValue = string | string[];

const NAME_RE = /([A-Za-z_][\w-]*)[ \t]*:(?=[ \t\n]|$)/y;
const ITEM_RE = /( *)-(?=[ \t\n]|$)/y;
/** What is left of a line after its value: a comment at most. */
const LINE_END_RE = /[ \t]*(?:(?<=[ \t])#[^\n]*)?(?:\n|$)/y;
const EMPTY_LINES_RE = /(?:[ \t]*(?:#[^\n]*)?\n)*(?:[ \t]*(?:#[^\n]*)?$)?/y;
/** What a plain value can't start with: these mean something in YAML. */
const MARK_RE = /^(?:[-?:](?=[ \t\n]|$)|[,[\]{}#&*!|>'"%@`])/;
/** A `: ` inside a plain value would make it a name. */
const NAME_INSIDE_RE = /:(?=[ \t\n]|$)/;
const ESCAPES: Record<string, string> = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b",
  " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: "\u2028", P: "\u2029",
};

const isBlank = (c: string | undefined): boolean => c === " " || c === "\t";

/** `text` without the spaces and tabs at its start, its end or both. */
function strip(text: string, start = true, end = true): string {
  let from = 0;
  let to = text.length;
  while (start && from < to && isBlank(text[from])) from++;
  while (end && to > from && isBlank(text[to - 1])) to--;
  return text.slice(from, to);
}

/** Lines as one text: a line break is a space, and each empty line between them a line break. */
function fold(lines: string[]): string {
  let out = lines[0] ?? "";
  let empty = 0;
  lines.slice(1).forEach((line, i) => {
    if (line === "" && i < lines.length - 2) {
      empty++;
      return;
    }
    out += (empty ? "\n".repeat(empty) : " ") + line;
    empty = 0;
  });
  return out;
}

/** A plain value's text: these words mean no value. */
const known = (text: string): string => (/^(?:~|null|Null|NULL)$/.test(text) ? "" : text);

/** The header's values by name; a name with no value (or `null`) has "". Throws when a line can't be read. */
export function readHeader(header: string): Record<string, HeaderValue> {
  const src = header.replace(/\r\n?/g, "\n");
  let at = 0;

  const fail = (why: string): never => {
    throw new Error(`line ${src.slice(0, at).split("\n").length}: ${why}`);
  };
  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(src);
    if (match) at += match[0].length;
    return match;
  };
  const spacesAhead = (from: number): number => {
    let n = 0;
    while (src[from + n] === " ") n++;
    return n;
  };
  const checkPlain = (text: string): string => {
    if (MARK_RE.test(text)) fail(`a value can't start with "${text[0]}": put it in quotes`);
    if (NAME_INSIDE_RE.test(text)) fail('put a value with ": " in it in quotes');
    return text;
  };
  /** A quoted value, `at` on its opening quote. */
  const quoted = (): string => {
    const quote = src[at]!;
    let end = at + 1;
    for (; end < src.length; end++) {
      if (quote === '"' && src[end] === "\\") end++;
      else if (src[end] === quote) {
        if (quote === "'" && src[end + 1] === "'") end++;
        else break;
      }
    }
    if (end >= src.length) fail("a quoted value has no closing quote");
    const lines = src.slice(at + 1, end).split("\n");
    if (lines.slice(1).some((line, i) => !isBlank(line[0]) && (line !== "" || i === lines.length - 2))) fail("indent the lines a quoted value goes on in");
    const last = lines.length - 1;
    const parts: string[] = [];
    let joined = "";
    lines.forEach((line, i) => {
      let part = strip(line, i > 0, i < last);
      let slashes = 0;
      while (quote === '"' && i < last && part[part.length - 1 - slashes] === "\\") slashes++;
      if (slashes % 2 === 1) {
        // A `\` at the end of a line: the next line goes on without a space.
        const kept = strip(line, i > 0, false);
        if (!kept.endsWith("\\") || strip(lines[i + 1]!) === "") fail("a quoted value can't be read where its line ends in a backslash");
        joined += kept.slice(0, -1);
        return;
      }
      part = joined + part;
      joined = "";
      parts.push(part);
    });
    const text = fold(parts);
    at = end + 1;
    if (quote === "'") return text.replace(/''/g, "'");
    return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[\s\S])/g, (_all, code: string) => {
      if (code.length > 1) {
        const point = parseInt(code.slice(1), 16);
        return point <= 0x10ffff ? String.fromCodePoint(point) : fail("a quoted value has an unknown escape");
      }
      return ESCAPES[code] ?? fail("a quoted value has an unknown escape");
    });
  };

  /** A plain value, on this line and on the ones after it indented by more than `indent`. */
  const plain = (indent: number): string => {
    const lines: string[] = [];
    let ended = false;
    for (;;) {
      const line = take(/[^\n]*/y)![0];
      const comment = lines.length > 0 && line[0] === "#" ? 0 : line.search(/[ \t]#/);
      const text = strip(comment < 0 ? line : line.slice(0, comment));
      if (lines.length === 0) checkPlain(text);
      else if (NAME_INSIDE_RE.test(text)) fail('put a value with ": " in it in quotes');
      if (text !== "") lines.push(text);
      ended ||= comment >= 0;

      // The next line with text, if it goes on with this value.
      let next = at + 1;
      let empty = 0;
      while (next < src.length) {
        let end = next;
        while (isBlank(src[end])) end++;
        if (src[end] !== "\n") break;
        next = end + 1;
        empty++;
      }
      const spaces = spacesAhead(next);
      if (src[next + spaces] === "\t") fail("indent with spaces, not tabs");
      if (next + spaces >= src.length || spaces <= indent) break;
      at = next + spaces;
      if (ended && src[at] !== "#") fail("a value can't go on after a comment");
      for (; empty > 0; empty--) lines.push("");
    }
    while (lines.at(-1) === "") lines.pop();
    return known(fold(lines));
  };

  /** `[a, "b"]`, `at` on its bracket. */
  const inlineList = (): string[] => {
    const items: string[] = [];
    at++;
    for (;;) {
      take(/(?:[ \t\n]+(?:#[^\n]*)?)*/y);
      if (take(/\]/y)) return items;
      if (at >= src.length) fail("a list has no closing bracket");
      if (src[at] === '"' || src[at] === "'") items.push(quoted());
      else {
        const start = at;
        const lines = (take(/[^,[\]{}]+/y)?.[0] ?? "").split("\n").map((line) => strip(line));
        while (lines.length > 1 && lines.at(-1) === "") lines.pop();
        if (lines[0] === "" || lines.some((line) => /(?:^|[ \t])#/.test(line))) {
          at = start;
          fail("a list's items are plain or quoted values with commas between them");
        }
        items.push(known(checkPlain(fold(lines))));
      }
      take(/(?:[ \t\n]+(?:#[^\n]*)?)*/y);
      if (!take(/,/y) && src[at] !== "]") fail("a list's items are plain or quoted values with commas between them");
    }
  };

  /** `|` or `>` and the indented lines under it. */
  const block = (): string => {
    const [, kind, chomp] = take(/([|>])(-?)/y)!;
    if (!take(LINE_END_RE)) fail("a block of text starts on the line after its mark");
    const lines: string[] = [];
    let indent = 0;
    let widest = 0;
    while (at < src.length) {
      const spaces = spacesAhead(at);
      const isEmpty = at + spaces >= src.length || src[at + spaces] === "\n";
      if (!isEmpty && spaces === 0) break;
      if (isEmpty) widest = Math.max(widest, spaces);
      else indent ||= spaces;
      if (indent > 0 && widest > indent) fail("indent the lines of a block of text alike");
      if (!isEmpty && (spaces < indent || (kind === ">" && (spaces > indent || src[at + spaces] === "\t")))) fail("indent the lines of a block of text alike");
      if (!isEmpty) at += indent;
      const line = take(/[^\n]*/y)![0];
      lines.push(isEmpty ? "" : line);
      take(/\n/y);
    }
    while (lines.at(-1) === "") lines.pop();
    if (lines.length === 0) return "";
    let lead = "";
    while (kind === ">" && lines[0] === "") {
      lead += "\n";
      lines.shift();
    }
    return lead + (kind === "|" ? lines.join("\n") : fold(lines)) + (chomp ? "" : "\n");
  };

  /** The value that starts here and, when it is plain, goes on in lines indented by more than `indent`. */
  const single = (indent: number): string => {
    if (src[at] !== '"' && src[at] !== "'") {
      const text = plain(indent);
      take(/\n/y);
      return text;
    }
    const text = quoted();
    if (!take(LINE_END_RE)) fail("nothing can follow a quoted value on its line");
    return text;
  };

  /** Lines of `- item`, `at` at the start of the first one's line. */
  const list = (): string[] => {
    const items: string[] = [];
    const indent = spacesAhead(at);
    for (;;) {
      const start = at;
      const item = take(ITEM_RE);
      if (!item || item[1]!.length !== indent) {
        at = start;
        return items;
      }
      if (take(LINE_END_RE)) items.push("");
      else {
        take(/[ \t]*/y);
        items.push(single(indent));
      }
      take(EMPTY_LINES_RE);
    }
  };

  const value = (): HeaderValue => {
    if (take(LINE_END_RE)) {
      take(EMPTY_LINES_RE);
      const start = at;
      const isList = take(ITEM_RE) !== null;
      at = start;
      if (isList) return list();
      if (at >= src.length || spacesAhead(at) === 0) return "";
      at += spacesAhead(at);
    }
    take(/[ \t]*/y);
    if (src[at] === "|" || src[at] === ">") return block();
    if (src[at] !== "[") return single(0);
    const items = inlineList();
    if (!take(LINE_END_RE)) fail("nothing can follow a list on its line");
    return items;
  };

  const values = new Map<string, HeaderValue>();
  for (take(EMPTY_LINES_RE); at < src.length; take(EMPTY_LINES_RE)) {
    const name = take(NAME_RE)?.[1] ?? fail("each line is `name: value`");
    if (values.has(name)) fail("a name is there twice");
    values.set(name, value());
  }
  if (values.size === 0) fail("it is empty");
  return Object.fromEntries(values);
}

/** A value that reads back as itself with no quotes. */
const PLAIN_RE = /^[\p{L}\p{N}](?:[\p{L}\p{N} _.()/'+—-]*[\p{L}\p{N}_.)])?$/u;

/** Fields as a header's text, one line each: readHeader gives the same values back ("" for null). */
export function writeHeader(fields: Record<string, string | string[] | null>): string {
  const text = (value: string): string => (PLAIN_RE.test(value) && known(value) === value ? value : JSON.stringify(value));
  return Object.entries(fields)
    .map(([name, value]) => `${name}: ${value === null ? "null" : Array.isArray(value) ? `[${value.map(text).join(", ")}]` : text(value)}`)
    .join("\n");
}
