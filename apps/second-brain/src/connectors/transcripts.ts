// Transcript brain connector: every call transcript in one or more Spaces call exports becomes one
// source, added to the brain of each person who may know what was said: the call's invitees, its
// creator and everyone who spoke (speaker names resolved to Spaces ids, see people-resolve.ts).
// Each person's brain then compiles it on its own, so events and things made from a call only exist
// in the brains of its participants, and linking to existing pages only sees that person's pages:
// the access rule is enforced by where the source is, not by filtering later.
//
// Brains of this kind are kept apart from any other brain by their user id: `tx-<spacesUserId>`
// (their own folder, and their own ownerId in Vespa, which every query filters on).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addSource, type SourcePerson } from "../sources.js";
import { buildCallSources, readCallExport, type CallPart } from "./calls.js";
import { PeopleDirectory, type Resolution } from "./people-resolve.js";

export const TX_PREFIX = "tx-";
export const brainUserId = (spacesUserId: string) => `${TX_PREFIX}${spacesUserId}`;

const TURN = /^\[\d{1,2}:\d{2}(?::\d{2})?\] ([^:\n]{2,60}): /gm;

interface ExportInvitee {
  id: string;
  name?: string | null;
  email?: string | null;
  response?: string | null;
  joinedAt?: string | null;
}

export interface TranscriptCall {
  dir: string;
  channel: string;
  part: CallPart & { folder: string };
  creator: ExportInvitee;
  invitees: ExportInvitee[];
  speakers: string[];
}

/** Every call with a transcript or summary, from each export folder. */
export function loadTranscriptCalls(dirs: string[]): TranscriptCall[] {
  const out: TranscriptCall[] = [];
  for (const dir of dirs) {
    const index = existsSync(join(dir, "index.json")) ? (JSON.parse(readFileSync(join(dir, "index.json"), "utf8")) as { channel?: { name?: string } }) : {};
    const channel = (index.channel?.name ?? "calls").replace(/[/\\]/g, "-");
    const { parts } = readCallExport(dir);
    for (const part of parts) {
      const meta = JSON.parse(readFileSync(join(dir, part.folder, "metadata.json"), "utf8")) as {
        createdBy?: ExportInvitee;
        participants?: ExportInvitee[];
      };
      const speakers = [...new Set([...part.transcript.matchAll(TURN)].map((m) => m[1]!.replace(/\s*\{[^}]*\}\s*$/, "").trim()))];
      out.push({ dir, channel, part, creator: meta.createdBy ?? { id: part.createdBy.id, name: part.createdBy.name }, invitees: meta.participants ?? [], speakers });
    }
  }
  return out.sort((a, b) => a.part.startedAt.localeCompare(b.part.startedAt));
}

/**
 * One directory of people from every invitee and creator in the exports, including calls with no
 * transcript (someone invited only there still has a name and email that a speaker label can match),
 * plus any extra people known from elsewhere (e.g. the Spaces user list).
 */
export function buildDirectory(dirs: string[], extra: { id: string; name?: string | null; email?: string | null }[] = []): PeopleDirectory {
  const d = new PeopleDirectory();
  for (const dir of dirs) {
    for (const folder of readdirSync(dir)) {
      const f = join(dir, folder, "metadata.json");
      if (!existsSync(f)) continue;
      const meta = JSON.parse(readFileSync(f, "utf8")) as { createdBy?: ExportInvitee; participants?: ExportInvitee[] };
      for (const p of [...(meta.createdBy ? [meta.createdBy] : []), ...(meta.participants ?? [])]) d.add(p);
    }
  }
  for (const p of extra) d.add(p);
  d.finish();
  return d;
}

export interface CallAccess {
  call: TranscriptCall;
  /** Canonical Spaces id → that person's roles in the call. */
  people: Map<string, Set<string>>;
  speakers: { name: string; resolution: Resolution }[];
}

/** Who may see a call: invitees (any response), the creator, and every speaker we can resolve. */
export function callAccess(call: TranscriptCall, dir: PeopleDirectory): CallAccess {
  const people = new Map<string, Set<string>>();
  const add = (id: string, role: string) => {
    const c = dir.canonicalId(id);
    people.set(c, new Set([...(people.get(c) ?? []), role]));
  };
  add(call.creator.id, "started");
  for (const p of call.invitees) {
    const joined = p.joinedAt || p.response === "LEFT" || p.response === "JOINED";
    add(p.id, joined ? "call-participant" : `invited-${(p.response ?? "invited").toLowerCase()}`);
  }
  const inviteeIds = [call.creator.id, ...call.invitees.map((p) => p.id)];
  const speakers = call.speakers.map((name) => {
    const resolution = dir.resolve(name, inviteeIds);
    if (resolution.id) add(resolution.id, "speaker");
    return { name, resolution };
  });
  return { call, people, speakers };
}

