/** The answer as a finished run's record holds it (storage.ts gcsUploadResultMarker), and as a replay sends it. */
import { errorText, sealReplyTexts } from "./data-plane.js";
import { createLogger } from "./logger.js";

const log = createLogger("result-record");

/** What a replay says when the record holds no answer: the run is not started again, as what it did is done. */
export const ANSWER_NOT_KEPT =
  "I finished this, but my answer was lost before I could send it. What I did is done, so please ask me for the result instead of sending the request again.";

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

/**
 * The record's `result`: the answer's markers as they are and the text between them sealed, so it
 * reveals to the same answer; JSON stays JSON, with its texts sealed one by one. Left out
 * when it can't be sealed: the record still says the run finished.
 */
export async function recordedAnswer(answer: string): Promise<{ result?: string }> {
  try {
    const json = jsonWithMarkers(answer);
    if (json) return { result: JSON.stringify(await sealReplyTexts(json), null, 2) };
    const pieces = answer.split(MARKERS);
    const texts = await sealReplyTexts(pieces.filter((_, i) => i % 2 === 0));
    return { result: pieces.map((piece, i) => (i % 2 === 0 ? texts[i / 2] : piece)).join("") };
  } catch (err) {
    log.warn(`the run's record holds no answer: ${errorText(err)}`);
    return {};
  }
}
