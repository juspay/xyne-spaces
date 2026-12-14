// Calls connector: a Spaces call export (index.json plus one folder per call holding metadata.json,
// summary.md and transcript.txt) becomes sources, one per call. Same-titled calls on the same day are
// one call that people dropped out of and rejoined, so they become one source with a part per call.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { addSource, type SourcePerson } from "../sources.js";
import { brainPaths } from "../store.js";

export interface CallPart {
  callId: string;
  title: string;
  startedAt: string;
  minutes: number;
  createdBy: { id: string; name: string };
  url: string;
  summary: string;
  transcript: string;
}

export interface CallSource {
  /** Export folder of the first part, used for the source's origin path. */
  folder: string;
  title: string;
  text: string;
  parts: CallPart[];
  speakers: string[];
}

const TURN = /^\[\d{1,2}:\d{2}(?::\d{2})?\] ([^:\n]{2,60}): /gm;

/** Read every call in an export folder; calls with neither a transcript nor a summary are dropped. */
export function readCallExport(dir: string): { parts: (CallPart & { folder: string })[]; empty: number } {
  const parts: (CallPart & { folder: string })[] = [];
  let empty = 0;
  for (const folder of readdirSync(dir).sort()) {
    const metaFile = join(dir, folder, "metadata.json");
    if (!existsSync(metaFile)) continue;
    const meta = JSON.parse(readFileSync(metaFile, "utf8"));
    const read = (f: string) => (existsSync(join(dir, folder, f)) ? readFileSync(join(dir, folder, f), "utf8").trim() : "");
    const summary = read("summary.md");
    const transcript = read("transcript.txt");
    if (!summary && !transcript) {
      empty++;
      continue;
    }
    const call = meta.call ?? {};
    // The summary's own heading is the AI's title for the call; the call title may be empty.
    const summaryTitle = /^#\s+(.+)$/m.exec(summary)?.[1]?.trim() ?? "";
    parts.push({
      folder,
      callId: String(call.id ?? folder),
      title: String(call.title ?? "").trim() || summaryTitle,
      startedAt: new Date(call.startedAt ?? call.createdAt ?? 0).toISOString(),
      minutes: Number(meta.durationMinutes ?? 0),
      createdBy: { id: String(meta.createdBy?.id ?? ""), name: String(meta.createdBy?.name ?? "") },
      url: String(call.roomLink ?? ""),
      summary,
      transcript,
    });
  }
  return { parts, empty };
}

/** The summary without its title, with its section headings as bold labels so they sit under the part's heading. */
function summaryBody(summary: string): string {
  return summary
    .replace(/^#\s+.+\n+/, "")
    .replace(/^#{1,6}\s+(.+?):?\s*$/gm, "**$1:**")
    .trim();
}

/** People named in a summary's Participants list. */
function summaryParticipants(summary: string): string[] {
  const block = /#+\s*Participants:?\s*\n([\s\S]*?)(\n#|$)/i.exec(summary)?.[1] ?? "";
  return [...block.matchAll(/^\s*[-*]\s+(.+?)\s*$/gm)].map((m) => m[1]!);
}

function speakersOf(transcript: string): string[] {
  // The host is tagged "Venkatesan S {HOST}"; the tag is not part of the name.
  return [...new Set([...transcript.matchAll(TURN)].map((m) => m[1]!.replace(/\s*\{[^}]*\}\s*$/, "").trim()))];
}

/** One spelling per person ("ANURAG DWIVEDI" and "Anurag Dwivedi" are one), without Xyne's own bots. */
function uniqueNames(names: string[]): string[] {
  const byKey = new Map<string, string>();
  for (const n of names) {
    const key = n.toLowerCase();
    if (/^xyne\b/.test(key)) continue;
    const seen = byKey.get(key);
    // Prefer the mixed-case spelling over an all-caps one.
    if (!seen || (seen === seen.toUpperCase() && n !== n.toUpperCase())) byKey.set(key, n);
  }
  return [...byKey.values()];
}

const fmt = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/**
 * Group parts into call sources and lay each out summary first: the compile step searches the wiki
 * with the start of a source, and the summary finds related pages better than opening small talk.
 */
export function buildCallSources(parts: (CallPart & { folder: string })[], channel: string): CallSource[] {
  const groups = new Map<string, (CallPart & { folder: string })[]>();
  for (const p of [...parts].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const key = p.title ? `${p.startedAt.slice(0, 10)}|${p.title.toLowerCase()}` : `${p.callId}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const speakers = uniqueNames(group.flatMap((p) => [...speakersOf(p.transcript), ...summaryParticipants(p.summary)]));
    const minutes = group.reduce((n, p) => n + p.minutes, 0);
    const title = first.title || `Call started by ${first.createdBy.name || "someone"} on ${first.startedAt.slice(0, 10)}`;
    const lines = [
      `# ${title}`,
      "",
      `Channel: #${channel} · call started ${fmt(first.startedAt)} by ${first.createdBy.name || "unknown"} · ${minutes} min${group.length > 1 ? ` over ${group.length} sessions` : ""}`,
      ...(speakers.length ? [`Speakers: ${speakers.join(", ")}`] : []),
      "",
    ];
    for (const p of group) {
      lines.push(`## Call — ${fmt(p.startedAt)}${p.minutes ? `, ${p.minutes} min` : ""}`);
      if (p.summary) lines.push("### Summary", summaryBody(p.summary), "");
      if (p.transcript) lines.push("### Transcript (speech-to-text, may mishear words and names)", p.transcript, "");
      else lines.push("_No transcript for this session._", "");
    }
    return { folder: first.folder, title, text: lines.join("\n").replace(/\n{3,}/g, "\n\n"), parts: group, speakers };
  });
}

