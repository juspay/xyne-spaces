// Script-owned page sections, rebuilt from events after every build (design decisions
// "project-logbook" and "event-pages"). The LLM never writes these; they sit between
// GEN_START / GEN_END so they can be replaced without touching the agent's prose.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GEN_END, GEN_START, scanWiki, stripGenerated, type Page } from "./pages.js";
import { normalizeName } from "./vespa.js";
import { STALE_DAYS, ensureBrain, today } from "./store.js";

const link = (p: Page) => `[[${p.docId}|${p.title.replace(/[|\]]/g, " ")}]]`;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

/** Events whose affects include any of the ids, newest first (ties: docId). */
function eventsAffecting(events: Page[], ids: Set<string>): Page[] {
  return events
    .filter((e) => e.affects.some((a) => ids.has(a)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.docId.localeCompare(a.docId));
}

/** Current state of a track: its latest status event that no later event supersedes. */
export function trackState(track: Page, events: Page[]): { state: string; since: string; event?: Page } {
  const superseded = new Set(events.flatMap((e) => e.supersedes));
  const status = eventsAffecting(events, new Set([track.docId])).filter((e) => e.kind === "status" && !superseded.has(e.docId));
  const latest = status[0];
  if (latest) return { state: latest.state, since: latest.date, event: latest };
  // No explicit status yet: work is happening if anything affected it.
  const any = eventsAffecting(events, new Set([track.docId])).at(-1);
  return any ? { state: "active", since: any.date } : { state: "not-started", since: "" };
}

function eventLine(e: Page): string {
  const state = e.kind === "status" && e.state ? ` → ${e.state}` : "";
  return `- ${e.date} · ${link(e)}${state} — ${e.oneLiner}`;
}

const LOGBOOK_LIMIT = 50;
const LIST_LIMIT = 30;

/** Every thing below `root` in the partOf tree (cycle-safe). */
export function descendants(root: string, pages: Map<string, Page>): Page[] {
  const children = new Map<string, Page[]>();
  for (const p of pages.values()) {
    if (p.type === "thing" && p.partOf) children.set(p.partOf, [...(children.get(p.partOf) ?? []), p]);
  }
  const out: Page[] = [];
  const seen = new Set([root]);
  const walk = (id: string) => {
    for (const c of children.get(id) ?? []) {
      if (seen.has(c.docId)) continue;
      seen.add(c.docId);
      out.push(c);
      walk(c.docId);
    }
  };
  walk(root);
  return out;
}

function capped(lines: string[], limit: number, noun: string, oldest?: string): string[] {
  if (lines.length <= limit) return lines;
  const rest = lines.length - limit;
  return [...lines.slice(0, limit), `- … ${rest} older ${noun}${oldest ? ` (back to ${oldest})` : ""} — search the brain by date to see them`];
}

/** The generated sections for one page, or "" when it has none. */
export function generatedFor(page: Page, pages: Map<string, Page>, asOf = today()): string {
  const events = [...pages.values()].filter((p) => p.type === "event");
  const out: string[] = [];

  if (page.type === "thing" && (page.kind === "project" || page.kind === "product")) {
    const children = [...pages.values()]
      .filter((p) => p.type === "thing" && p.partOf === page.docId && p.kind !== "ticket" && p.kind !== "document")
      .sort((a, b) => a.title.localeCompare(b.title));
    if (children.length) {
      out.push(`## Tracks — as of ${asOf}`, "", "| track | state | since | owner | last update |", "|---|---|---|---|---|");
      for (const t of children) {
        const subtree = new Set([t.docId, ...descendants(t.docId, pages).map((d) => d.docId)]);
        const last = eventsAffecting(events, subtree)[0];
        if (t.kind === "product" || t.kind === "project") {
          out.push(`| ${link(t)} | ${t.kind} | | | ${last ? `${last.date} — ${cell(last.title)}` : ""} |`);
          continue;
        }
        const { state, since } = trackState(t, events);
        const stale = last && daysBetween(last.date, asOf) > STALE_DAYS ? " (stale)" : !last ? " (no updates)" : "";
        const ownerId = t.owner || last?.participants[0] || "";
        const owner = ownerId ? (pages.get(ownerId) ? link(pages.get(ownerId)!) : cell(ownerId)) : "";
        const lastText = last ? `${last.date} — ${cell(last.title)}` : "";
        out.push(`| ${link(t)} | ${state}${stale} | ${since} | ${owner} | ${lastText} |`);
      }
      out.push("");
    }
    const ids = new Set([page.docId, ...descendants(page.docId, pages).map((d) => d.docId)]);
    const log = eventsAffecting(events, ids);
    if (log.length) out.push("## Logbook", "", ...capped(log.map(eventLine), LOGBOOK_LIMIT, "events", log.at(-1)?.date), "");
  } else if (page.type === "thing" && page.kind === "person") {
    // People are plain names in events until their page exists; match on name and aliases too.
    const names = new Set([page.docId, ...[page.title, ...page.aliases].map(normalizeName)]);
    const theirs = events
      .filter((e) => e.participants.some((x) => names.has(x) || names.has(normalizeName(x))) || e.affects.includes(page.docId))
      .sort((a, b) => b.date.localeCompare(a.date));
    if (theirs.length) out.push("## Involved in", "", ...capped(theirs.map(eventLine), LOGBOOK_LIMIT, "events", theirs.at(-1)?.date), "");
  } else if (page.type === "thing") {
    const timeline = eventsAffecting(events, new Set([page.docId]));
    if (timeline.length) out.push("## Timeline", "", ...capped(timeline.map(eventLine), LOGBOOK_LIMIT, "events", timeline.at(-1)?.date), "");
    const tickets = [...pages.values()]
      .filter((p) => p.type === "thing" && p.kind === "ticket" && p.partOf === page.docId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title));
    if (tickets.length) {
      out.push("## Tickets", "", ...capped(tickets.map((t) => `- ${link(t)} — ${t.oneLiner}`), LIST_LIMIT, "tickets"), "");
    }
  } else {
    const ledTo = events
      .filter((e) => e.causedBy.includes(page.docId))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (ledTo.length) out.push("## Led to", "", ...ledTo.map(eventLine), "");
    const replacedBy = events.filter((e) => e.supersedes.includes(page.docId));
    if (replacedBy.length) out.push("## Superseded by", "", ...replacedBy.map(eventLine), "");
  }
  return out.length ? `${GEN_START}\n${out.join("\n").trim()}\n${GEN_END}` : "";
}

