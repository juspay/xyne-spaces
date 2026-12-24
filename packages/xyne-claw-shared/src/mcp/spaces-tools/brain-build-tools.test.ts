import { pageDigest } from "@xyne/brain-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
const answers: Record<string, unknown> = {};
const files: Record<string, { id: string; type: string; version: number; markdown: string }> = {};
vi.mock("./brain-tools.js", async (original) => ({
  ...(({ fileText, pageRef }) => ({ fileText, pageRef }))(await original<typeof import("./brain-tools.js")>()),
  brainFetch: async (path: string, body: Record<string, unknown>) => {
    calls.push({ path, body });
    return answers[path];
  },
  // The saved files, by id (null: there is none).
  brainFile: async (id: string) => files[id] ?? null,
}));
vi.mock("../xyne-spaces-client.js", () => ({ spacesFetch: vi.fn() }));

import { spacesBrainCheckPages, spacesBrainFinishBuild, spacesBrainItemDone, spacesBrainStartBuild, spacesBrainWritePage } from "./brain-build-tools.js";
import { spacesBrainNotePerson, spacesBrainNoteTask } from "./brain-people-task-tools.js";

const ctx = { userId: "u1" } as never;
/** The text a write sent as its file. */
const sentText = (body: Record<string, unknown>) => Buffer.from(String(body["file"]), "base64").toString("utf8");
const S1 = "s_0123456789ab";
const T1 = "t_0123456789ab";
const event = `---\nslug: 2026-12-07-moved-to-vespa\ntitle: Moved brain search to Vespa\ntype: event\nkind: decision\ndate: 2026-12-07\naffects: [vespa]\nparticipants: [Asha K]\noneLiner: The team decided to move brain search from Postgres to Vespa for speed\nupdatedAt: 2026-12-07\n---\nThe team moved brain search to [Vespa][1][^1].\n\n[1]: [[vespa|Vespa]]\n[^1]: ${S1} · 2026-12-07\n`;

describe("writing a page or a task sends its row fields with it", () => {
  beforeEach(() => {
    calls.length = 0;
    answers["/tasks/id"] = { taskId: T1 };
    for (const id of Object.keys(files)) delete files[id];
    answers["/page"] = { pageId: "p_1", version: 1 };
  });

  it("spaces-brain-write-page: links are digests and dates plain; its name, title and one-liner apart (they are sealed)", async () => {
    answers["/pages/versions"] = { pages: [{ page: pageDigest("vespa"), type: "thing", version: 1 }] };
    const out = await spacesBrainWritePage.handler({ slug: "2026-12-07-moved-to-vespa", type: "event", markdown: event }, ctx);
    expect(out.isError).toBeFalsy();
    const body = calls.find((c) => c.path === "/page")!.body;
    expect(body).toMatchObject({
      page: pageDigest("2026-12-07-moved-to-vespa"),
      slug: "2026-12-07-moved-to-vespa",
      title: "Moved brain search to Vespa",
      fields: { kind: "decision", date: "2026-12-07", affects: [pageDigest("vespa")], links: [pageDigest("vespa")], sourceIds: [S1] },
      people: "Asha K",
      owner: "Asha K",
    });
    expect(body["oneLiner"]).toMatch(/Postgres to Vespa/);
    expect(sentText(body)).toBe(event);
    expect(JSON.stringify(body["fields"])).not.toMatch(/Moved|Postgres|Asha|vespa/i);
    // Asking which pages exist names none of them either.
    expect(JSON.stringify(calls.find((c) => c.path === "/pages/versions")!.body)).not.toMatch(/vespa/);
  });

  it("spaces-brain-note-person: the person page's row goes with it too", async () => {
    answers["/pages/versions"] = { pages: [] };
    const out = await spacesBrainNotePerson.handler({ name: "Asha K", type: "does", text: "Runs the Vespa cluster.", sourceId: S1, date: "2026-12-07" }, ctx);
    expect(out.isError).toBeFalsy();
    expect(calls.find((c) => c.path === "/page")!.body).toMatchObject({ page: pageDigest("asha-k"), slug: "asha-k", people: "asha-k", type: "thing", title: "Asha K", fields: { kind: "person", sourceIds: [S1] } });
  });

  it("spaces-brain-note-task: owner, due and track plain, the task's text apart (it is sealed)", async () => {
    answers["/task"] = { version: 1 };
    answers["/pages/versions"] = { pages: [{ page: pageDigest("vespa"), type: "thing", version: 1 }] };
    const out = await spacesBrainNoteTask.handler(
      { op: "create", task: "Wire the compaction alert", owner: "Asha K", for: "Ravi", due: "2026-12-27", state: "committed", track: "vespa", sourceId: S1, date: "2026-12-07", note: "Asha agreed to wire it" },
      ctx,
    );
    expect(out.isError).toBeFalsy();
    const body = calls.find((c) => c.path === "/task")!.body;
    expect(body).toMatchObject({ taskText: "Wire the compaction alert", owner: "Asha K", for: "Ravi", fields: { due: "2026-12-27", state: "committed", track: pageDigest("vespa"), firstSourceId: S1, sourceIds: [S1] } });
    expect(JSON.stringify(body["fields"])).not.toMatch(/Wire|agreed|Asha|Ravi/);
    // Its id is the backend's, asked for without the text.
    expect(body["taskId"]).toBe(T1);
    expect(JSON.stringify(calls.find((c) => c.path === "/tasks/id")!.body)).not.toMatch(/Wire|compaction/);
  });

  it("spaces-brain-note-task: the track must be a thing page that exists; its docId is turned into its slug", async () => {
    answers["/task"] = { version: 1 };
    answers["/pages/versions"] = { pages: [] };
    const change = { op: "create", task: "Wire the alert", state: "committed", sourceId: S1, date: "2026-12-07", note: "Asha agreed" };
    const missing = await spacesBrainNoteTask.handler({ ...change, track: "no-such-page" }, ctx);
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toContain('there is no page "no-such-page"');
    expect((await spacesBrainNoteTask.handler({ ...change, track: "Some words" }, ctx)).isError).toBe(true);
    files["p_event"] = { id: "2026-12-07-sync", type: "event", version: 1, markdown: "" };
    expect((await spacesBrainNoteTask.handler({ ...change, track: "p_event" }, ctx)).content[0]!.text).toContain("not a thing page");
    expect(calls.some((c) => c.path === "/task")).toBe(false);

    files["p_vespa"] = { id: "vespa", type: "thing", version: 1, markdown: "" };
    expect((await spacesBrainNoteTask.handler({ ...change, track: "p_vespa" }, ctx)).isError).toBeFalsy();
    expect(calls.find((c) => c.path === "/task")!.body).toMatchObject({ fields: { track: pageDigest("vespa") } });
  });
});

