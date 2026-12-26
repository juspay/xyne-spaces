// Generated page sections, built from the other pages when a page is opened: Tracks and Logbook on projects,
// Timeline on things, Involved in on people, Led to on events. The agent never writes them, and they are never
// stored; they sit between GEN_START and GEN_END so a reader can tell them from the agent's prose. Ported from
// apps/second-brain/src/derive.ts (pages are keyed by slug).
import { normalizeName } from "./ids.js";
import { GEN_END, GEN_START, SLUG_RE, type Page } from "./pages.js";
import { OPEN_TASK_STATES, type Task } from "./tasks.js";

export const STALE_DAYS = 14;

/** Today as YYYY-MM-DD (UTC). */
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

const link = (p: Page) => `[[${p.linkName ?? p.slug}|${p.title.replace(/[|\]]/g, " ")}]]`;
/** A link inside a Markdown table cell: its alias pipe must be escaped or it splits the row. */
const cellLink = (p: Page) => link(p).replace("|", "\\|");
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

/** The ones worked on last first. Not by name: the backend has ids for slugs. */
const latestFirst = (a: Page, b: Page): number => b.updatedAt.localeCompare(a.updatedAt) || a.slug.localeCompare(b.slug);

/** Events whose affects include any of the slugs, newest first (ties: slug). */
function eventsAffecting(events: Page[], slugs: Set<string>): Page[] {
  return events
    .filter((e) => e.affects.some((a) => slugs.has(a)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug));
}

/** A track's current state: its latest status event that no later event supersedes. */
export function trackState(track: Page, events: Page[]): { state: string; since: string; event?: Page } {
  const superseded = new Set(events.flatMap((e) => e.supersedes));
  const status = eventsAffecting(events, new Set([track.slug])).filter((e) => e.kind === "status" && !superseded.has(e.slug));
  const latest = status[0];
  if (latest) return { state: latest.state, since: latest.date, event: latest };
  // No status yet: work is happening if anything affected it.
  const any = eventsAffecting(events, new Set([track.slug])).at(-1);
  return any ? { state: "active", since: any.date } : { state: "not-started", since: "" };
}

function eventLine(e: Page): string {
  const state = e.kind === "status" && e.state ? ` → ${e.state}` : "";
  return `- ${e.date} · ${link(e)}${state} — ${e.oneLiner}`;
}

const LOGBOOK_LIMIT = 50;
const LIST_LIMIT = 30;
const PERSON_TASK_LIMIT = 25;
/** Rows of a Tracks or task table, and Parts. */
const TABLE_LIMIT = 50;

/** Every thing below `root` in the partOf tree (cycle-safe). */
export function descendants(root: string, pages: Map<string, Page>): Page[] {
  const children = new Map<string, Page[]>();
  for (const p of pages.values()) {
    if (p.type === "thing" && p.partOf) children.set(p.partOf, [...(children.get(p.partOf) ?? []), p]);
  }
  const out: Page[] = [];
  const seen = new Set([root]);
  const walk = (slug: string) => {
    for (const c of children.get(slug) ?? []) {
      if (seen.has(c.slug)) continue;
      seen.add(c.slug);
      out.push(c);
      walk(c.slug);
    }
  };
  walk(root);
  return out;
}

/** The first `limit` lines, and how many more there are (`cut`: at least that many, the caller read no further). */
function capped(lines: string[], limit: number, noun: string, oldest?: string, cut = false): string[] {
  // `cut`: older ones exist that were not even read, so the number left is only a lower bound.
  if (cut) {
    const more = lines.length > limit ? `more than ${lines.length - limit} older ${noun}` : `older ${noun} are not listed`;
    return [...lines.slice(0, limit), `- … ${more} — search the brain by date to see them`];
  }
  if (lines.length <= limit) return lines;
  const rest = lines.length - limit;
  return [...lines.slice(0, limit), `- … ${rest} older ${noun}${oldest ? ` (back to ${oldest})` : ""} — search the brain by date to see them`];
}

