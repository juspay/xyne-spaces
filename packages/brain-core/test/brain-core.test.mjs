import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCallSource,
  callSourceFileName,
  checkPages,
  chunkSource,
  embedText,
  generatedFor,
  isBrainScope,
  pageDigest,
  setBrainHashKey,
  parsePage,
  sourceIdOf,
  toText,
  uploadProblem,
  vespaDocId,
} from "../dist/index.js";

const S1 = "s_0123456789ab";
const S2 = "s_aaaaaaaaaaaa";

const thing = (slug, extra = "", body = `Vespa serves search on port 8081[^1].\n\n[^1]: ${S1} · 2026-12-07`) =>
  `---\nslug: ${slug}\ntitle: ${slug === "vespa" ? "Vespa" : slug}\ntype: thing\nkind: tool\noneLiner: Vespa is the search engine behind Spaces search and the brain index here\n${extra}---\n${body}\n`;

const event = (slug, affects, extra = "") =>
  `---\nslug: ${slug}\ntitle: Moved brain search to Vespa\ntype: event\nkind: decision\ndate: 2026-12-07\naffects: [${affects.join(", ")}]\noneLiner: The team decided to move brain search from Postgres to Vespa for speed\n${extra}---\nThe team moved brain search to [Vespa][1][^1].\n\n[1]: [[vespa|Vespa]]\n[^1]: ${S1} · 2026-12-07\n`;

test("a footnote names its source with no line numbers", () => {
  const { page, errors } = parsePage("thing/vespa.md", thing("vespa"));
  assert.deepEqual(errors, []);
  assert.deepEqual(page.sourceIds, [S1]);
  assert.equal(page.footnotes["1"].span, "");
  assert.equal(page.path, "thing/vespa.md");
});

test("a footnote with a line span parses but is an error (sources are cited alone)", () => {
  const { page, errors } = parsePage("wiki/thing/vespa.md", thing("vespa", "", `Fact[^1].\n\n[^1]: ${S1} L10-24 · 2026-12-07`));
  assert.equal(page.footnotes["1"].span, "L10-24");
  assert.equal(errors.length, 1);
  assert.match(errors[0], /line span/);
});

test("the local brain's `docId` frontmatter key is accepted as the slug", () => {
  const text = thing("vespa").replace("slug: vespa", "docId: vespa");
  assert.deepEqual(parsePage("thing/vespa.md", text).errors, []);
});

test("problems come back as errors", () => {
  const bad = `---\nslug: Bad Slug\ntitle: Notes\ntype: thing\nkind: tool\noneLiner: too short\n---\nNo citation here.\n`;
  const { errors } = parsePage("thing/bad.md", bad);
  assert.ok(errors.some((e) => e.includes("lowercase letters")));
  assert.ok(errors.some((e) => e.includes("is generic")));
  assert.ok(errors.some((e) => e.includes("oneLiner has")));
  assert.ok(errors.some((e) => e.includes("cite the sources")));
  assert.ok(parsePage("thing/x.md", thing("x", "", `Fact[^1].\n\n[^1]: not-a-source`)).errors.some((e) => e.includes("must look like")));
});

test("checkPages: links, sources and event references", () => {
  const v = parsePage("thing/vespa.md", thing("vespa")).page;
  const e = parsePage("event/2026-12-07-brain-search-on-vespa.md", event("2026-12-07-brain-search-on-vespa", ["vespa", "missing"])).page;
  const errs = checkPages([v, e], { sourceIds: new Set([S2]) });
  assert.ok(errs.get(e.path).some((m) => m.includes('affects: "missing" is not a page')));
  assert.ok(errs.get(v.path).some((m) => m.includes(`source ${S1} is not in this brain`)));
  // A page outside the checked set, known to exist, satisfies a link.
  const alone = checkPages([e], { known: new Map([["vespa", "thing"], ["missing", "thing"]]) });
  assert.equal(alone.size, 0);
});

test("ids are stable and opaque, and a name is hashed only with the key", () => {
  assert.throws(() => pageDigest("vespa"), /setBrainHashKey/);
  setBrainHashKey("0a".repeat(32));
  const before = pageDigest("vespa");
  setBrainHashKey("0b".repeat(32));
  assert.notEqual(pageDigest("vespa"), before);
  assert.match(pageDigest("vespa"), /^[0-9a-f]{64}$/);
  assert.notEqual(pageDigest("vespa"), pageDigest("vespa-2"));
  assert.match(sourceIdOf("file-1", 1), /^s_[0-9a-f]{12}$/);
  assert.notEqual(sourceIdOf("file-1", 1), sourceIdOf("file-1", 2));
  assert.equal(vespaDocId("u1", "p_x"), "u1~p_x");
});