describe("changing a page, person or task starts from its saved file, at the version it was read", () => {
  const slug = "2026-12-07-moved-to-vespa";
  const write = (version?: number) => spacesBrainWritePage.handler({ slug, type: "event", markdown: event, ...(version ? { version } : {}) }, ctx);
  const saved = () => calls.filter((c) => c.path === "/page" || c.path === "/task");
  beforeEach(() => {
    calls.length = 0;
    answers["/tasks/id"] = { taskId: T1 };
    for (const id of Object.keys(files)) delete files[id];
    answers["/page"] = { version: 6 };
    answers["/task"] = { version: 3 };
    answers["/pages/versions"] = { pages: [{ page: pageDigest("vespa"), type: "thing", version: 1 }, { page: pageDigest(slug), type: "event", version: 5 }] };
  });

  it("replaces a page only with the version it was opened at", async () => {
    // Not opened (its text came from search, say): refused, without giving the version away.
    const blind = await write();
    expect(blind.isError).toBe(true);
    expect(blind.content[0]!.text).toMatch(/edit: true/);
    expect(blind.content[0]!.text).not.toMatch(/\b5\b/);
    // Opened before someone else's change: refused.
    expect((await write(4)).isError).toBe(true);
    expect(saved()).toHaveLength(0);
    // Opened at the current version.
    expect((await write(5)).isError).toBeFalsy();
    expect(saved()[0]!.body).toMatchObject({ slug, baseVersion: 5 });
  });

  it("leaves a page its owner checked alone, and never marks one checked itself", async () => {
    files[slug] = { id: slug, type: "event", version: 5, markdown: event.replace("kind: decision", "kind: decision\nstatus: validated") };
    expect((await write(5)).content[0]!.text).toMatch(/checked by the brain's owner/);
    const own = await spacesBrainWritePage.handler({ slug, type: "event", markdown: files[slug]!.markdown, version: 5 }, ctx);
    expect(own.content[0]!.text).toMatch(/owner's to set/);
    expect(saved()).toHaveLength(0);
  });

  it("a person's note is added to the page as saved, keeping the notes already there", async () => {
    const note = (text: string, date: string) => spacesBrainNotePerson.handler({ name: "Asha K", type: "does", text, sourceId: S1, date }, ctx);
    await note("Runs the Vespa cluster.", "2026-12-07");
    files["asha-k"] = { id: "asha-k", type: "thing", version: 6, markdown: sentText(saved()[0]!.body) };
    await note("Reviews the rollout.", "2026-12-08");
    expect(saved()[1]!.body).toMatchObject({ slug: "asha-k", baseVersion: 6 });
    expect(sentText(saved()[1]!.body)).toMatch(/Reviews the rollout[\s\S]*Runs the Vespa cluster/);
  });

  it("a task is updated from its saved file, keeping its history", async () => {
    const change = { task: "Wire the alert", owner: "Asha K", track: "vespa", sourceId: S1 };
    await spacesBrainNoteTask.handler({ op: "create", ...change, state: "committed", date: "2026-12-07", note: "Asha took it on" }, ctx);
    const taskId = String(saved()[0]!.body["taskId"]);
    files[taskId] = { id: taskId, type: "task", version: 2, markdown: sentText(saved()[0]!.body) };
    await spacesBrainNoteTask.handler({ op: "update", taskId, state: "done", sourceId: "s_aaaaaaaaaaaa", date: "2026-12-09", note: "Alert is live" }, ctx);
    expect(saved()[1]!.body).toMatchObject({ taskId, baseVersion: 2, fields: { state: "done" } });
    expect(sentText(saved()[1]!.body)).toMatch(/Asha took it on[\s\S]*Alert is live/);
  });
});

describe("the agent sees page names, which the backend keeps sealed", () => {
  const [falcon, search, gone] = ["1", "2", "3"].map((n) => `p_${n.repeat(20)}`) as [string, string, string];
  beforeEach(() => {
    calls.length = 0;
    answers["/tasks/id"] = { taskId: T1 };
    for (const id of Object.keys(files)) delete files[id];
  });

  it("the products and tracks a build starts with", async () => {
    answers["/build/claim"] = {
      busy: false, runId: "r", items: [{ id: "i", kind: "file", sourceId: S1, callId: null }],
      containers: [{ page: search, slug: "falcon-search", kind: "track", partOf: falcon }, { page: falcon, slug: "falcon", kind: "product", partOf: null }],
    };
    const text = (await spacesBrainStartBuild.handler({}, ctx)).content[0]!.text;
    expect(text).toContain("- falcon (product)\n- falcon-search (track, part of falcon)");
    expect(text).not.toContain("p_");
  });

  it("the pages with problems, and what they name that is no page", async () => {
    answers["/pages/check"] = { problems: [{ page: search, problems: [`links to "${gone}", which is not a page`, `partOf: "${falcon}" must be a thing, not an event`] }], names: [{ page: search, slug: "falcon-search" }, { page: falcon, slug: "falcon" }] };
    answers["/pages/versions"] = { pages: [{ page: pageDigest("falcon"), type: "event", version: 1 }] };
    files[search] = { id: "falcon-search", type: "thing", version: 1, markdown: "---\nslug: falcon-search\ntype: thing\npartOf: falcon\n---\nSee [the old plan][1].\n\n[1]: [[old-plan|Old plan]]\n" };
    const text = (await spacesBrainCheckPages.handler({ slugs: ["falcon-search"] }, ctx)).content[0]!.text;
    expect(calls[0]!.body).toEqual({ pages: [pageDigest("falcon-search")] });
    expect(text).toContain("- falcon-search:");
    expect(text).toContain('partOf: "falcon" must be a thing');
    expect(text).toContain("not pages: old-plan");
  });
});

describe("a failure's reason is one of a fixed list", () => {
  it("never sends the agent's own words", async () => {
    calls.length = 0;
    answers["/build/item"] = {};
    answers["/build/finish"] = { waiting: 0 };
    await spacesBrainItemDone.handler({ runId: "r", itemId: "i", ok: false, reason: "the Acme deal page conflicts", error: "about Acme" }, ctx);
    await spacesBrainItemDone.handler({ runId: "r", itemId: "i", ok: false, reason: "empty" }, ctx);
    await spacesBrainFinishBuild.handler({ runId: "r", ok: true, reason: "other" }, ctx);
    expect(calls.map((c) => c.body)).toEqual([
      { runId: "r", itemId: "i", ok: false, reason: "other" },
      { runId: "r", itemId: "i", ok: false, reason: "empty" },
      { runId: "r", ok: true },
    ]);
  });
});