/** The brain's owner: the person whose calls fill this brain (their meetings are listed on person pages). */
export interface BrainOwner {
  name: string;
  aliases: string[];
}

/** Extra facts the generated sections use. */
export interface DeriveContext {
  owner?: BrainOwner | undefined;
  /** The brain's tasks, for the Open work and "Open between you" tables and closed-task Timeline lines. */
  tasks?: Task[] | undefined;
  /** `pages` has only the newest events about this page: older ones exist. */
  cut?: boolean | undefined;
  /** The person page of an `ownerKey`, where names are sealed (the backend). */
  personOf?: ((key: string) => Page | undefined) | undefined;
}

/** The first TABLE_LIMIT rows, then a line saying how many were left out. */
function table(rows: string[], noun: string): string[] {
  const rest = rows.length - TABLE_LIMIT;
  return rest > 0 ? [...rows.slice(0, TABLE_LIMIT), "", `… ${rest} more ${noun}`] : rows;
}

/** An open task with no history line for this many days leaves Open work for the "status unknown" list. */
export const TASK_QUIET_DAYS = 30;

function taskRow(task: Task, asOf: string): string {
  const quiet = task.updatedAt && daysBetween(task.updatedAt, asOf) > STALE_DAYS ? " (stale)" : "";
  const overdue = task.due && task.due < asOf ? " ⚠ overdue" : "";
  const from = task.history[0]?.sourceId ?? task.createdFrom;
  const since = task.history[0]?.date ?? "";
  const due = task.due ? `${task.due}${overdue}` : "";
  return `| ${cell(task.task)} | ${cell(task.owner || "unassigned")} | ${cell(task.for || "")} | ${task.state}${quiet} | ${since} | ${due} | ${from} |`;
}

/**
 * Open tasks as tables: the ones mentioned in the last TASK_QUIET_DAYS under `title`, the older ones
 * under "Not mentioned for 30+ days — status unknown", so stale tasks don't pose as open work.
 */
function openTaskSections(title: string, tasks: Task[], asOf: string): string[] {
  const isQuiet = (task: Task) => Boolean(task.updatedAt) && daysBetween(task.updatedAt, asOf) > TASK_QUIET_DAYS;
  const fresh = tasks.filter((task) => !isQuiet(task));
  const quiet = tasks.filter(isQuiet);
  const out: string[] = [];

  if (fresh.length) {
    const rows = [...fresh].sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999") || b.updatedAt.localeCompare(a.updatedAt) || a.taskId.localeCompare(b.taskId));
    out.push(
      `## ${title} — as of ${asOf}`,
      "",
      "| task | owner | for | state | since | due | from |",
      "|---|---|---|---|---|---|---|",
      ...table(rows.map((task) => taskRow(task, asOf)), "open tasks"),
      "",
    );
  }
  if (quiet.length) {
    const rows = [...quiet].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.taskId.localeCompare(b.taskId));
    out.push(
      `## Not mentioned for ${TASK_QUIET_DAYS}+ days — status unknown`,
      "",
      "| task | owner | for | last mentioned | due | from |",
      "|---|---|---|---|---|---|",
      ...table(
        rows.map(
          (task) =>
            `| ${cell(task.task)} | ${cell(task.owner || "unassigned")} | ${cell(task.for || "")} | ${task.updatedAt} | ${task.due || ""} | ${task.history[0]?.sourceId ?? task.createdFrom} |`,
        ),
        "tasks",
      ),
      "",
    );
  }
  return out;
}

/**
 * What a person has to do, whoever it is for: soonest due first, the ones not mentioned for
 * TASK_QUIET_DAYS last, at most PERSON_TASK_LIMIT.
 */
