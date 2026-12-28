// A brain source is a text file in the brain's `sources/` folder: an upload, or a call the build run
// wrote. Ported from apps/second-brain/src/sources.ts (the pure parts).

/** File types a person may add to their brain in v1 (decided 2026-12-16): text and Markdown only. */
export const BRAIN_UPLOAD_EXTS = new Set([".md", ".markdown", ".txt", ".text"]);
/** At most 1 MB per uploaded file (decided 2026-12-16). */
export const BRAIN_UPLOAD_MAX_BYTES = 1024 * 1024;

const extOf = (fileName: string): string => {
  const m = /(\.[^./\\]+)$/.exec(fileName.toLowerCase());
  return m ? m[1]! : "";
};

const baseName = (fileName: string): string => fileName.split(/[/\\]/).pop()!.replace(/\.[^.]+$/, "");

/** Why a file can't go into a brain, or null when it can. */
export function uploadProblem(fileName: string, size: number): string | null {
  if (!BRAIN_UPLOAD_EXTS.has(extOf(fileName))) return `Only .txt and .md files can go into your brain for now (got "${fileName}")`;
  if (size > BRAIN_UPLOAD_MAX_BYTES) return `"${fileName}" is ${Math.ceil(size / 1024)} KB; the limit is 1 MB`;
  return null;
}

/** The text of an uploaded file, or null when it isn't a text or Markdown file. */
export function toText(fileName: string, bytes: Uint8Array): { text: string; mimeType: string } | null {
  const ext = extOf(fileName);
  if (!BRAIN_UPLOAD_EXTS.has(ext)) return null;
  if (bytes.includes(0)) return null; // binary
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "").replace(/\r\n?|[\u2028\u2029]/g, "\n");
  return { text, mimeType: ext === ".md" || ext === ".markdown" ? "text/markdown" : "text/plain" };
}

/** A source's title: its first `# heading`, else the file name. */
export function titleFor(text: string, fileName: string): string {
  const h1 = /^#[ \t]+(\S.*)$/m.exec(text)?.[1]?.trim();
  if (h1) return h1.slice(0, 200);
  return baseName(fileName).replace(/[-_]+/g, " ").trim() || fileName;
}

/** Ticket keys like XYNE-17198 in the text, plus the given identifiers, lowercased. */
export function sourceIdentifiers(text: string, extra: string[] = []): string[] {
  const keys = text.match(/\b[A-Z][A-Z0-9]{1,15}-\d{1,7}\b/g) ?? [];
  return [...new Set([...keys, ...extra].map((k) => k.toLowerCase()))].slice(0, 100);
}

export interface Chunk {
  text: string;
  /** `L<from>-<to>`: the lines of the source it covers. */
  span: string;
}

const CHUNK_WORDS = 450;

/**
 * Split a source on markdown headings, then on paragraphs when a section is long. Each chunk starts with
 * "title > heading path" so it keeps its context when retrieved alone.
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
    // The rest of the line is cut off, not matched: an upload can have one line of 1 MB.
    const h = /^(#{1,6})[ \t]/.exec(line);
    if (h) {
      flush(lineNo - 1);
      const level = h[1]!.length;
      headings.length = Math.max(0, level - 1);
      headings[level - 1] = line.slice(h[0].length).trim();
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
