import { test } from "node:test";
import assert from "node:assert/strict";
import { applyTaskChange, brainExtract, isBrainExtractProfile, pageFieldsOf, parsePage, renderTask, ROW_LIMITS } from "../dist/index.js";

const S1 = "s_0123456789ab";

const page = `---\nslug: moved-to-vespa\ntitle: Moved brain search to Vespa\ntype: event\nkind: decision\ndate: 2026-12-07\naffects: [vespa]\nparticipants: [Asha K]\noneLiner: The team decided to move brain search from Postgres to Vespa for speed\nidentifiers: [XYNE-1]\n---\nThe team moved brain search to [Vespa][1][^1].\n\n[1]: [[vespa|Vespa]]\n[^1]: ${S1} · 2026-12-07\n`;

test("brain extract: a page's structure is plain, its written text sealed", () => {
  const { chunks, brain } = brainExtract("brain-event", "moved-to-vespa.md", page);
  assert.deepEqual(chunks, []);
  assert.equal(brain.plain.slug, "moved-to-vespa");
  assert.equal(brain.plain.type, "event");
  assert.deepEqual(brain.plain.affects, ["vespa"]);
  assert.deepEqual(brain.plain.participants, ["Asha K"]);
  assert.deepEqual(brain.plain.links, { 1: "vespa" });
  assert.deepEqual(brain.plain.sourceIds, [S1]);
  assert.equal(brain.sealed.title, "Moved brain search to Vespa");
  assert.match(brain.sealed.oneLiner, /Postgres to Vespa/);
  assert.deepEqual(brain.sealed.identifiers, ["xyne-1"]);
  // The file as saved: a change to the page starts from it.
  assert.equal(brain.sealed.file, page);
  // Nothing written by the agent is in `plain`.
  assert.ok(!JSON.stringify(brain.plain).includes("Postgres"));
  assert.ok(!JSON.stringify(brain.plain).includes("Moved brain search"));
});

test("a page's row fields are the same from the write tool's parse and the file job's extract", () => {
  const written = pageFieldsOf(parsePage("event/moved-to-vespa.md", page).page);
  assert.deepEqual(written, pageFieldsOf(brainExtract("brain-event", "moved-to-vespa.md", page).brain.plain));
  assert.deepEqual(written.links, ["vespa"]);
  assert.deepEqual(written.sourceIds, [S1]);
  // Its written text goes separately, sealed.
  assert.ok(!JSON.stringify(written).includes("Moved brain search") && !JSON.stringify(written).includes("Postgres"));
});

test("aliases are plain only for a person: any other page's are other titles", () => {
  const thing = (kind) => `---\nslug: falcon\ntitle: Falcon\ntype: thing\nkind: ${kind}\naliases: [Acme buyout]\noneLiner: A page about falcon with enough words to pass the rule here\n---\nText[^1].\n\n[^1]: ${S1} · 2026-12-07\n`;
  const project = brainExtract("brain-thing", "falcon.md", thing("project")).brain;
  assert.ok(!JSON.stringify(project.plain).includes("Acme"));
  assert.ok(!JSON.stringify(pageFieldsOf(parsePage("thing/falcon.md", thing("project")).page)).includes("Acme"));
  assert.deepEqual(project.sealed.aliases, ["Acme buyout"]);
  assert.deepEqual(brainExtract("brain-thing", "falcon.md", thing("person")).brain.plain.aliases, ["Acme buyout"]);
});

test("a file that isn't a Brain page or task is refused, whatever profile is asked for", () => {
  const notes = `---\ntitle: Deal notes\nowner: Asha K\nparticipants: [Ravi]\nurl: https://docs.example/deal\n---\nThe Acme deal closes in March.\n`;
  for (const profile of ["brain-thing", "brain-event", "brain-task"]) {
    assert.throws(() => brainExtract(profile, "notes.md", notes), (err) => /not a/.test(err.message) && !/Acme|Asha|deal/i.test(err.message), profile);
  }
  assert.throws(() => brainExtract("brain-thing", "moved-to-vespa.md", page), /not a Brain page/);
});