/** The source text: the call as one document, with who was invited and who spoke. */
export function transcriptText(a: CallAccess, dir: PeopleDirectory): { title: string; text: string } {
  const [src] = buildCallSources([a.call.part], a.call.channel);
  const roleLabel = (roles: Set<string>) =>
    roles.has("speaker") || roles.has("call-participant") || roles.has("started") ? "joined" : [...roles].find((r) => r.startsWith("invited-"))?.slice(8) ?? "invited";
  const invited = [...a.people.entries()].map(([id, roles]) => `${dir.displayName(id)} (${roleLabel(roles)})`);
  const lines = src!.text.split("\n");
  // After "# title", the blank line and the Channel line; before the Speakers line.
  lines.splice(3, 0, `Participants: ${invited.join(", ")}`);
  return { title: src!.title, text: lines.join("\n") };
}

export interface TranscriptImportResult {
  calls: number;
  brains: number;
  added: number;
  unchanged: number;
  /** brain user id → source ids added there. */
  perBrain: Record<string, string[]>;
}

export async function importTranscripts(dirs: string[], progress: (t: string) => void = () => {}, extraPeople: { id: string; name?: string | null; email?: string | null }[] = []): Promise<TranscriptImportResult> {
  const calls = loadTranscriptCalls(dirs);
  const dir = buildDirectory(dirs, extraPeople);
  const result: TranscriptImportResult = { calls: calls.length, brains: 0, added: 0, unchanged: 0, perBrain: {} };
  for (const [i, call] of calls.entries()) {
    const access = callAccess(call, dir);
    const { title, text } = transcriptText(access, dir);
    const sourcePeople: SourcePerson[] = [...access.people.entries()].map(([id, roles]) => ({ id, name: dir.displayName(id), roles: [...roles].sort() }));
    for (const id of access.people.keys()) {
      const userId = brainUserId(id);
      const r = await addSource(userId, `spaces/${call.channel}/calls/${call.part.folder}.md`, Buffer.from(text), {
        title,
        connector: "spaces-call",
        externalId: call.part.callId,
        callId: call.part.callId,
        url: call.part.url,
        participants: sourcePeople.map((p) => p.name),
        people: sourcePeople,
        createdAt: call.part.startedAt,
        folderKind: "calls",
      });
      (result.perBrain[userId] ??= []).push(r.sourceId);
      if (r.duplicate) result.unchanged++;
      else result.added++;
    }
    if ((i + 1) % 20 === 0 || i === calls.length - 1) progress(`${i + 1}/${calls.length} calls · ${result.added} added, ${result.unchanged} unchanged`);
  }
  result.brains = Object.keys(result.perBrain).length;
  return result;
}

/** What an import would do: merges, unresolved speakers and access-list sizes, without writing anything. */
export function transcriptPlan(dirs: string[], extraPeople: { id: string; name?: string | null; email?: string | null }[] = []) {
  const calls = loadTranscriptCalls(dirs);
  const dir = buildDirectory(dirs, extraPeople);
  const accesses = calls.map((c) => callAccess(c, dir));
  const brains = new Map<string, number>();
  for (const a of accesses) for (const id of a.people.keys()) brains.set(id, (brains.get(id) ?? 0) + 1);
  const speakerStats: Record<string, number> = {};
  const unresolved = new Map<string, { how: string; candidates?: string[]; calls: number }>();
  const matched = new Map<string, string>();
  for (const a of accesses) {
    for (const s of a.speakers) {
      const how = s.resolution.how.split("+")[0]!;
      speakerStats[how] = (speakerStats[how] ?? 0) + 1;
      if (s.resolution.id && how !== "exact") matched.set(s.name, dir.displayName(s.resolution.id));
      if (!s.resolution.id && how !== "bot") {
        const u = unresolved.get(s.name) ?? { how: s.resolution.how, ...(s.resolution.candidates ? { candidates: s.resolution.candidates } : {}), calls: 0 };
        u.calls++;
        unresolved.set(s.name, u);
      }
    }
  }
  return {
    calls: calls.length,
    brains: brains.size,
    pairs: [...brains.values()].reduce((a, b) => a + b, 0),
    merges: dir.merges.map((m) => ({ ...m, intoName: dir.displayName(m.into) })),
    speakerStats,
    matched: Object.fromEntries(matched),
    unresolved: Object.fromEntries(unresolved),
    callsPerBrain: [...brains.values()].sort((a, b) => b - a),
  };
}
