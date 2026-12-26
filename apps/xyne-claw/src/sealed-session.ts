/**
 * Sealed pi session transcripts (encryption-client.ts).
 *
 * A transcript is `<timestamp>_<sessionId>.jsonl.enc`, one line per pi entry:
 *
 *   {"i":"<id>","p":"<parentId>","t":"<type>","r":"<role>","f":["r_…"]} <TAB> <sealed entry>
 *
 * The left part is the conversation's shape only (ids, tree links, entry type, message
 * role, and the reference ids the entry holds), never text; it lets branching pick lines
 * and a fork find the references to copy without opening anything. The entry
 * itself is sealed for the run's scope under `transcript/<id>`, so it opens only for the
 * same org, user, agent and conversation, and only under its own id.
 *
 * pi writes transcripts synchronously from SessionManager._persist / _rewriteFile. Here
 * the session lives in memory (SessionManager.inMemory, loaded from the opened entries)
 * and those two methods are replaced to queue sealed writes; the queue is flushed before
 * the session is archived. Nothing is written in plaintext.
 */

import { appendFile, readdir, readFile, rename, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  CURRENT_SESSION_VERSION,
  SessionManager,
  migrateSessionEntries,
  type FileEntry,
} from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { openRecords, sealRecords } from "./encryption-client.js";
import { collectRefMarkers } from "./markers.js";
import { createLogger } from "./logger.js";

const log = createLogger("sealed-session");

export const SEALED_SESSION_EXT = ".jsonl.enc";

/** A line's shape. Keys in metaOf's order: a line read and written back is unchanged. */
const LineMeta = z.object({ i: z.string(), t: z.string(), p: z.string().nullable().optional(), r: z.string().optional(), f: z.array(z.string()).optional() });
type LineMeta = z.infer<typeof LineMeta>;

interface SealedLine {
  meta: LineMeta;
  sealed: string;
}

/** The scope path a transcript entry is sealed under. */
export const recordPath = (id: string) => `transcript/${id}`;

/** A new transcript's file in `dir`. Its name says when it was created, which is how a cleared one is known (session-cleared.ts). */
export const newTranscriptPath = (dir: string, id: string) => join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}_${id}${SEALED_SESSION_EXT}`);

/** Write `text` to `path` through a `.partial` file, so a reader never sees half of it. */
async function replaceFile(path: string, text: string): Promise<void> {
  try {
    await writeFile(`${path}.partial`, text, "utf8");
    await rename(`${path}.partial`, path);
  } catch (err) {
    await rm(`${path}.partial`, { force: true }).catch(() => {});
    throw err;
  }
}

/** An entry's place in the conversation: its line's left part without the references. */
function shapeOf(entry: FileEntry): LineMeta {
  const e = entry as { id: string; parentId?: string | null; type: string; message?: { role?: unknown } };
  const meta: LineMeta = { i: e.id, t: e.type };
  if (e.parentId !== undefined) meta.p = e.parentId;
  if (typeof e.message?.role === "string") meta.r = e.message.role;
  return meta;
}

function metaOf(entry: FileEntry): LineMeta {
  const meta = shapeOf(entry);
  const refs = collectRefMarkers(entry);
  if (refs.length > 0) meta.f = refs;
  return meta;
}

function parseLine(line: string): SealedLine | null {
  const tab = line.indexOf("\t");
  if (tab <= 0) return null;
  try {
    const meta = LineMeta.safeParse(JSON.parse(line.slice(0, tab)));
    return meta.success ? { meta: meta.data, sealed: line.slice(tab + 1) } : null;
  } catch {
    return null;
  }
}

const formatLine = (l: SealedLine) => `${JSON.stringify(l.meta)}\t${l.sealed}`;

/** A sealed transcript's lines, unopened. Throws on a malformed line. */
export async function readSealedLines(absPath: string): Promise<SealedLine[]> {
  const lines = (await readFile(absPath, "utf8")).split("\n").filter((l) => l.trim());
  return lines.map((line) => {
    const parsed = parseLine(line);
    if (!parsed) throw new Error(`malformed sealed transcript line in ${absPath}`);
    return parsed;
  });
}

/** Write `lines` as a whole transcript file. */
export const writeSealedLines = (absPath: string, lines: SealedLine[]) => replaceFile(absPath, lines.map(formatLine).join("\n") + "\n");

async function sealLines(entries: FileEntry[], sessionId: string | undefined): Promise<string[]> {
  // Both parts of a line are taken now, before the wait: they must stay the same entry's.
  const metas = entries.map(metaOf);
  const sealed = await sealRecords(
    entries.map((e) => ({ path: recordPath((e as { id: string }).id), data: JSON.stringify(e) })),
    sessionId,
  );
  return metas.map((meta, i) => formatLine({ meta, sealed: sealed[i]! }));
}

/** The lines' entries. Throws when one can't be opened, or its left part isn't its entry's. */
async function openLines(lines: SealedLine[], sessionId: string | undefined): Promise<FileEntry[]> {
  const plain = await openRecords(
    lines.map((l) => ({ path: recordPath(l.meta.i), sealed: l.sealed })),
    sessionId,
  );
  return plain.map((buf, i) => {
    const entry = JSON.parse(buf.toString("utf8")) as FileEntry;
    if (!sameShape(shapeOf(entry), lines[i]!.meta)) throw new Error(`${recordPath(lines[i]!.meta.i)}: the line doesn't match its entry`);
    return entry;
  });
}