function personTaskSection(person: Page, tasks: Task[], pages: Map<string, Page>, asOf: string): string[] {
  if (!tasks.length) return [];
  const isQuiet = (task: Task) => Boolean(task.updatedAt) && daysBetween(task.updatedAt, asOf) > TASK_QUIET_DAYS;
  const rows = [...tasks].sort(
    (a, b) =>
      Number(isQuiet(a)) - Number(isQuiet(b)) ||
      (a.due || "9999").localeCompare(b.due || "9999") ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.taskId.localeCompare(b.taskId),
  );
  const line = (task: Task) => {
    const track = pages.get(task.track);
    const state = isQuiet(task) ? `unknown (last mentioned ${task.updatedAt})` : task.state;
    const due = task.due ? `${task.due}${task.due < asOf ? " ⚠ overdue" : ""}` : "";
    const from = task.history[0]?.sourceId ?? task.createdFrom;
    return `| ${cell(task.task)} | ${cell(task.for || "")} | ${track ? cellLink(track) : SLUG_RE.test(task.track) ? task.track : ""} | ${state} | ${due} | ${from} |`;
  };
  const rest = rows.length - PERSON_TASK_LIMIT;
  return [
    `## Open tasks — as of ${asOf}`,
    "",
    "| task | for | track | state | due | from |",
    "|---|---|---|---|---|---|",
    ...rows.slice(0, PERSON_TASK_LIMIT).map(line),
    ...(rest > 0 ? ["", `… ${rest} more open tasks — find-task with owner "${person.title}" lists them`] : []),
    "",
  ];
}

/** A closed task as one Timeline line. */
function closedTaskLine(task: Task): string {
  const last = task.history.at(-1);
  const what = task.state === "moved-to-ticket" && task.ticket ? `moved to ${task.ticket}` : task.state;
  return `- ${last?.date ?? task.updatedAt} · task ${what}: ${task.task}${task.owner ? ` (${task.owner})` : ""}`;
}

/**
 * A person's names, normalised: their slug (if any, also read as a name: "asha-k" → "asha k"), name
 * and aliases. Sorting and matching never rely on the title alone: the backend may hold it sealed.
 */
function namesOf(name: string, aliases: string[] = [], slug = ""): Set<string> {
  const names = [name, ...aliases, ...(slug ? [slug.replace(/-/g, " ")] : [])].map(normalizeName).filter(Boolean);
  return new Set(slug ? [slug, ...names] : names);
}

/** Whether a participant (a slug or a plain name) is one of `names`. */
function isAmong(participant: string, names: Set<string>): boolean {
  return Boolean(participant) && (names.has(participant) || names.has(normalizeName(participant)));
}

/** What a task's people are matched by: the key beside a sealed name, else the name. */
const ownerKeyOf = (task: Task): string => task.ownerKey ?? task.owner;
const forKeyOf = (task: Task): string => task.forKey ?? task.for;

/** A track's owner in its table row, or the first participant of its last event: a link to their page when they have one, else the name. */
function trackOwner(track: Page, last: Page | undefined, pages: Map<string, Page>, ctx: DeriveContext): string {
  const from = track.owner ? track : last;
  if (!from) return "";
  const name = track.owner || (last?.ownerKey ? last.owner : last?.participants[0]) || "";
  if (!name) return "";
  const page = from.ownerKey ? ctx.personOf?.(from.ownerKey) : pages.get(name);
  return page ? cellLink(page) : cell(name);
}

/**
 * The generated sections for one page, or "" when it has none. `pages`: the brain's pages by slug, at
 * least every one that bears on this page (backend services/brain/brainRelated.ts reads just those).
 */
