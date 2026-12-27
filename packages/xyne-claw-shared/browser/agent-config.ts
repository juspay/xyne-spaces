/**
 * Saving an agent's config from a browser. The pages hold its texts open, as the person reads them;
 * what goes to claw-auth holds none: an unchanged text is its stored marker, a changed one a sealed
 * box. Both API layers call this for every save that sends a config, whatever it changes.
 */
import { configTexts, withEntryIds } from "../src/agent-config-texts";
import { isTextMarker, parseTextMarker } from "../src/text-refs";

type Json = Record<string, unknown>;

export interface ConfigSealing {
  /** `value` with its markers opened; one this browser can't open stays. */
  open: (value: Record<string, string>) => Promise<Record<string, string>>;
  /** `text` sealed for the agent's setting `key`. */
  seal: (key: string, text: string) => Promise<unknown>;
  /** The device signature that deletes these texts. */
  signDelete: (ids: string[]) => Promise<string>;
}

/** `next`, a page's config, as a save of the agent whose stored config is `stored` (its markers unopened) sends it. */
export async function sealAgentConfig(next: Json, stored: unknown, io: ConfigSealing): Promise<{ config: Json; textDeleteSignature?: string }> {
  const config = structuredClone(withEntryIds(next, () => crypto.randomUUID()));
  const markers: Record<string, string> = {};
  for (const { key, holder, field } of configTexts(stored)) if (isTextMarker(holder[field])) markers[key] = holder[field];
  const opened = Object.keys(markers).length > 0 ? await io.open(markers) : {};
  const texts = configTexts(config);
  for (const { key, holder, field } of texts) {
    const text = holder[field];
    // A marker: this browser couldn't open it, so the page never changed it.
    if (typeof text !== "string" || isTextMarker(text)) continue;
    holder[field] = markers[key] && opened[key] === text ? markers[key] : await io.seal(key, text);
  }
  const kept = new Set(texts.map((t) => t.key));
  const removed = Object.entries(markers).flatMap(([key, marker]) => (kept.has(key) ? [] : [parseTextMarker(marker)!.id]));
  return { config, ...(removed.length > 0 ? { textDeleteSignature: await io.signDelete(removed) } : {}) };
}