/** Not compared: `f`, since how references are found may change between versions. */
const sameShape = (a: LineMeta, b: LineMeta) => a.i === b.i && a.t === b.t && a.p === b.p && a.r === b.r;

/** The most recently modified file in `dir` with `ext`, or undefined. */
async function newest(dir: string, ext: string): Promise<string | undefined> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(ext));
  let best: { path: string; mtime: number } | undefined;
  for (const name of names) {
    const path = join(dir, name);
    const mtime = (await stat(path).catch(() => null))?.mtimeMs ?? 0;
    if (!best || mtime > best.mtime) best = { path, mtime };
  }
  return best?.path;
}

/**
 * Sealed writes for one transcript file, in order. A failed write stops later ones (a
 * transcript with a hole would resume wrongly); flush() reports it.
 */
export class SealedTranscript {
  private chain: Promise<void> = Promise.resolve();
  private failure: unknown;

  constructor(
    readonly absPath: string,
    private readonly sessionId: string | undefined,
  ) {}

  append(entries: FileEntry[]): void {
    if (entries.length === 0) return;
    const batch = [...entries];
    this.enqueue(async () => {
      const lines = await sealLines(batch, this.sessionId);
      await appendFile(this.absPath, lines.join("\n") + "\n", "utf8");
    });
  }

  /** Replace the whole file (pi rewrites on migration). */
  rewrite(entries: FileEntry[]): void {
    const all = [...entries];
    this.enqueue(async () => {
      await replaceFile(this.absPath, (await sealLines(all, this.sessionId)).join("\n") + "\n");
    });
  }

  async flush(): Promise<void> {
    await this.chain;
    if (this.failure) throw this.failure;
  }

  private enqueue(op: () => Promise<void>): void {
    this.chain = this.chain
      .then(() => (this.failure ? undefined : op()))
      .catch((err: unknown) => {
        this.failure ??= err;
        log.error(`[sealed-session] write to ${this.absPath} failed; later entries are not persisted: ${err instanceof Error ? err.message : String(err)}`);
      });
  }
}

/** The SessionManager fields and methods this module drives (pinned pi version). */
interface PiSessionInternals {
  fileEntries: FileEntry[];
  sessionId: string;
  flushed: boolean;
  _buildIndex(): void;
  _persist(entry?: FileEntry): void;
  _rewriteFile(): void;
}

export interface SealedSession {
  sessionManager: SessionManager;
  transcript: SealedTranscript;
}

/**
 * Open (resume) or create the sealed transcript in `sessionDirPath` for the current run.
 * On resume, the newest sealed transcript is opened; a plaintext `.jsonl` is never loaded
 * (nothing was written before sealing, so one there was put there). Throws when a transcript
 * exists but can't be opened (another scope, service down): the caller must not start a
 * new one over it.
 */