test("embedText drops link and citation syntax", () => {
  const e = parsePage("event/2026-12-07-x.md", event("2026-12-07-x", ["vespa"])).page;
  const t = embedText(e);
  assert.ok(t.startsWith("Moved brain search to Vespa. The team decided"));
  assert.ok(!t.includes("[^1]") && !t.includes("[[") && !t.includes(S1));
  assert.ok(t.includes("moved brain search to Vespa"));
});

test("generated sections: a thing's Timeline", () => {
  const v = parsePage("thing/vespa.md", thing("vespa")).page;
  const e = parsePage("event/2026-12-07-x.md", event("2026-12-07-x", ["vespa"])).page;
  const pages = new Map([[v.slug, v], [e.slug, e]]);
  const block = generatedFor(v, pages, "2026-12-16");
  assert.ok(block.includes("## Timeline") && block.includes("[[2026-12-07-x|Moved brain search to Vespa]]"));
});

test("a long heading is not copied into the chunks under it", () => {
  const chunks = chunkSource(`# ${"x".repeat(10_000)}\n${"## a\nw\n".repeat(1000)}`, "Title");
  assert.equal(chunks.length, 1001);
  assert.equal(chunks[1].text, "Title\n\n## a\nw");
  assert.equal(chunkSource("## a\nw\n".repeat(2000), "Title").length, 2000);
  assert.throws(() => chunkSource("## a\nw\n".repeat(2001), "Title"), /more than 2000 chunks/);
});

test("chunkSource keeps the title and line spans", () => {
  const chunks = chunkSource("# Weekly sync\n\n## Decisions\nUse Vespa.\n", "Weekly sync");
  assert.equal(chunks.length, 2);
  assert.ok(chunks[1].text.startsWith("Weekly sync\n\n## Decisions"));
  assert.match(chunks[1].span, /^L3-\d+$/);
});

test("uploads: .txt and .md only, at most 1 MB", () => {
  assert.equal(uploadProblem("notes.md", 10), null);
  assert.equal(uploadProblem("notes.txt", 10), null);
  assert.match(uploadProblem("deck.pdf", 10), /Only .txt and .md/);
  assert.match(uploadProblem("big.md", 2 * 1024 * 1024), /limit is 1 MB/);
  assert.equal(toText("a.md", new TextEncoder().encode("﻿# Hi\r\nthere")).text, "# Hi\nthere");
  assert.equal(toText("a.bin", new Uint8Array([1, 0, 2])), null);
});

test("a call becomes one source, summary first", () => {
  const part = {
    callId: "c1",
    title: "Brain permissions",
    startedAt: "2026-12-14T10:00:00.000Z",
    minutes: 30,
    createdByName: "Nasim Sheikh",
    summary: "# Brain permissions\n## Decisions\n- Calls stay private\n## Participants\n- Samit Barai\n",
    transcript: "[00:01] Nasim Sheikh {HOST}: hello\n[00:05] Samit Barai: hi",
  };
  const s = buildCallSource(part, "#xyne-spaces");
  assert.ok(s.text.indexOf("## Summary") < s.text.indexOf("## Transcript"));
  assert.ok(s.text.includes("**Decisions:**"));
  assert.deepEqual(s.speakers, ["Nasim Sheikh", "Samit Barai"]);
  // Its file name never holds the title, and each call has its own, also two with one title on one day.
  assert.match(callSourceFileName(part), /^2026-12-14 call-[0-9a-f]{8}\.md$/);
  assert.equal(callSourceFileName(part), callSourceFileName({ ...part, title: "Renamed" }));
  assert.notEqual(callSourceFileName(part), callSourceFileName({ ...part, callId: "c2" }));
  assert.match(s.text, /^# .*Brain permissions/m);
});

test("brain scopes", () => {
  assert.ok(isBrainScope("BRAIN") && isBrainScope("BRAIN_WIKI") && isBrainScope("BRAIN_SOURCES"));
  assert.ok(!isBrainScope("CHANNEL") && !isBrainScope(undefined));
});

test("the new page rules: fixed kinds, no dated headings, 600 words for parts", () => {
  const badKind = thing("vespa").replace("kind: tool", "kind: gadget");
  assert.match(parsePage("wiki/thing/vespa.md", badKind).errors.join("\n"), /kind "gadget" is not allowed/);

  const dated = thing("vespa", "", `Vespa serves search[^1].\n\n## Rollout (2026-09-04)\nIt went live[^1].\n\n[^1]: ${S1} · 2026-12-07`);
  assert.match(parsePage("wiki/thing/vespa.md", dated).errors.join("\n"), /heading with a date/);

  const long = thing("vespa", "", `${"word ".repeat(650)}[^1].\n\n[^1]: ${S1} · 2026-12-07`);
  assert.match(parsePage("wiki/thing/vespa.md", long).errors.join("\n"), /at most 600/);
});
