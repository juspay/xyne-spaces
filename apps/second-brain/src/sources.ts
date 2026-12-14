import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import YAML from "yaml";
import { CONFIG } from "./config.js";
import { ensureFolderPath, expandFolderIds, folderSegments } from "./folders.js";
import { HttpError, appendLog, ensureBrain, readState, updateState, type SourceState } from "./store.js";
import { SOURCE_SCHEMA, feedDoc, vespaDocId } from "./vespa.js";

const TEXT_EXTS = new Set([
  ".md", ".markdown", ".txt", ".text", ".rst", ".org", ".csv", ".tsv", ".json", ".jsonl", ".yaml", ".yml",
  ".xml", ".log", ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".rs", ".java", ".kt", ".rb", ".sh", ".sql",
  ".c", ".h", ".cpp", ".hpp", ".cs", ".swift", ".toml", ".ini",
]);
const HTML_EXTS = new Set([".html", ".htm"]);

export interface SourceMeta {
  sourceId: string;
  sha256: string;
  title: string;
  origin: string;
  mimeType: string;
  ingestedAt: string;
  /** Folders this source was uploaded into (brain_folder docIds). Same content in two folders = one source in both. */
  folderIds?: string[];
  /** Where it came from when not a plain upload, e.g. "spaces". */
  connector?: string;
  /** Id in the original system (a Spaces thread id). */
  externalId?: string;
  /** Link back to the original. */
  url?: string;
  /** Precise 2–3 sentence summary, written by the compile agent (see search-precision). */
  summary?: string;
  ticketId?: string;
  callId?: string;
  participants?: string[];
  /** Exact strings people search for (ticket keys, error codes), set by the compile agent. */
  identifiers?: string[];
  /** When the original was created (thread start); builds run in this order. */
  createdAt?: string;
  /** People in the source by their id in the original system, with what they did there (see people-job). */
  people?: SourcePerson[];
}

export interface SourcePerson {
  id: string;
  name: string;
  /** started · replied · ticket-assignee · ticket-creator · call-participant */
  roles: string[];
}

/** Order sources the way they happened, so later sources build on pages from earlier ones. */
export function sourceTime(m: Pick<SourceMeta, "createdAt" | "ingestedAt">): string {
  return m.createdAt || m.ingestedAt;
}

/** Ticket keys like XYNE-17198 found in the text, plus the agent's identifiers. */
export function sourceIdentifiers(meta: SourceMeta, text: string): string[] {
  const keys = text.match(/\b[A-Z][A-Z0-9]{1,15}-\d{1,7}\b/g) ?? [];
  return [...new Set([...(meta.ticketId ? [meta.ticketId] : []), ...keys, ...(meta.identifiers ?? [])].map((k) => k.toLowerCase()))].slice(0, 100);
}

/** Extra metadata a connector passes along with the text. */
export type SourceExtras = Pick<SourceMeta, "connector" | "externalId" | "url" | "ticketId" | "callId" | "participants" | "createdAt" | "people"> & {
  title?: string;
  /** Kind of the leaf folder created for this source, e.g. "channel". */
  folderKind?: string;
};

export interface SourceInfo extends SourceMeta {
  state: SourceState;
  lines: number;
}

export function isSupported(fileName: string): boolean {
  const ext = extname(fileName).toLowerCase();
  return TEXT_EXTS.has(ext) || HTML_EXTS.has(ext);
}

/** Convert an uploaded file to the text stored in raw/. Returns null for unsupported types. */
export function toText(fileName: string, bytes: Buffer): { text: string; mimeType: string } | null {
  const ext = extname(fileName).toLowerCase();
  if (!TEXT_EXTS.has(ext) && !HTML_EXTS.has(ext)) return null;
  if (bytes.includes(0)) return null; // binary
  const raw = bytes.toString("utf8").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  if (HTML_EXTS.has(ext)) return { text: htmlToText(raw), mimeType: "text/html" };
  return { text: raw, mimeType: ext === ".md" || ext === ".markdown" ? "text/markdown" : "text/plain" };
}

export function htmlToText(html: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n: string, t: string) => `\n\n${"#".repeat(Number(n))} ${t.trim()}\n\n`)
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/ul|\/ol|\/table|\/section|\/article)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return entities[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim() + "\n";
}

