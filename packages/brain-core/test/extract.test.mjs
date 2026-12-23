import { test } from "node:test";
import assert from "node:assert/strict";
import { applyTaskChange, brainExtract, packExtract, unpackExtract, generatedFor, isBrainExtractProfile, nameDigest, pageDigest, pageFieldsOf, pageNamesOf, parsePage, renderTask, ROW_LIMITS, rowFieldsOf } from "../dist/index.js";

const S1 = "s_0123456789ab";

const page = `---\nslug: moved-to-vespa\ntitle: Moved brain search to Vespa\ntype: event\nkind: decision\ndate: 2026-12-07\naffects: [vespa]\nparticipants: [Asha K]\noneLiner: The team decided to move brain search from Postgres to Vespa for speed\nidentifiers: [XYNE-1]\n---\nThe team moved brain search to [Vespa][1][^1].\n\n[1]: [[vespa|Vespa]]\n[^1]: ${S1} · 2026-12-07\n`;

test("brain extract: a page's structure is plain, its written text sealed", () => {
  const { chunks, brain } = brainExtract("brain-event", "moved-to-vespa.md", page);
  assert.deepEqual(chunks, []);
  // Its name, and the pages it points at, are digests; the name itself is sealed.
  assert.equal(brain.plain.digest, pageDigest("moved-to-vespa"));
  assert.equal(brain.sealed.slug, "moved-to-vespa");
  assert.ok(!/vespa/i.test(JSON.stringify(brain.plain)));
  assert.equal(brain.plain.type, "event");
  assert.deepEqual(brain.plain.affects, [pageDigest("vespa")]);
  // Its people are digests, whatever way a name is written; the names are sealed.
  assert.deepEqual(brain.plain.people, [nameDigest("asha-k")]);
  assert.equal(brain.plain.ownerDigest, nameDigest("Asha K"));
  assert.deepEqual([brain.sealed.owner, brain.sealed.people], ["Asha K", ["asha k"]]);
  assert.ok(!/asha/i.test(JSON.stringify(brain.plain)));
  assert.deepEqual(brain.plain.links, { 1: pageDigest("vespa") });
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
  assert.deepEqual(written, rowFieldsOf(brainExtract("brain-event", `p_${"0a".repeat(10)}.md`, page).brain.plain));
  assert.deepEqual(written.links, [pageDigest("vespa")]);
  assert.deepEqual(written.sourceIds, [S1]);
  // Its written text goes separately, sealed.
  assert.ok(!JSON.stringify(written).includes("Moved brain search") && !JSON.stringify(written).includes("Postgres"));
});

test("a page's other names are never plain; a person's are digests to match by", () => {
  const thing = (kind) => `---\nslug: falcon\ntitle: Falcon\ntype: thing\nkind: ${kind}\naliases: [Acme buyout]\noneLiner: A page about falcon with enough words to pass the rule here\n---\nText[^1].\n\n[^1]: ${S1} · 2026-12-07\n`;
  const project = brainExtract("brain-thing", "falcon.md", thing("project")).brain;
  assert.ok(!JSON.stringify(project.plain).includes("Acme"));
  assert.ok(!JSON.stringify(pageFieldsOf(parsePage("thing/falcon.md", thing("project")).page)).includes("Acme"));
  assert.deepEqual(project.sealed.aliases, ["Acme buyout"]);
  assert.deepEqual(project.plain.people, []);
  const person = brainExtract("brain-thing", "falcon.md", thing("person")).brain;
  assert.deepEqual(person.plain.people, [nameDigest("falcon"), nameDigest("Acme buyout")]);
  assert.ok(!JSON.stringify(person.plain).includes("Acme"));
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
  assert.deepEqual([plain.affects, plain.people, plain.ownerDigest], [[pageDigest("vespa")], [nameDigest("Asha K")], nameDigest("Asha K")]);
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
  assert.deepEqual([brain.plain.ownerDigest, brain.plain.forDigest], [nameDigest("Mayank"), nameDigest("shubham")]);
  assert.deepEqual([brain.sealed.owner, brain.sealed.for, brain.sealed.ownerName], ["Mayank", "Shubham", "mayank"]);
  assert.ok(!/mayank|shubham/i.test(JSON.stringify(brain.plain)));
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
  const parsed = parsePage("event/moved-to-vespa.md", big).page;
  for (const row of [plain, pageFieldsOf(parsed)]) assert.equal(row.affects.length, ROW_LIMITS.refs);
  assert.deepEqual([plain.people.length, pageNamesOf(parsed).people.length], [ROW_LIMITS.participants, ROW_LIMITS.participants]);
});