/** Spaces user ids by name, from the people already recorded on this brain's sources. */
function knownPeople(userId: string): Map<string, string> {
  const byName = new Map<string, string>();
  const raw = brainPaths(userId).raw;
  for (const f of readdirSync(raw)) {
    if (!f.endsWith(".meta.yaml")) continue;
    const meta = YAML.parse(readFileSync(join(raw, f), "utf8")) as { people?: SourcePerson[] };
    for (const p of meta.people ?? []) if (p.id && p.name && p.name !== p.id) byName.set(p.name.toLowerCase(), p.id);
  }
  return byName;
}

export interface CallImportResult {
  calls: number;
  sources: number;
  added: number;
  unchanged: number;
  emptySkipped: number;
  sourceIds: string[];
}

export async function importCallExport(userId: string, dir: string, progress: (t: string) => void = () => {}): Promise<CallImportResult> {
  const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as { channel?: { name?: string } };
  const channel = (index.channel?.name ?? "calls").replace(/[/\\]/g, "-");
  const { parts, empty } = readCallExport(dir);
  const sources = buildCallSources(parts, channel);
  const ids = knownPeople(userId);
  const result: CallImportResult = { calls: parts.length + empty, sources: sources.length, added: 0, unchanged: 0, emptySkipped: empty, sourceIds: [] };
  for (const [i, s] of sources.entries()) {
    const first = s.parts[0]!;
    const people = new Map<string, SourcePerson>();
    const add = (id: string, name: string, roles: string[]) => {
      if (!id) return;
      const p = people.get(id) ?? { id, name, roles: [] };
      p.roles = [...new Set([...p.roles, ...roles])].sort();
      people.set(id, p);
    };
    add(first.createdBy.id, first.createdBy.name, ["call-participant", "started"]);
    for (const name of s.speakers) add(ids.get(name.toLowerCase()) ?? "", name, ["call-participant"]);
    const r = await addSource(userId, `spaces/${channel}/calls/${s.folder}.md`, Buffer.from(s.text), {
      title: s.title,
      connector: "spaces-call",
      externalId: first.callId,
      callId: first.callId,
      url: first.url,
      participants: s.speakers,
      people: [...people.values()],
      createdAt: first.startedAt,
      folderKind: "calls",
    });
    result.sourceIds.push(r.sourceId);
    if (r.duplicate) result.unchanged++;
    else result.added++;
    if ((i + 1) % 20 === 0 || i === sources.length - 1) progress(`${i + 1}/${sources.length} · ${result.added} added, ${result.unchanged} unchanged`);
  }
  return result;
}