function titleFor(text: string, fileName: string): string {
  const h1 = /^#\s+(.+)$/m.exec(text)?.[1]?.trim();
  if (h1) return h1.slice(0, 200);
  return basename(fileName, extname(fileName)).replace(/[-_]+/g, " ").trim() || fileName;
}

export interface Chunk {
  text: string;
  span: string;
}

const CHUNK_WORDS = 450;

/**
 * Split a raw source on markdown headings, then on paragraphs when a section is long.
 * Each chunk starts with "title > heading path" so it keeps its context when retrieved alone.
 */
export function chunkSource(text: string, title: string): Chunk[] {
  const lines = text.split("\n");
  const chunks: Chunk[] = [];
  const headings: string[] = [];
  let buf: string[] = [];
  let start = 1;
  let words = 0;

  const flush = (endLine: number) => {
    const body = buf.join("\n").trim();
    if (body) {
      const parts = [title, ...headings.filter(Boolean)];
      const path = parts.filter((h, i) => i === 0 || h.toLowerCase() !== parts[i - 1]!.toLowerCase()).join(" > ");
      chunks.push({ text: `${path}\n\n${body}`, span: `L${start}-${endLine}` });
    }
    buf = [];
    words = 0;
  };

  lines.forEach((line, i) => {
    const lineNo = i + 1;
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush(lineNo - 1);
      const level = h[1]!.length;
      headings.length = Math.max(0, level - 1);
      headings[level - 1] = h[2]!.trim();
      start = lineNo;
      buf.push(line);
      return;
    }
    if (buf.length === 0) start = lineNo;
    buf.push(line);
    words += line.split(/\s+/).filter(Boolean).length;
    if (words >= CHUNK_WORDS && line.trim() === "") flush(lineNo);
    else if (words >= CHUNK_WORDS * 1.5) flush(lineNo);
  });
  flush(lines.length);
  return chunks;
}

function metaPath(rawDir: string, sourceId: string): string {
  return join(rawDir, `${sourceId}.meta.yaml`);
}

export function readMeta(userId: string, sourceId: string): SourceMeta | null {
  const p = ensureBrain(userId);
  const file = metaPath(p.raw, sourceId);
  if (!existsSync(file)) return null;
  return YAML.parse(readFileSync(file, "utf8")) as SourceMeta;
}