test("a person named twice is one, and a name with no letter in it is none", () => {
  const twice = page.replace("participants: [Asha K]", 'participants: [Asha K, "asha-k", "ASHA K", "--", Ravi]');
  assert.deepEqual(pageNamesOf(parsePage("event/moved-to-vespa.md", twice).page), { people: ["Asha K", "Ravi"], owner: "Asha K" });
  assert.equal(nameDigest("--"), "");
});

test("sections built from keys and sealed names are the ones built from names", () => {
  const pageOf = (over) => ({ slug: "", title: "", type: "thing", kind: "track", aliases: [], oneLiner: "", identifiers: [], status: "", updatedAt: "2026-12-07", partOf: "", owner: "", url: "", date: "", affects: [], participants: [], causedBy: [], supersedes: [], state: "", body: "", prose: "", links: {}, footnotes: {}, sourceIds: [], path: "", contentHash: "", ...over });
  const taskOf = (taskId, owner, forWhom) => ({ taskId, task: `Do ${taskId}`, owner, for: forWhom, due: "", state: "committed", track: "", ticket: "", createdFrom: S1, updatedAt: "2026-12-07", history: [{ date: "2026-12-07", state: "committed", note: "", sourceId: S1 }] });
  const me = { name: "Ravi P", aliases: [] };
  const pages = [
    pageOf({ slug: "prod", kind: "product", title: "Prod" }),
    pageOf({ slug: "sync", partOf: "prod", title: "Sync", owner: "Meera" }),
    pageOf({ slug: "pay", partOf: "prod", title: "Pay" }),
    pageOf({ slug: "asha-k", kind: "person", title: "Asha K", aliases: ["Ash"] }),
    pageOf({ slug: "sync-up", type: "event", kind: "meeting", title: "Sync-up", date: "2026-12-05", affects: ["sync"], participants: ["Ash", "ravi p"] }),
    pageOf({ slug: "pay-cut", type: "event", kind: "change", title: "Pay cut over", date: "2026-12-06", affects: ["pay"], participants: ["Meera", "Asha K"] }),
  ];
  const tasks = [taskOf("t_1", "Asha K", "Ravi P"), taskOf("t_2", "ravi p", "ASH"), taskOf("t_3", "Ash", ""), taskOf("t_4", "Someone Else", "")];
  const build = (list, taskList, ctx) => {
    const bySlug = new Map(list.map((p) => [p.slug, p]));
    return ["prod", "asha-k"].map((slug) => generatedFor(bySlug.get(slug), bySlug, "2026-12-22", { tasks: taskList, ...ctx }));
  };
  // As the backend has them: keys to match by, the shown name beside its key.
  const keyed = pages.map((p) => {
    const { people, owner } = pageNamesOf(p);
    const keys = people.map(nameDigest);
    const own = p.kind === "person" ? [nameDigest(p.slug), ...keys] : [];
    return { ...p, aliases: own, participants: p.type === "event" ? keys : [], owner, ...(owner ? { ownerKey: nameDigest(owner) } : {}) };
  });
  const keyedTasks = tasks.map((task) => ({ ...task, ownerKey: nameDigest(task.owner), forKey: nameDigest(task.for) }));
  const people = new Map(keyed.filter((p) => p.kind === "person").flatMap((p) => p.aliases.map((key) => [key, p])));
  const byName = build(pages, tasks, { owner: me });
  const byKey = build(keyed, keyedTasks, { owner: { ...me, aliases: [nameDigest(me.name)] }, personOf: (key) => people.get(key) });
  assert.match(byName[1], /Meetings with Ravi P[\s\S]*Open between you and Ravi P[\s\S]*Do t_1[\s\S]*Do t_2[\s\S]*Do t_3/);
  assert.match(byName[0], /\| Meera \|/);
  assert.ok(!byName[1].includes("Do t_4"));
  assert.deepEqual(byKey, byName);
});

test("a stored page's file is named by its id: its name comes from inside the file", () => {
  const problems = (fileName) => brainExtract("brain-event", fileName, page).brain.plain.problems;
  const stored = `p_${"0a".repeat(10)}.md`;
  assert.equal(brainExtract("brain-event", stored, page).brain.sealed.slug, "moved-to-vespa");
  assert.equal(problems(stored), problems("moved-to-vespa.md"));
  // Any other name must be the slug.
  assert.equal(problems("another-name.md"), problems("moved-to-vespa.md") + 1);
});

