/**
 * Saving an agent's config from a browser. The pages hold its texts open, as the person reads them;
 * what goes to claw-auth holds none: an unchanged text is its stored marker, a changed one a sealed
 * box. Both API layers call this for every save that sends a config, whatever it changes. What
 * changed is told from the config as this browser loaded it, never from claw-auth's word at the save.
 */
import { configRevision, configTexts, withEntryIds } from "../src/agent-config-texts";
import { hasAnyMarker, isTextMarker, parseTextMarker } from "../src/text-refs";
import { assertSealable, type NamedText, type SignedTextDelete } from "./device";

type Json = Record<string, unknown>;

export const CONFIG_CHANGED = "These settings changed since you opened them. Reload the page and try again.";

export interface ConfigSealing {
  /** The stored texts by id, and by `t_…@n` for the version they are at; one this browser can't open is missing. */
  open: (ids: string[]) => Promise<ReadonlyMap<string, string>>;
  /** `text` sealed for the agent's setting `key`, whose slot is `slot`. */
  seal: (key: string, text: string, slot: string) => Promise<unknown>;
  /** These texts with the device signature that deletes them. */
  signDelete: (texts: NamedText[]) => Promise<SignedTextDelete>;
}

/** Each agent's config as it came, its markers unopened, by slug and revision. The first one counts. */
const loaded = new Map<string, { id: string; config: Json }>();
const loadedKey = (slug: string, revision: string | undefined) => `${slug}\n${revision ?? ""}`;

/** Keep the configs of the agents in `value`, a reply of claw-auth's before its texts are opened. */
export function rememberConfigs(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(rememberConfigs);
  if (typeof value !== "object" || value === null) return;
  const { id, slug, config, data } = value as Json;
  if (data) rememberConfigs(data);
  if (typeof id !== "string" || typeof slug !== "string" || typeof config !== "object") return;
  const key = loadedKey(slug, configRevision(config));
  if (!loaded.has(key)) loaded.set(key, { id, config: structuredClone((config ?? {}) as Json) });
}

/** `next`, a page's config of agent `slug`, as a save sends it. `stored` is the config claw-auth has now: a page made on another one is refused. */
export async function sealAgentConfig(slug: string, next: Json, stored: unknown, io: ConfigSealing): Promise<{ config: Json; textDelete?: SignedTextDelete }> {
  const agent = loaded.get(loadedKey(slug, configRevision(next)));
  if (!agent || configRevision(stored) !== configRevision(next)) throw new Error(CONFIG_CHANGED);
  const slot = (key: string) => `agents/${agent.id}/setting/${key}`;
  const config = structuredClone(withEntryIds(next, () => crypto.randomUUID()));
  const texts = configTexts(config);
  for (const { key, holder, field } of texts) assertSealable("agent-setting", holder[field], key);
  // A json output format stays readable, so a text can't move into it.
  if (hasAnyMarker(withoutTexts(config))) throw new Error("A stored text can't be used in another setting. Reload the page and try again.");

  const ids = new Map<string, string>();
  for (const { key, holder, field } of configTexts(agent.config)) if (isTextMarker(holder[field])) ids.set(key, parseTextMarker(holder[field])!.id);
  const opened = ids.size > 0 ? await io.open([...ids.values()]) : new Map<string, string>();
  for (const { key, holder, field } of texts) {
    const text = holder[field];
    // A marker: this browser couldn't open it, so the page never changed it.
    if (typeof text !== "string" || isTextMarker(text)) continue;
    const id = ids.get(key);
    holder[field] = id && opened.get(id) === text ? `⟦text:${id}⟧` : await io.seal(key, text, slot(key));
  }
  const kept = new Set(texts.map((t) => t.key));
  const removed: NamedText[] = [];
  for (const [key, id] of ids) {
    const version = kept.has(key) ? undefined : versionOf(opened, id);
    if (version !== undefined) removed.push({ id, kind: "agent-setting", slot: slot(key), version });
  }
  return { config, ...(removed.length > 0 ? { textDelete: await io.signDelete(removed) } : {}) };
}

function withoutTexts(config: Json): Json {
  const out = structuredClone(config);
  for (const { holder, field } of configTexts(out)) holder[field] = "";
  return out;
}

/** The version text `id` was opened at. */
function versionOf(opened: ReadonlyMap<string, string>, id: string): number | undefined {
  for (const key of opened.keys()) if (key.startsWith(`${id}@`)) return Number(key.slice(id.length + 1));
  return undefined;
}