export async function openSealedSession(
  cwd: string,
  sessionDirPath: string,
  resume: boolean,
  sessionId: string | undefined,
): Promise<SealedSession> {
  await mkdir(sessionDirPath, { recursive: true });
  let entries: FileEntry[] | undefined;
  let path: string | undefined;

  if (resume) {
    path = await newest(sessionDirPath, SEALED_SESSION_EXT);
    if (path) entries = await openLines(await readSealedLines(path), sessionId);
  }

  const sessionManager = SessionManager.inMemory(cwd);
  const pi = sessionManager as unknown as PiSessionInternals;
  const header = entries?.find((e) => e.type === "session") as { id?: string; version?: number } | undefined;
  if (entries?.length && !header?.id) throw new Error(`no session header in ${path}`);
  const loaded = !!entries?.length;
  let migrated = false;
  if (loaded) {
    migrated = header!.version !== CURRENT_SESSION_VERSION;
    if (migrated) migrateSessionEntries(entries!);
    pi.fileEntries = entries!;
    pi.sessionId = header!.id!;
    pi._buildIndex();
    pi.flushed = true;
  }
  path ??= newTranscriptPath(sessionDirPath, loaded ? pi.sessionId : sessionManager.getSessionId());

  const transcript = new SealedTranscript(path, sessionId);
  let written = loaded && !migrated ? pi.fileEntries.length : 0;
  pi._persist = () => {
    const all = pi.fileEntries;
    if (written < all.length) {
      transcript.append(all.slice(written));
      written = all.length;
    }
  };
  pi._rewriteFile = () => {
    transcript.rewrite(pi.fileEntries);
    written = pi.fileEntries.length;
  };
  sessionManager.isPersisted = () => true;

  if (loaded && migrated) {
    transcript.rewrite(pi.fileEntries);
    written = pi.fileEntries.length;
  } else if (!loaded) {
    pi._persist();
  }
  return { sessionManager, transcript };
}

/** The transcript a resume of `dir` opens, if there is one. */
export function currentTranscript(dir: string): Promise<string | undefined> {
  return newest(dir, SEALED_SESSION_EXT);
}

/** True when `dir` holds a sealed transcript. */
export async function hasSealedSession(dir: string): Promise<boolean> {
  return (await newest(dir, SEALED_SESSION_EXT)) !== undefined;
}

export type SealedBranchMode = "lastUser" | "beforeLastUser";

/**
 * Branch the newest sealed transcript in `sourceDir` into `targetDir` without opening it:
 * lines are picked along the parent chain using their shape only, so the branch carries
 * the same sealed entries (same conversation scope). The shape is taken as written; the
 * picked lines are compared with their entries when the branch is opened.
 * Returns the new file, or null when there is nothing to branch from. Throws when a
 * picked line's parent is missing.
 */
export async function branchSealedSession(sourceDir: string, targetDir: string, mode: SealedBranchMode): Promise<string | null> {
  const source = await newest(sourceDir, SEALED_SESSION_EXT);
  if (!source) return null;
  const lines = await readSealedLines(source);
  const header = lines.find((l) => l.meta.t === "session");
  const body = lines.filter((l) => l.meta.t !== "session");
  if (!header) return null;

  let from: string | null = null;
  for (let i = body.length - 1; i >= 0; i--) {
    const meta = body[i]!.meta;
    if (meta.t === "message" && meta.r === "user") {
      from = mode === "beforeLastUser" ? (meta.p ?? null) : meta.i;
      break;
    }
  }
  if (!from) return null;

  const byId = new Map(body.map((l) => [l.meta.i, l]));
  const chain: SealedLine[] = [];
  const seen = new Set<string>();
  for (let id: string | null | undefined = from; id && !seen.has(id); ) {
    const line = byId.get(id);
    if (!line) throw new Error(`${recordPath(id)} is missing in ${source}`);
    seen.add(id);
    chain.push(line);
    id = line.meta.p;
  }
  chain.reverse();

  await mkdir(targetDir, { recursive: true });
  const target = newTranscriptPath(targetDir, randomUUID());
  await writeSealedLines(target, [header, ...chain]);
  return target;
}

/** The last assistant message's text in the newest sealed transcript, opened for the current run. */
export async function readPreviousAgentReplySealed(sessionDirPath: string, sessionId: string | undefined): Promise<unknown> {
  const path = await newest(sessionDirPath, SEALED_SESSION_EXT);
  if (!path) return undefined;
  const lines = await readSealedLines(path);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.meta.t !== "message" || line.meta.r !== "assistant") continue;
    const [entry] = await openLines([line], sessionId);
    return (entry as { message?: { content?: unknown } }).message?.content;
  }
  return undefined;
}
