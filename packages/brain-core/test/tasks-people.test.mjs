import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addPersonNote, applyTaskChange, generatedFor, newPersonPage, parsePage, parsePersonPage, parseTask,
  personSlug, renderPersonPage, renderTask, taskIdFor,
} from "../dist/index.js";

const S1 = "s_0123456789ab";
const S2 = "s_aaaaaaaaaaaa";

test("tasks: create, update, and the state comes from the latest-dated line", () => {
  const created = applyTaskChange("u1", null, {
    op: "create", task: "Fix the admit button", owner: "Mayank", for: "Shubham", state: "committed",
    track: "calls", sourceId: S2, date: "2026-09-02", note: "Mayank took it on",
  });
  assert.equal(created.taskId, taskIdFor("u1", S2, "Fix the admit button"));
  // An older source, built later, doesn't change the current state.
  const older = applyTaskChange("u1", created, { op: "update", state: "requested", sourceId: S1, date: "2026-08-26", note: "Shubham asked for it" });
  assert.equal(older.state, "committed");
  assert.equal(older.history[0].date, "2026-08-26");
  // The file round-trips; the same change again doesn't add a line.
  const again = applyTaskChange("u1", parseTask(renderTask(older)), { op: "update", state: "requested", sourceId: S1, date: "2026-08-26", note: "Shubham asked for it" });
  assert.equal(again.history.length, 2);
  assert.throws(() => applyTaskChange("u1", null, { op: "update", state: "done", sourceId: S1, date: "2026-08-26", note: "x" }), /doesn't exist/);
});

test("tasks: Open work on the track, closed tasks in its Timeline, quiet ones apart, none on products", () => {
  const track = parsePage("thing/calls.md", `---\nslug: calls\ntitle: Calls\ntype: thing\nkind: track\npartOf: spaces\noneLiner: The calls track of Spaces covering calling, admit and recordings here\n---\nCalls[^1].\n\n[^1]: ${S1} · 2026-12-01\n`).page;
  const product = parsePage("thing/spaces.md", `---\nslug: spaces\ntitle: Spaces\ntype: thing\nkind: product\noneLiner: Spaces is the team app with channels, calls, canvases and tickets here\n---\nSpaces[^1].\n\n[^1]: ${S1} · 2026-12-01\n`).page;
  const task = (state, date, text) => applyTaskChange("u1", null, { op: "create", task: text, owner: "Mayank", for: "Nasim Sheikh", state, track: "calls", sourceId: S1, date, note: "n" });
  const tasks = [task("committed", "2026-12-10", "Fresh task"), task("committed", "2026-10-01", "Quiet task"), task("done", "2026-12-12", "Closed task")];
  const pages = new Map([[track.slug, track], [product.slug, product]]);
  const out = generatedFor(track, pages, "2026-12-16", { tasks });
  assert.match(out, /## Open work — as of 2026-12-16[\s\S]*Fresh task/);
  assert.match(out, /## Not mentioned for 30\+ days[\s\S]*Quiet task/);
  assert.match(out, /## Timeline[\s\S]*task done: Closed task/);
  assert.doesNotMatch(generatedFor(product, pages, "2026-12-16", { tasks }), /Open work/);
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
