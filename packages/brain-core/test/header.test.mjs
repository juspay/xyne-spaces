import { test } from "node:test";
import assert from "node:assert/strict";
import YAML from "yaml"; // only here: what the reader's answers are checked against
import { applyTaskChange, parsePage, parseTask, readHeader, renderTask, writeHeader } from "../dist/index.js";

const PIECES = ["Asha K", "vespa", "x: y", "- q", "#c", " # note", '"', "'", "it's", "\\", "\\n", ":", ",", "[", "]", "{", "!u", "@x", "&a", "*a", "`t`", "%", "~", "null", "2026-12-07", "true", "https://a.b/c", "आशा", "—", "\u00a0", "|", ">-", "?", "-", " ", "  ", "\t", "\n", "\n  ", "\n\n  ", "\n- ", "\n  - ", "\nz: ", "\n# c\n", "''", '\\"', "\\\n  ", "\\u0041", '[a, "b"]', '"q r"', "'q r'", "\r\n  "];
const STARTS = ["k: ", "k:", "k: [", 'k: "', "k: '", "k: |\n  ", "k: >-\n  ", "k:\n  - ", "k:\n- "];

/** The same numbers on every run. */
function randoms(seed) {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** A value of the yaml library as the reader gives it: text, "" for none. */
const asText = (value) => (Array.isArray(value) ? value.map(asText) : value === null ? "" : String(value));

test("a header is read as YAML is, or refused", () => {
  const next = randoms(1);
  const pick = (list) => list[next(list.length)];
  let read = 0;
  for (let i = 0; i < 6000; i++) {
    const header = pick(STARTS) + Array.from({ length: 1 + next(6) }, () => pick(PIECES)).join(pick(["", " "])) + pick(["", "]", '"', "'"]);
    let ours;
    let yaml;
    try {
      ours = readHeader(header);
      yaml = YAML.parse(header, { logLevel: "error" });
    } catch {
      continue; // refused by one of them
    }
    assert.deepEqual(ours, Object.fromEntries(Object.entries(yaml).map(([name, value]) => [name, asText(value)])), JSON.stringify(header));
    read++;
  }
  assert.ok(read > 1500, `only ${read} were read`);
});

test("a header we write is read back as it was, by us and by YAML", () => {
  const next = randoms(2);
  const text = () => Array.from({ length: next(12) }, () => PIECES[next(PIECES.length)]).join("");
  for (let i = 0; i < 3000; i++) {
    const fields = { task: text(), aliases: [text(), text()], none: null, last: text() };
    const header = writeHeader(fields);
    assert.equal(header.split("\n").length, 4);
    assert.deepEqual(readHeader(header), { ...fields, none: "" });
    const yaml = YAML.parse(header, { logLevel: "error" });
    assert.deepEqual([asText(yaml.task), asText(yaml.aliases), yaml.none], [fields.task, fields.aliases, null]);
  }
});

test("the ways a header is written by hand", () => {
  const header = `# a page\nslug: vespa\ntitle: "Search: \\"Vespa\\""\naliases: [the engine, 'Asha''s', "a, b",]\nparticipants:\n  - Asha K   # who asked\n  - Ravi\naffects:\n- vespa\noneLiner: Vespa is the search engine\n  behind Spaces search\nurl: https://docs.example/a#b\nowner:\nstate: null\nnote: >-\n  one\n  two\nurls: []\n`;
  assert.deepEqual(readHeader(header), {
    slug: "vespa", title: 'Search: "Vespa"', aliases: ["the engine", "Asha's", "a, b"], participants: ["Asha K", "Ravi"], affects: ["vespa"],
    oneLiner: "Vespa is the search engine behind Spaces search", url: "https://docs.example/a#b", owner: "", state: "", note: "one two", urls: [],
  });
  assert.deepEqual(readHeader(header.replace(/\n/g, "\r\n")), readHeader(header));
  // Kept as written: YAML would make 1.1 and 7 of these.
  assert.deepEqual(readHeader("a: 1.10\nb: 007"), { a: "1.10", b: "007" });
});

test("anything else is refused with its line, and nothing of it is quoted or printed", (t) => {
  const printed = [];
  t.mock.method(process, "emitWarning", (warning) => printed.push(warning));
  for (const name of ["log", "warn", "error"]) t.mock.method(console, name, (line) => printed.push(line));
  for (const bad of ["title: !Urgent Acme deal", "title: *acme", "title: &acme x", "title: {acme: 1}", "title: Asked in acme: why", "title: @acme", 'title: "acme', "title: [acme", "title: [[acme]]", "title:\n  acme: 1", "title: 'acme' deal", "title: acme\ntitle: acme", "acme", "- acme", 'title: "acme \\q"']) {
    assert.throws(() => readHeader(`slug: x\n${bad}`), (err) => /^line \d+: /.test(err.message) && !/acme|urgent/i.test(err.message), bad);
  }
  assert.throws(() => readHeader("slug: x\ntitle: !Urgent Acme deal"), /line 2: a value can't start with "!": put it in quotes/);
  assert.match(parsePage("thing/x.md", "---\nslug: x\ntitle: !Urgent Acme deal\n---\nText.\n").errors[0], /the frontmatter can't be read: line 2/);
  assert.deepEqual(printed, []);
});

test("a task with any text is saved and read back as it was", () => {
  const change = { op: "create", state: "requested", sourceId: "s_0123456789ab", date: "2026-09-02", note: "asked" };
  for (const text of ["!Urgent: call Acme", `Fix "it", then: # tell Asha — ${"long ".repeat(40)}end`, "two\nlines", "null", "- item", "007", "[draft] {x}"]) {
    const task = applyTaskChange("t_0123456789ab", null, { ...change, task: text, owner: "Zoë O'Brien, Jr." });
    assert.deepEqual(parseTask(renderTask(task)), task);
  }
});