export function generatedFor(page: Page, pages: Map<string, Page>, asOf = today(), ctx: DeriveContext = {}): string {
  const events = [...pages.values()].filter((p) => p.type === "event");
  const out: string[] = [];

  if (page.type === "thing" && (page.kind === "project" || page.kind === "product")) {
    const children = [...pages.values()]
      .filter((p) => p.type === "thing" && p.partOf === page.slug && p.kind !== "ticket" && p.kind !== "document")
      .sort(latestFirst);
    if (children.length) {
      out.push(`## Tracks — as of ${asOf}`, "", "| track | state | since | owner | last update |", "|---|---|---|---|---|");
      for (const t of children.slice(0, TABLE_LIMIT)) {
        const subtree = new Set([t.slug, ...descendants(t.slug, pages).map((d) => d.slug)]);
        const last = eventsAffecting(events, subtree)[0];
        if (t.kind === "product" || t.kind === "project") {
          out.push(`| ${cellLink(t)} | ${t.kind} | | | ${last ? `${last.date} — ${cell(last.title)}` : ""} |`);
          continue;
        }
        const { state, since } = trackState(t, events);
        const stale = last && daysBetween(last.date, asOf) > STALE_DAYS ? " (stale)" : !last ? " (no updates)" : "";
        const owner = trackOwner(t, last, pages, ctx);
        const lastText = last ? `${last.date} — ${cell(last.title)}` : "";
        out.push(`| ${cellLink(t)} | ${state}${stale} | ${since} | ${owner} | ${lastText} |`);
      }
      if (children.length > TABLE_LIMIT) out.push("", `… ${children.length - TABLE_LIMIT} more tracks, not updated as recently`);
      out.push("");
    }
    const slugs = new Set([page.slug, ...descendants(page.slug, pages).map((d) => d.slug)]);
    const log = eventsAffecting(events, slugs);
    if (log.length) out.push("## Logbook", "", ...capped(log.map(eventLine), LOGBOOK_LIMIT, "events", log.at(-1)?.date, ctx.cut), "");
  } else if (page.type === "thing" && page.kind === "person") {
    // People are plain names in events until their page exists; match on name and aliases too.
    const names = namesOf(page.title, page.aliases, page.slug);
    const meetingsWithOwner = ownerMeetings(page, names, events, ctx.owner);
    out.push(...meetingsSection(meetingsWithOwner, events, ctx.owner, ctx.cut));

    // What each owes the other: open tasks where one side is this person and the other the brain's owner.
    const openTasks = (ctx.tasks ?? []).filter((task) => OPEN_TASK_STATES.has(task.state));
    let between: Task[] = [];
    if (ctx.owner) {
      const ownerNames = namesOf(ctx.owner.name, ctx.owner.aliases);
      const isOwnersPage = [...names].some((name) => ownerNames.has(name));
      if (!isOwnersPage) {
        between = openTasks.filter(
          (task) =>
            (isAmong(ownerKeyOf(task), names) && isAmong(forKeyOf(task), ownerNames)) || (isAmong(ownerKeyOf(task), ownerNames) && isAmong(forKeyOf(task), names)),
        );
        out.push(...openTaskSections(`Open between you and ${ctx.owner.name}`, between, asOf));
      }
    }

    // The rest of what they have to do (on the owner's own page, all of it).
    const theirTasks = openTasks.filter((task) => isAmong(ownerKeyOf(task), names) && !between.includes(task));
    out.push(...personTaskSection(page, theirTasks, pages, asOf));

    // Everything else they took part in (the meetings above aren't repeated).
    const listed = new Set(meetingsWithOwner.map((meeting) => meeting.slug));
    const theirs = events
      .filter((e) => !listed.has(e.slug))
      .filter((e) => e.participants.some((x) => isAmong(x, names)) || e.affects.includes(page.slug))
      .sort((a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug));
    if (theirs.length) out.push("## Involved in", "", ...capped(theirs.map(eventLine), LOGBOOK_LIMIT, "events", theirs.at(-1)?.date, ctx.cut), "");
  } else if (page.type === "thing") {
    // Parts: components (and other things) that set partOf to this page, so a split-off part is always reachable.
    const parts = [...pages.values()]
      .filter((p) => p.type === "thing" && p.partOf === page.slug && !PARTS_EXCLUDED_KINDS.has(p.kind))
      .sort(latestFirst);
    if (parts.length) out.push("## Parts", "", ...table(parts.map((p) => `- ${link(p)}${p.oneLiner ? ` — ${p.oneLiner}` : ""}`), "parts"), "");

    // Open work: the open tasks of this thing (never on products and projects, whose tracks have them).
    const tasks = (ctx.tasks ?? []).filter((task) => task.track === page.slug);
    out.push(...openTaskSections("Open work", tasks.filter((task) => OPEN_TASK_STATES.has(task.state)), asOf));

    // Timeline: the events that affected it, and its closed tasks, newest first.
    const timeline = [
      ...eventsAffecting(events, new Set([page.slug])).map((event) => ({ date: event.date, line: eventLine(event), key: event.slug })),
      ...tasks.filter((task) => !OPEN_TASK_STATES.has(task.state)).map((task) => ({ date: task.updatedAt, line: closedTaskLine(task), key: task.taskId })),
    ].sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
    if (timeline.length) {
      out.push("## Timeline", "", ...capped(timeline.map((item) => item.line), LOGBOOK_LIMIT, "events", timeline.at(-1)?.date, ctx.cut), "");
    }
    const tickets = [...pages.values()]
      .filter((p) => p.type === "thing" && p.kind === "ticket" && p.partOf === page.slug)
      .sort(latestFirst);
    if (tickets.length) {
      out.push("## Tickets", "", ...capped(tickets.map((t) => `- ${link(t)} — ${t.oneLiner}`), LIST_LIMIT, "tickets"), "");
    }
  } else {
    // Every list has a full order (date, then slug), so the same pages always give the same block.
    const ledTo = events.filter((e) => e.causedBy.includes(page.slug)).sort((a, b) => a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug));
    if (ledTo.length) out.push("## Led to", "", ...table(ledTo.map(eventLine), "events"), "");
    const replacedBy = events.filter((e) => e.supersedes.includes(page.slug)).sort((a, b) => a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug));
    if (replacedBy.length) out.push("## Superseded by", "", ...replacedBy.map(eventLine), "");
  }
  return out.length ? `${GEN_START}\n${out.join("\n").trim()}\n${GEN_END}` : "";
}

