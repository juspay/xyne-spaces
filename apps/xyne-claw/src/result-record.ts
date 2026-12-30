/** A finished run's answer as markers: as its callback carries it, its record holds it (storage.ts gcsUploadResultMarker) and a replay sends it. */
import { errorText, sealReplyTexts } from "./data-plane.js";
import { createLogger } from "./logger.js";

const log = createLogger("result-record");

/** Split by it, a text's odd pieces are its markers. */
const MARKERS = /(⟦(?:ref:r_[0-9a-f]{24}|text:t_[0-9a-f]{24}(?:@\d+)?)⟧)/;

/** The object or list of a JSON answer that holds markers. */
function jsonWithMarkers(answer: string): object | undefined {
  if (!MARKERS.test(answer)) return undefined;
  try {
    const value: unknown = JSON.parse(answer);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Each text's markers as they are and what stands between them sealed, in one call. */
async function sealedTexts(texts: string[]): Promise<string[]> {
  const split = texts.map((text) => text.split(MARKERS));
  const sealed = await sealReplyTexts(split.map((pieces) => pieces.filter((_, i) => i % 2 === 0)));
  return split.map((pieces, n) => pieces.map((piece, i) => (i % 2 === 0 ? sealed[n]![i / 2] : piece)).join(""));
}

/**
 * The answer with its markers as they are and its other text sealed, so it reveals to the same
 * answer; JSON stays JSON, with each of its texts sealed so. Throws when it can't be sealed.
 */
export async function sealedAnswer(answer: string): Promise<string> {
  const json = jsonWithMarkers(answer);
  if (!json) return (await sealedTexts([answer]))[0]!;
  const texts: string[] = [];
  JSON.stringify(json, (_key, v: unknown) => (typeof v === "string" && texts.push(v), v));
  const sealed = await sealedTexts(texts);
  return JSON.stringify(json, (_key, v: unknown) => (typeof v === "string" ? sealed.shift() : v), 2);
}

/** The record's `result`; left out when it can't be sealed: the record still says the run finished. */
export async function recordedAnswer(answer: string): Promise<{ result?: string }> {
  try {
    return { result: await sealedAnswer(answer) };
  } catch (err) {
    log.warn(`the run's record holds no answer: ${errorText(err)}`);
    return {};
  }
}
