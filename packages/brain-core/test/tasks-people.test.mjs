import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addPersonNote, applyTaskChange, generatedFor, newPersonPage, parsePage, parsePersonPage, parseTask,
  personSlug, renderPersonPage, renderTask,
} from "../dist/index.js";

/** Any id, the same for the same text. */
const idOf = (text) => `t_${Buffer.from(text).toString("hex").padEnd(12, "0").slice(-12)}`;
const S1 = "s_0123456789ab";
const S2 = "s_aaaaaaaaaaaa";
const T1 = "t_0123456789ab";

test("tasks: create, update, and the state comes from the latest-dated line", () => {
  const created = applyTaskChange(T1, null, {
    op: "create", task: "Fix the admit button", owner: "Mayank", for: "Shubham", state: "committed",
    track: "calls", sourceId: S2, date: "2026-09-02", note: "Mayank took it on",
  });
  assert.equal(created.taskId, T1);
  // An older source, built later, doesn't change the current state.
  const older = applyTaskChange(T1, created, { op: "update", state: "requested", sourceId: S1, date: "2026-08-26", note: "Shubham asked for it" });
  assert.equal(older.state, "committed");
  assert.equal(older.history[0].date, "2026-08-26");
  // The file round-trips; the same change again doesn't add a line.
  const again = applyTaskChange(T1, parseTask(renderTask(older)), { op: "update", state: "requested", sourceId: S1, date: "2026-08-26", note: "Shubham asked for it" });
  assert.equal(again.history.length, 2);
  assert.throws(() => applyTaskChange(T1, null, { op: "update", state: "done", sourceId: S1, date: "2026-08-26", note: "x" }), /doesn't exist/);
});

test("tasks: Open work on the track, closed tasks in its Timeline, quiet ones apart, none on products", () => {
  const track = parsePage("thing/calls.md", `---\nslug: calls\ntitle: Calls\ntype: thing\nkind: track\npartOf: spaces\noneLiner: The calls track of Spaces covering calling, admit and recordings here\n---\nCalls[^1].\n\n[^1]: ${S1} · 2026-12-01\n`).page;
  const product = parsePage("thing/spaces.md", `---\nslug: spaces\ntitle: Spaces\ntype: thing\nkind: product\noneLiner: Spaces is the team app with channels, calls, canvases and tickets here\n---\nSpaces[^1].\n\n[^1]: ${S1} · 2026-12-01\n`).page;
  const task = (state, date, text) => applyTaskChange(idOf(text), null, { op: "create", task: text, owner: "Mayank", for: "Nasim Sheikh", state, track: "calls", sourceId: S1, date, note: "n" });
  const tasks = [task("committed", "2026-12-10", "Fresh task"), task("committed", "2026-10-01", "Quiet task"), task("done", "2026-12-12", "Closed task")];
  const pages = new Map([[track.slug, track], [product.slug, product]]);
  const out = generatedFor(track, pages, "2026-12-16", { tasks });
  assert.match(out, /## Open work — as of 2026-12-16[\s\S]*Fresh task/);
  assert.match(out, /## Not mentioned for 30\+ days[\s\S]*Quiet task/);
  assert.match(out, /## Timeline[\s\S]*task done: Closed task/);
  assert.doesNotMatch(generatedFor(product, pages, "2026-12-16", { tasks }), /Open work/);
});

test("person pages: Open tasks has all they have to do, once, soonest first, at most 25", () => {
  const track = parsePage("thing/calls.md", `---\nslug: calls\ntitle: Calls\ntype: thing\nkind: track\noneLiner: The calls track of Spaces covering calling, admit and recordings here\n---\nCalls[^1].\n\n[^1]: ${S1} · 2026-12-01\n`).page;
  const person = (name) => parsePage(`thing/${personSlug(name)}.md`, renderPersonPage(addPersonNote(newPersonPage(name, "2026-12-16"), { date: "2026-12-10", type: "does", text: "Works on calls", sourceId: S1 }))).page;
  const [shivral, samit, owner] = ["Shivral Somani", "Samit Barai", "Nasim Sheikh"].map(person);
  const task = (text, to, extra = {}) => applyTaskChange(idOf(text), null, { op: "create", task: text, owner: "Shivral Somani", for: to, state: "committed", track: "calls", sourceId: S1, date: "2026-12-10", note: "n", ...extra });
  const tasks = [
    task("Later task", "Samit Barai", { due: "2026-12-27" }),
    task("Late task", null, { due: "2026-12-12" }),
    task("Quiet task", null, { date: "2026-10-01" }),
    task("For the owner", "Nasim Sheikh"),
    task("Closed task", "Samit Barai", { state: "done" }),
  ];
  const pages = new Map([track, shivral, samit, owner].map((p) => [p.slug, p]));
  const show = (page, list = tasks) => generatedFor(page, pages, "2026-12-16", { tasks: list, owner: { name: "Nasim Sheikh", aliases: [] } });

  const section = show(shivral).split("## Open tasks")[1];
  assert.ok(section.indexOf("Late task") < section.indexOf("Later task") && section.indexOf("Later task") < section.indexOf("Quiet task"));
  assert.match(section, /Late task .*overdue/);
  assert.match(section, /Later task \| Samit Barai \| \[\[calls/);
  assert.match(section, /Quiet task .*last mentioned 2026-10-01/);
  // One between them and the owner is only in its own section; closed ones and others' are in neither.
  assert.doesNotMatch(section, /For the owner|Closed task/);
  assert.match(show(shivral).split("## Open tasks")[0], /Open between you[\s\S]*For the owner/);
  assert.doesNotMatch(show(samit), /## Open tasks/);
  // The owner's own page lists what they have to do.
  assert.match(show(owner, [task("Mine", "Samit Barai", { owner: "Nasim Sheikh" })]), /## Open tasks[\s\S]*Mine/);

  const many = show(shivral, Array.from({ length: 40 }, (_, i) => task(`Task number ${i}`, null)));
  assert.equal(many.match(/^\| Task number/gm).length, 25);
  assert.match(many, /15 more open tasks/);
});

test("person pages: notes round-trip, are kept with the prose, and pass the page rules", () => {
  let page = newPersonPage("Nikunj Gupta", "2026-12-16");
  assert.equal(page.slug, personSlug("Nikunj Gupta"));
  page = addPersonNote(page, { date: "2026-11-27", type: "position", text: "Preferred the release workflow", sourceId: S1 });
  page = addPersonNote(page, { date: "2026-11-27", type: "position", text: "Preferred the release workflow", sourceId: S1 });
  page = addPersonNote(page, { date: "2026-10-14", type: "does", text: "Ran a pre-prod deploy", sourceId: S2 });
  page = { ...page, prose: `Nikunj Gupta works on releases.[^1]\n\n[^1]: ${S2} · 2026-10-14` };
  const text = renderPersonPage(page);
  const parsed = parsePage("thing/nikunj-gupta.md", text);
  assert.deepEqual(parsed.errors, []);
  const back = parsePersonPage({ slug: "nikunj-gupta", title: "Nikunj Gupta", oneLiner: page.oneLiner }, parsed.page.body);
  assert.equal(back.notes.length, 2);
  assert.match(back.prose, /works on releases/);
});

test("long lists: 50 rows and how many more; at least that many when older events were not read", () => {
  const page = (slug, more = {}) => ({ slug, title: slug, type: "thing", kind: "track", aliases: [], oneLiner: "", identifiers: [], status: "", updatedAt: "", partOf: "", owner: "", url: "", date: "", affects: [], participants: [], causedBy: [], supersedes: [], state: "", body: "", prose: "", links: {}, footnotes: {}, sourceIds: [], path: "", contentHash: "", ...more });
  const day = (i) => `2026-0${1 + (i % 9)}-${String(1 + (i % 28)).padStart(2, "0")}`;
  const events = Array.from({ length: 230 }, (_, i) => page(`e-${i}`, { type: "event", kind: "decision", date: day(i), affects: ["track-1"] }));
  const tracks = Array.from({ length: 60 }, (_, i) => page(`track-${i}`, { partOf: "prod", updatedAt: day(i) }));
  const product = page("prod", { kind: "product" });
  const pages = new Map([product, ...tracks, ...events].map((p) => [p.slug, p]));
  assert.match(generatedFor(pages.get("track-1"), pages, "2026-12-16"), /… 180 older events \(back to 2026-01-/);
  assert.match(generatedFor(pages.get("track-1"), pages, "2026-12-16", { cut: true }), /… more than 180 older events —/);
  const out = generatedFor(product, pages, "2026-12-16");
  assert.equal(out.match(/^\| \[\[track-/gm).length, 50);
  assert.match(out, /… 10 more tracks/);
});

test("older events that were not read are said to exist, however short the list left is", () => {
  const page = (slug, more = {}) => ({ slug, title: slug, type: "event", kind: "meeting", aliases: [], oneLiner: "", identifiers: [], status: "", updatedAt: "", partOf: "", owner: "", url: "", date: "2026-12-01", affects: [], participants: ["Asha K", "Ravi"], causedBy: [], supersedes: [], state: "", body: "", prose: "", links: {}, footnotes: {}, sourceIds: [], path: "", contentHash: "", ...more });
  const asha = page("asha-k", { title: "Asha K", type: "thing", kind: "person", date: "", participants: [] });
  // 40 meetings with the owner and 3 other events: all that is left of a much longer list.
  const meetings = Array.from({ length: 40 }, (_, i) => page(`m-${i}`));
  const others = Array.from({ length: 3 }, (_, i) => page(`d-${i}`, { kind: "decision" }));
  const pages = new Map([asha, ...meetings, ...others].map((p) => [p.slug, p]));
  const owner = { name: "Ravi", aliases: [] };
  const cut = generatedFor(asha, pages, "2026-12-16", { owner, cut: true });
  assert.match(cut, /- … older events are not listed — search/);
  assert.match(cut, /- … more than 10 earlier meetings — search/);
  assert.ok(!cut.includes("0+"));
  const whole = generatedFor(asha, pages, "2026-12-16", { owner });
  assert.match(whole, /- … 10 earlier meetings \(back to 2026-12-01\)/);
  assert.ok(!whole.includes("not listed"));
});

test("a page has nothing from outside the brain: no image, HTML or link out; code is left alone", () => {
  const page = (body) => parsePage("thing/vespa.md", `---\nslug: vespa\ntitle: Vespa\ntype: thing\nkind: tool\noneLiner: Vespa is the search engine behind Spaces search and the index here\n---\n${body}[^1]\n\n[^1]: ${S1} · 2026-12-07\n`).errors;
  for (const body of ["Seen ![x](https://evil.example/?q=1)", "Seen ![x][2]", "Seen <img src=https://evil.example>", "Seen <b>bold</b>", "See [Vespa](https://evil.example)", "See <https://evil.example>", "x\n\n[2]: https://evil.example\n\ny"]) {
    assert.equal(page(body).filter((e) => /images|HTML|pages of the brain only/.test(e)).length > 0, true, body);
  }
  assert.deepEqual(page("Runs `<img src=x>` and `[a](https://b)` at 3 < 4\n```html\n<img src=x>\n```\nEnd"), []);
  assert.deepEqual(page("```mermaid\nflowchart TD\n  A[Search] --> B[Vespa]\n```\nEnd"), []);
  // Not code to a Markdown viewer, though it has backticks around it.
  const image = "![x](https://evil.example)";
  for (const body of ["\\` " + image + " \\`", "` " + image + " ``", "a `\n` " + image + " `", "```\n```js\n```\n" + image + "\n", "- a\n  ```\n" + image + "\n", "[a](\nhttps://evil.example)", "```mermaid\nflowchart TD\n  A@{ img: \"https://evil.example/a.png\" }\n```\n", "See [it]\n\n- [it]: https://evil.example\n", "<img\nsrc=x>"]) {
    assert.notDeepEqual(page(body), [], body);
  }
});

test("the header, link titles, tasks and generated sections have nothing from outside either", () => {
  const image = "![x](https://evil.example)";
  const page = (header, body = "") => parsePage("thing/vespa.md", `---\nslug: vespa\ntype: thing\nkind: tool\n${header}\n---\nText[^1]${body}\n\n[^1]: ${S1} · 2026-12-07\n`).errors;
  const line = "Vespa is the search engine behind Spaces search and the index here";
  assert.deepEqual(page(`title: Vespa\noneLiner: ${line}\naliases: [the engine]`), []);
  for (const header of [`title: Vespa ${image}\noneLiner: ${line}`, `title: Vespa\noneLiner: ${line} ${image}`, `title: Vespa\noneLiner: ${line}\naliases: ["${image}"]`]) {
    assert.match(page(header).join(), /no images/, header);
  }
  assert.match(page(`title: Vespa\noneLiner: ${line}`, " in [it][1]\n\n[1]: [[vespa|<b>x</b>]]").join(), /no HTML/);
  assert.match(page(`title: Vespa\noneLiner: ${line}`, `\n\n<!-- generated: do not edit -->\n${image}\n<!-- /generated -->`).join(), /generated sections/);
  const change = { op: "create", task: "Fix it", state: "requested", sourceId: S1, date: "2026-09-02", note: "asked" };
  assert.throws(() => applyTaskChange("t_0123456789ab", null, { ...change, task: `Fix ${image}` }), /no images/);
  assert.throws(() => applyTaskChange("t_0123456789ab", null, { ...change, note: "see [this](https://evil.example)" }), /pages of the brain only/);
});

test("only real days are dates", () => {
  const days = (date, note) => parsePage("event/x.md", `---\nslug: ${date}-x\ntitle: Moved it\ntype: event\nkind: decision\ndate: ${date}\naffects: [vespa]\noneLiner: The team moved search from one engine to another one\n---\nMoved[^1].\n\n[^1]: ${S1} · ${note}\n`).errors.filter((e) => /real day|no real/.test(e)).length;
  assert.deepEqual([days("2026-12-07", "2026-12-07"), days("2026-02-30", "2026-12-07"), days("2026-12-07", "9005-99-99")], [0, 1, 1]);
});

test("a task's ticket is a key and its track a slug", () => {
  const change = { op: "create", task: "Fix it", state: "requested", sourceId: S1, date: "2026-09-02", note: "asked" };
  assert.throws(() => applyTaskChange(T1, null, { ...change, ticket: "the Acme pricing one" }), /ticket must be/);
  assert.throws(() => applyTaskChange(T1, null, { ...change, track: "Acme pricing" }), /track must be/);
  assert.equal(applyTaskChange(T1, null, { ...change, ticket: "XYNE-17198", track: "calls" }).ticket, "XYNE-17198");
});