/** Kinds listed in their own sections (or not at all), never under "Parts". */
const PARTS_EXCLUDED_KINDS = new Set(["ticket", "document", "person", "product", "project"]);

/**
 * The meetings a person had with the brain's owner, newest first. None on the owner's own page, or
 * when the brain has no owner.
 */
function ownerMeetings(person: Page, names: Set<string>, events: Page[], owner: BrainOwner | undefined): Page[] {
  if (!owner) return [];
  const ownerNames = namesOf(owner.name, owner.aliases);
  const isOwnersPage = [...names].some((name) => ownerNames.has(name));
  if (isOwnersPage) return [];

  return events
    .filter((e) => e.kind === "meeting")
    .filter((e) => e.participants.some((x) => isAmong(x, names)))
    .filter((e) => e.participants.some((x) => isAmong(x, ownerNames)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.slug.localeCompare(a.slug));
}

/** "## Meetings with <owner>": when they last met, then each meeting with the decisions made there. */
function meetingsSection(meetings: Page[], events: Page[], owner: BrainOwner | undefined, cut = false): string[] {
  if (!owner || meetings.length === 0) return [];

  const lines: string[] = [];
  for (const meeting of meetings.slice(0, LIST_LIMIT)) {
    lines.push(eventLine(meeting));
    const decisions = events.filter((e) => e.kind === "decision" && e.causedBy.includes(meeting.slug)).sort((a, b) => a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug));
    for (const decision of decisions) lines.push(`  - decided: ${link(decision)}`);
  }
  if (cut) {
    const more = meetings.length > LIST_LIMIT ? `more than ${meetings.length - LIST_LIMIT} earlier meetings` : "earlier meetings are not listed";
    lines.push(`- … ${more} — search the brain by date to see them`);
  } else if (meetings.length > LIST_LIMIT) {
    lines.push(`- … ${meetings.length - LIST_LIMIT} earlier meetings (back to ${meetings.at(-1)!.date})`);
  }
  const lastMet = meetings[0]!;
  return [`## Meetings with ${owner.name}`, "", `Last met: ${lastMet.date} · ${link(lastMet)}`, "", ...lines, ""];
}