/** Rewrite a source's metadata (never its raw text) and re-index it. */
export async function updateMeta(userId: string, sourceId: string, patch: Partial<Pick<SourceMeta, "title" | "summary" | "identifiers">>): Promise<SourceMeta> {
  const meta = readMeta(userId, sourceId);
  if (!meta) throw new HttpError(404, `No source ${sourceId}`);
  const next: SourceMeta = { ...meta, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  writeFileSync(metaPath(ensureBrain(userId).raw, sourceId), YAML.stringify(next));
  await indexSource(userId, next, readRaw(userId, sourceId));
  return next;
}

export function readRaw(userId: string, sourceId: string): string {
  return readFileSync(join(ensureBrain(userId).raw, `${sourceId}.md`), "utf8");
}

/** Store an uploaded file in raw/ (never modified afterwards) and index it in Vespa. */
export async function addSource(
  userId: string,
  origin: string,
  bytes: Buffer,
  extras: SourceExtras = {},
): Promise<{ sourceId: string; title: string; duplicate: boolean; folderId: string | null; foldersChanged: boolean }> {
  const converted = toText(origin, bytes);
  if (!converted) throw new HttpError(415, `Unsupported file type: ${origin}`);
  if (!converted.text.trim()) throw new HttpError(422, `File is empty: ${origin}`);

  const sha256 = createHash("sha256").update(converted.text).digest("hex");
  const sourceId = `s_${sha256.slice(0, 12)}`;
  const p = ensureBrain(userId);
  const folder = await ensureFolderPath(userId, folderSegments(origin), extras.folderKind);
  const folderId = folder?.docId ?? null;
  const rawFile = join(p.raw, `${sourceId}.md`);

  if (existsSync(rawFile)) {
    const meta = readMeta(userId, sourceId)!;
    // Fill in connector fields an older import did not record (never overwrite the agent's title).
    const { title: _t, folderKind: _k, ...fill } = extras;
    let filled = false;
    for (const [k, v] of Object.entries(fill)) {
      if (v !== undefined && v !== "" && (meta as unknown as Record<string, unknown>)[k] === undefined) {
        (meta as unknown as Record<string, unknown>)[k] = v;
        filled = true;
      }
    }
    if (filled) writeFileSync(metaPath(p.raw, sourceId), YAML.stringify(meta));
    const known = meta.folderIds ?? [];
    if (!folderId || known.includes(folderId)) {
      return { sourceId, title: meta.title, duplicate: true, folderId, foldersChanged: false };
    }
    // Same content uploaded into another folder: one source, listed in both folders.
    meta.folderIds = [...known, folderId];
    writeFileSync(metaPath(p.raw, sourceId), YAML.stringify(meta));
    await indexSource(userId, meta, converted.text);
    return { sourceId, title: meta.title, duplicate: true, folderId, foldersChanged: true };
  }

  const { title, folderKind: _kind, ...rest } = extras;
  const meta: SourceMeta = {
    ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== "")),
    sourceId,
    sha256,
    title: title?.trim() || titleFor(converted.text, origin),
    origin,
    mimeType: converted.mimeType,
    ingestedAt: new Date().toISOString(),
    folderIds: folderId ? [folderId] : [],
  };
  writeFileSync(rawFile, converted.text);
  writeFileSync(metaPath(p.raw, sourceId), YAML.stringify(meta));
  updateState(userId, (s) => {
    s.sources[sourceId] = { status: "pending" };
  });
  appendLog(userId, "ingest", meta.title, [`source ${sourceId} from ${origin}`]);
  await indexSource(userId, meta, converted.text);
  return { sourceId, title: meta.title, duplicate: false, folderId, foldersChanged: false };
}

export async function indexSource(userId: string, meta: SourceMeta, text: string): Promise<void> {
  const chunks = chunkSource(text, meta.title);
  await feedDoc(SOURCE_SCHEMA, vespaDocId(userId, meta.sourceId), {
    sourceId: meta.sourceId,
    ownerId: userId,
    orgId: CONFIG.orgId,
    workspaceId: CONFIG.workspaceId,
    title: meta.title,
    synopsis: meta.summary ?? "",
    identifiers: sourceIdentifiers(meta, text),
    origin: meta.origin,
    mimeType: meta.mimeType,
    contentHash: meta.sha256,
    chunks: chunks.map((c) => c.text),
    chunkSpans: chunks.map((c) => c.span),
    folderIds: expandFolderIds(userId, meta.folderIds ?? []),
    ingestedAt: Date.parse(meta.ingestedAt) || Date.now(),
  });
}

export function listSourceIds(userId: string): string[] {
  const p = ensureBrain(userId);
  return readdirSync(p.raw)
    .filter((f) => /^s_[0-9a-f]{12}\.md$/.test(f))
    .map((f) => f.slice(0, -3))
    .sort();
}

/** Parsed metadata and line counts by file, reused until the .meta.yaml changes (raw files never do). */
const listCache = new Map<string, { mtimeMs: number; meta: SourceMeta; lines: number }>();

export function listSources(userId: string): SourceInfo[] {
  const state = readState(userId);
  const rawDir = ensureBrain(userId).raw;
  return listSourceIds(userId)
    .map((id) => {
      const key = `${userId}/${id}`;
      let mtimeMs: number;
      try {
        mtimeMs = statSync(metaPath(rawDir, id)).mtimeMs;
      } catch {
        return null;
      }
      let hit = listCache.get(key);
      if (!hit || hit.mtimeMs !== mtimeMs) {
        const meta = readMeta(userId, id);
        if (!meta) return null;
        hit = { mtimeMs, meta, lines: hit?.lines ?? readRaw(userId, id).split("\n").length };
        listCache.set(key, hit);
      }
      return { ...hit.meta, state: state.sources[id] ?? { status: "pending" as const }, lines: hit.lines };
    })
    .filter((s): s is SourceInfo => s !== null)
    .sort((a, b) => b.ingestedAt.localeCompare(a.ingestedAt));
}