test("a task's track is a digest", () => {
  const task = applyTaskChange("u1", null, { op: "create", task: "Fix it", state: "requested", track: "asha-pricing", sourceId: S1, date: "2026-09-02", note: "asked" });
  const { plain } = brainExtract("brain-task", `${task.taskId}.md`, renderTask(task)).brain;
  assert.equal(plain.track, pageDigest("asha-pricing"));
  assert.ok(!/asha/i.test(JSON.stringify(plain)));
});

const task = () => applyTaskChange("u1", null, { op: "create", task: "Fix the Acme login", owner: "Asha K", for: "Ravi", state: "committed", track: "acme-deal", ticket: "XYNE-1", sourceId: S1, date: "2026-09-02", note: "Asha took it on" });
const samples = () => [
  ["brain-event", "moved-to-vespa.md", page],
  ["brain-thing", "asha-k.md", `---\nslug: asha-k\ntitle: Asha K\ntype: thing\nkind: person\naliases: [Ash]\npartOf: acme-deal\noneLiner: Asha runs the Acme deal and everything about it here\n---\nAsha runs [Acme][1][^1].\n\n[1]: [[acme-deal|Acme deal]]\n[^1]: ${S1} · 2026-12-07\n`],
  ["brain-task", "t.md", renderTask(task())],
  ["brain-source", "acme-notes.md", "# Acme notes\n\nAsha said the deal closes on Friday.\n"],
];

test("an answer has all its text in chunks, and nothing of the file's words beside them", () => {
  for (const [profile, fileName, text] of samples()) {
    const extract = brainExtract(profile, fileName, text);
    const answer = JSON.parse(JSON.stringify(packExtract(profile, extract)));
    assert.ok(!/asha|acme|ravi|vespa|postgres|friday|login/i.test(JSON.stringify(answer.brain)), profile);
    assert.ok(answer.chunks.length > 0, profile);
    // As it comes back: only chunks changed, each field gets its own text again.
    const { chunks, plain, sealed } = unpackExtract({ ...answer, chunks: answer.chunks.map((chunk) => `<${chunk}>`) });
    const lock = (value) => (Array.isArray(value) ? value.map((v) => `<${v}>`) : `<${value}>`);
    assert.deepEqual(chunks, extract.chunks.map((chunk) => `<${chunk}>`));
    assert.deepEqual(plain, extract.brain.plain);
    assert.deepEqual(sealed, Object.fromEntries(Object.entries(extract.brain.sealed).filter(([, value]) => value !== null).map(([name, value]) => [name, lock(value)])));
  }
});

test("a readable half with anything but ids, digests, dates and fixed words is refused, never quoted", () => {
  const D = pageDigest("x");
  const bad = {
    "brain-thing": [{ digest: "asha-k" }, { type: "Asha" }, { kind: "asha" }, { date: "when Asha says" }, { partOf: "acme-deal" }, { affects: [D, "acme-deal"] }, { people: ["Asha K"] }, { ownerDigest: "Asha K" }, { links: { 1: "acme-deal" } }, { links: { asha: D } }, { links: null }, { state: "blocked on Acme" }, { status: "asha" }, { updatedAt: "Asha" }, { footnotes: [{ sourceId: S1, span: "", date: "2026-12-07", note: "Asha" }] }, { footnotes: [{ sourceId: S1, span: "Acme", date: "2026-12-07" }] }, { sourceIds: ["asha"] }, { problems: "Asha" }, { people: Array(ROW_LIMITS.participants + 1).fill(D) }, { slug: "asha-k" }, { asha: 1 }, { kind: undefined }],
    "brain-task": [{ taskId: "asha" }, { ownerDigest: "Asha K" }, { forDigest: "Ravi" }, { due: "after Acme signs" }, { state: "asha" }, { track: "acme-deal" }, { ticket: "the Acme one" }, { createdFrom: "asha" }, { sourceIds: ["asha"] }, { owner: "Asha K" }],
    "brain-source": [{ chunkSpans: ["Asha"] }, { contentHash: D }],
  };
  for (const [profile, fileName, text] of samples()) {
    for (const over of bad[profile] ?? []) {
      const extract = brainExtract(profile, fileName, text);
      extract.brain.plain = { ...extract.brain.plain, ...over };
      assert.throws(() => packExtract(profile, extract), (err) => /is refused/.test(err.message) && !/asha|acme|ravi/i.test(err.message), `${profile} ${JSON.stringify(over)}`);
    }
  }
  // One kind of file's answer never passes for another's.
  assert.throws(() => packExtract("brain-task", brainExtract("brain-event", "moved-to-vespa.md", page)), /is refused/);
});