test("free text where a slug or a name goes is left out", () => {
  const odd = page.replace("affects: [vespa]", "affects: [vespa, the Acme deal]").replace("participants: [Asha K]", `participants: [Asha K, "${"Acme ".repeat(30)}"]\nowner: "${"Acme ".repeat(30)}"\ncausedBy: [the Acme call]`);
  const { plain } = brainExtract("brain-event", "moved-to-vespa.md", odd).brain;
  assert.ok(!JSON.stringify(plain).includes("Acme"));
  assert.deepEqual([plain.affects, plain.participants, plain.owner], [["vespa"], ["Asha K"], ""]);
  assert.ok(parsePage("event/moved-to-vespa.md", odd).errors.some((e) => e.includes("are names")));
});

test("only fixed values are plain: free text in a state, date or ticket is left out", () => {
  const ticket = `---\nslug: xyne-1\ntitle: Slow search\ntype: thing\nkind: ticket\nstate: blocked on Acme renewal\ndate: when Acme signs\nurl: https://docs.example/acme-renewal\nupdatedAt: 2026-12-07T10:00:00Z\noneLiner: A ticket about slow search with enough words to pass here\n---\nText[^1].\n\n[^1]: ${S1} · 2026-12-07\n`;
  const { plain } = brainExtract("brain-thing", "xyne-1.md", ticket).brain;
  assert.ok(!/acme/i.test(JSON.stringify(plain)));
  assert.equal(plain.updatedAt, "2026-12-07");
  // A task file written before the rule.
  const task = applyTaskChange("u1", null, { op: "create", task: "Fix it", state: "requested", sourceId: S1, date: "2026-09-02", note: "asked" });
  const old = brainExtract("brain-task", `${task.taskId}.md`, renderTask({ ...task, ticket: "the Acme one", due: "after Acme signs", track: "Acme pricing" })).brain;
  assert.ok(!/acme/i.test(JSON.stringify(old.plain)));
});

test("brain extract: a source is chunked, its title sealed", () => {
  const { chunks, brain } = brainExtract("brain-source", "notes.md", "# Rollout notes\n\nWe ship on Friday.\n");
  assert.ok(chunks.length >= 1);
  assert.equal(brain.plain.chunkSpans.length, chunks.length);
  assert.equal(typeof brain.sealed.title, "string");
  // No hash of the text: it would confirm a guess of what the file says.
  assert.deepEqual(Object.keys(brain.plain), ["chunkSpans"]);
});

test("brain extract: a task's text is sealed, its people and state plain", () => {
  const task = applyTaskChange("u1", null, { op: "create", task: "Fix the admit button", owner: "Mayank", for: "Shubham", state: "committed", track: "calls", sourceId: S1, date: "2026-09-02", note: "Mayank took it on" });
  const { brain } = brainExtract("brain-task", `${task.taskId}.md`, renderTask(task));
  assert.equal(brain.plain.taskId, task.taskId);
  assert.equal(brain.plain.owner, "Mayank");
  assert.equal(brain.plain.state, "committed");
  assert.equal(brain.plain.firstDate, "2026-09-02");
  assert.equal(brain.sealed.taskText, "Fix the admit button");
  assert.ok(!JSON.stringify(brain.plain).includes("admit button"));
});

test("brain extract: a page that doesn't parse is refused without quoting it", () => {
  assert.throws(() => brainExtract("brain-thing", "x.md", "no frontmatter, secret words"), (err) => !String(err.message).includes("secret"));
  assert.ok(isBrainExtractProfile("brain-task"));
  assert.ok(!isBrainExtractProfile("text"));
});

test("a row field stops at its limit, in the write tools and the file job alike", () => {
  const people = Array.from({ length: ROW_LIMITS.participants + 5 }, (_, i) => `Person ${i}`);
  const slugs = Array.from({ length: ROW_LIMITS.refs + 5 }, (_, i) => `page-${i}`);
  const big = page.replace("participants: [Asha K]", `participants: [${people.join(", ")}]`).replace("affects: [vespa]", `affects: [${slugs.join(", ")}]`);
  const { plain } = brainExtract("brain-event", "moved-to-vespa.md", big).brain;
  const fields = pageFieldsOf(parsePage("event/moved-to-vespa.md", big).page);
  for (const row of [plain, fields]) assert.deepEqual([row.participants.length, row.affects.length], [ROW_LIMITS.participants, ROW_LIMITS.refs]);
});