/** Put the generated block after the prose and before the link/footnote definitions. */
export function withGenerated(body: string, block: string): string {
  const prose = stripGenerated(body);
  if (!block) return prose;
  const lines = prose.split("\n");
  let cut = lines.length;
  while (cut > 0 && (/^\[\^?\d+\]:/.test(lines[cut - 1]!.trim()) || lines[cut - 1]!.trim() === "")) cut--;
  const head = lines.slice(0, cut).join("\n").trimEnd();
  const defs = lines.slice(cut).join("\n").trim();
  return [head, block, defs].filter(Boolean).join("\n\n");
}

/** Rewrite every page's generated sections. Returns the relative paths whose file changed. */
export function deriveAll(userId: string): string[] {
  const root = ensureBrain(userId).root;
  const { pages } = scanWiki(userId);
  const changed: string[] = [];
  for (const page of pages.values()) {
    const file = join(root, page.path);
    const text = readFileSync(file, "utf8");
    const end = text.indexOf("\n---", 4);
    if (!text.startsWith("---\n") || end < 0) continue;
    const head = text.slice(0, end + 4);
    const next = `${head}\n${withGenerated(page.body, generatedFor(page, pages))}\n`;
    if (next !== text) {
      writeFileSync(file, next);
      changed.push(page.path);
    }
  }
  return changed;
}
