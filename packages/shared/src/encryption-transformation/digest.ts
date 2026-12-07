/**
 * Facts for comparing sealed text without reading it: a SHA-256 digest of the text (equal digests,
 * equal text), and the same of a normalised title for case-insensitive duplicate checks.
 *
 * Synchronous on purpose (extractors are): @noble/hashes, which runs the same in Node, the browser
 * and the encryption service's extractor sidecar.
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

/** SHA-256 of `text` (UTF-8), as lowercase hex. */
export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

/** Digest of the text as stored: equal digests mean equal text. */
export function extractTextDigest(text: string): string {
  return sha256Hex(text);
}

/** Digest of a title as a case-insensitive duplicate check sees it (trimmed, lowercased). */
export function extractTitleKeyDigest(text: string): string {
  return sha256Hex(text.trim().toLowerCase());
}

/** `data-flow-appid="…"` of a message's flow card; null when there is none. */
export function extractFlowAppId(text: string): string | null {
  return /data-flow-appid="([^"]+)"/.exec(text)?.[1] ?? null;
}

/** The target stage of a "moved ticket from "A" to "B"" activity message; null otherwise. */
export function extractStageMoveTo(text: string): string | null {
  return /moved ticket from "(.{1,200})" to "(.{1,200})"/.exec(text.slice(0, 1000))?.[2] ?? null;
}

/** Whether text is HTML (has tags) or markdown (starts with a heading); null when neither. */
export function extractMarkupFormat(text: string): 'html' | 'markdown' | null {
  if (/<[^<>]+>/.test(text)) return 'html';
  if (/^##?\s/.test(text.trim())) return 'markdown';
  return null;
}
