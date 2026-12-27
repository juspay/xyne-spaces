/**
 * Saving an agent's config from a browser. The pages hold its texts open, as the person reads them;
 * what goes to claw-auth holds none: an unchanged text is its stored marker, a changed one a sealed
 * box. Both API layers call this for every save that sends a config, whatever it changes. What
 * changed is told from the config as this browser loaded it, never from claw-auth's word at the save.
 */
import { configRevision, configTexts, withEntryIds } from "../src/agent-config-texts";
import { BRAIN_BUILD_AGENT_SLUG } from "../src/built-in-agents";
import { collectTextMarkers, hasAnyMarker, isTextMarker, parseTextMarker } from "../src/text-refs";
import { assertSealable, canonicalJson, CONFIG_CHANGED, textSlot, type NamedText, type SignedTextDelete } from "./device";

type Json = Record<string, unknown>;

export { CONFIG_CHANGED };

const MARKER_ELSEWHERE = "A stored text can't be used in another setting. Reload the page and try again.";

export interface ConfigSealing {
  /** The stored texts by id, and by `t_…@n` for the version they are at; one this browser can't open is missing. */
  open: (ids: string[]) => Promise<ReadonlyMap<string, string>>;
  /** `text` sealed for the agent's setting `key`, whose slot is `slot`, on version `base` (null: its first). */
  seal: (key: string, text: string, slot: string, base: number | null | undefined) => Promise<unknown>;
  /** These texts with the device signature that deletes them. */
  signDelete: (texts: NamedText[]) => Promise<SignedTextDelete>;
}

/**
 * Each agent's config as it came, its markers unopened, by slug and revision. The first one counts; a
 * later one of the same revision with another id or other markers is a conflict, and nothing is signed for it.
 */
const loaded = new Map<string, { id: string; config: Json; conflict?: boolean }>();
/** The revision a save left whose settings were stored and some texts not, by the one its page still shows: the page saves again from there. */
const goesOnFrom = new Map<string, string | undefined>();
const loadedKey = (slug: string, revision: string | undefined) => `${slug}\n${revision ?? ""}`;

/** Keep the configs of the agents in `value`, a reply of claw-auth's before its texts are opened. */
export function rememberConfigs(value: unknown): void {
  if (Array.isArray(value)) return value.forEach(rememberConfigs);
  if (typeof value !== "object" || value === null) return;
  const { id, slug, config, data } = value as Json;
  if (data) rememberConfigs(data);
  if (typeof id !== "string" || typeof slug !== "string" || typeof config !== "object") return;
  const key = loadedKey(slug, configRevision(config));
  const known = loaded.get(key);
  if (!known) loaded.set(key, { id, config: structuredClone((config ?? {}) as Json) });
  else if (known.id !== id || named(known.config) !== named(config)) known.conflict = true;
}

/** The stored texts a config names, by where they stand and by the keys they are signed under. */
function named(config: unknown): string {
  let keys: string[];
  try {
    keys = configTexts(config).map(({ key, holder, field }) => `${key}=${String(holder[field])}`);
  } catch {
    keys = ["unnamed"]; // an entry without an id of its own: a save of it is refused
  }
  return [...markers(config), ...keys].sort().join();
}

/** Every stored text a config names, by where it stands. The rest of it may change without a new revision (the routing card). */
function markers(value: unknown, at = ""): string[] {
  if (isTextMarker(value)) return [`${at}=${value}`];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, v]) => markers(v, `${at}/${key}`));
}

/** `next`, a page's config of agent `slug`, as a save sends it. `stored` is the config claw-auth has now: a page made on another one is refused. */
export async function sealAgentConfig(slug: string, next: Json, stored: unknown, io: ConfigSealing): Promise<{ config: Json; textDelete?: SignedTextDelete }> {
  const now = configRevision(stored);
  const from = goesOnFrom.get(loadedKey(slug, configRevision(next)));
  if (from && from === now) next = { ...next, revision: now };
  const agent = loaded.get(loadedKey(slug, now));
  if (!agent || agent.conflict || now !== configRevision(next)) throw new Error(CONFIG_CHANGED);
  // As it came: a marker outside its texts isn't a setting this page showed.
  if (hasAnyMarker(withoutTexts(agent.config))) throw new Error(MARKER_ELSEWHERE);
  const slot = (key: string) => textSlot.agentSetting(agent.id, key);
  const config = structuredClone(withEntryIds(next, () => crypto.randomUUID()));
  const texts = configTexts(config);
  for (const { key, holder, field } of texts) assertSealable("agent-setting", holder[field], key);
  // A json output format stays readable, so a text can't move into it.
  if (hasAnyMarker(withoutTexts(config))) throw new Error(MARKER_ELSEWHERE);

  const ids = new Map<string, string>();
  for (const { key, holder, field } of configTexts(agent.config)) if (isTextMarker(holder[field])) ids.set(key, parseTextMarker(holder[field])!.id);
  const opened = ids.size > 0 ? await io.open([...ids.values()]) : new Map<string, string>();
  for (const { key, holder, field } of texts) {
    const text = holder[field];
    // A marker: this browser couldn't open it, so the page never changed it.
    if (typeof text !== "string" || isTextMarker(text)) continue;
    const id = ids.get(key);
    holder[field] = id && opened.get(id) === text ? `⟦text:${id}⟧` : await io.seal(key, text, slot(key), id ? versionOf(opened, id) : null);
  }
  const kept = new Set(texts.map((t) => t.key));
  const removed: NamedText[] = [];
  for (const [key, id] of ids) {
    const version = kept.has(key) ? undefined : versionOf(opened, id);
    if (version !== undefined) removed.push({ id, kind: "agent-setting", slot: slot(key), version });
  }
  return { config, ...(removed.length > 0 ? { textDelete: await io.signDelete(removed) } : {}) };
}

/** An agent's prompt as a page loaded it, or as claw-auth has it now. */
export type AgentPrompt = { id: string; systemPrompt?: string | null | undefined; activePromptVersion?: number | null | undefined };

/**
 * A save's body with its prompt and config sealed. The prompt goes only when it differs from the one
 * the page `loaded`, and only while that one is still active, by its version here and its text at the data plane. Whether the save stands is
 * checked for both before either is sealed.
 */
export async function sealAgentSave<P extends { config?: Json | undefined; systemPrompt?: string | undefined }>(
  slug: string,
  payload: P,
  loaded: AgentPrompt | undefined,
  read: () => Promise<AgentPrompt & { config: unknown }>,
  io: ConfigSealing & { sealPrompt: (text: string, slot: string, base: number | null) => Promise<unknown> },
): Promise<Omit<P, "config" | "systemPrompt"> & { config?: Json; systemPrompt?: unknown; textDelete?: SignedTextDelete }> {
  const { config, systemPrompt: text, ...rest } = payload;
  const prompt = text !== undefined && text.trim() !== loaded?.systemPrompt?.trim() ? text : undefined;
  if (!config && prompt === undefined) return rest;
  const stored = await read();
  let base: number | null = null;
  if (prompt !== undefined) {
    if (!loaded || stored.id !== loaded.id || (stored.activePromptVersion ?? null) !== (loaded.activePromptVersion ?? null)) throw new Error(CONFIG_CHANGED);
    assertSealable("agent-prompt", prompt);
    const id = parseTextMarker(stored.systemPrompt)?.id;
    if (id) {
      const opened = await io.open([id]);
      const version = versionOf(opened, id);
      if (version === undefined || opened.get(id)!.trim() !== loaded.systemPrompt?.trim()) throw new Error(CONFIG_CHANGED);
      base = version;
    }
  }
  const sealed = config ? await sealAgentConfig(slug, config, stored.config, io) : {};
  return { ...rest, ...sealed, ...(prompt !== undefined ? { systemPrompt: prompt && (await io.sealPrompt(prompt, textSlot.agentPrompt(loaded!.id), base)) } : {}) };
}

/**
 * Saves an agent: `put` sends the sealed body and gives claw-auth's reply, its texts opened. The
 * page goes on from the reply's config only when it holds the settings sent; else from the ones it
 * sent, at the revision they were made on, so that its next save is refused. A built-in agent's reply
 * counts as it is: claw-auth keeps only the model settings of what was sent. Throws the reply's
 * `textsNotSaved`; the page can save again as it is.
 */
export async function saveAgent<P extends { config?: Json | undefined; systemPrompt?: string | undefined }, A extends { config: Json; textsNotSaved?: string }>(
  slug: string,
  payload: P,
  loaded: AgentPrompt | undefined,
  io: Parameters<typeof sealAgentSave>[4] & { read: Parameters<typeof sealAgentSave>[3]; put: (body: object) => Promise<A> },
): Promise<A> {
  // Named here, so that the reply's entries can be told from the ones sent.
  const config = payload.config && withEntryIds(payload.config, () => crypto.randomUUID());
  const saved = await io.put(await sealAgentSave(slug, config ? { ...payload, config } : payload, loaded, io.read, io));
  if (saved.textsNotSaved) {
    if (config && settings(withoutTexts(saved.config)) === settings(withoutTexts(config))) goesOnFrom.set(loadedKey(slug, configRevision(config)), configRevision(saved.config));
    throw new Error(saved.textsNotSaved);
  }
  if (!config || slug === BRAIN_BUILD_AGENT_SLUG) return saved;
  return settings(withMarkersOf(saved.config, config, loadedConfig(slug, saved.config))) === settings(config) ? saved : { ...saved, config };
}

const loadedConfig = (slug: string, config: Json) => loaded.get(loadedKey(slug, configRevision(config)))?.config;

/** `reply` to compare with `sent`: a text whose marker was sent, as this browser couldn't open it, is the marker the reply `came` with. */
function withMarkersOf(reply: Json, sent: Json, came: Json | undefined): Json {
  const unopened = new Set(configTexts(sent).filter((t) => isTextMarker(t.holder[t.field])).map((t) => t.key));
  if (unopened.size === 0) return reply;
  const markers = new Map(configTexts(came).map((t) => [t.key, t.holder[t.field]]));
  const out = structuredClone(reply);
  for (const t of configTexts(out)) if (unopened.has(t.key)) t.holder[t.field] = markers.get(t.key);
  return out;
}

/** A config's settings to compare: not its revision, nor the routing card claw-auth writes. */
const settings = (config: Json): string => canonicalJson({ ...config, revision: null, proactivity: { ...(config["proactivity"] as Json | undefined), generated: null } });

/** A row of an agent's prompt history. `textKey` (`t_…@n`): the text it shows, kept beside the opened one. */
export type PromptVersionRow = { version: number; systemPrompt: string; textKey?: string };

/** The rows as they came, before their texts are opened, each with the key of its own text and no other. */
export const withTextKeys = <R extends PromptVersionRow>(rows: R[]): R[] =>
  rows.map(({ textKey: _, ...row }) => ({ ...row, ...(isTextMarker(row.systemPrompt) ? { textKey: collectTextMarkers(row.systemPrompt)[0]! } : {}) }) as R);

/** The text restoring `row` signs for: the one the row shows, at the row's version. None for a row without a stored text. */
export function restoredText(row: PromptVersionRow): { id: string; version: number } | undefined {
  if (!row.textKey) return undefined;
  const text = parseTextMarker(`⟦text:${row.textKey}⟧`);
  if (text?.version !== row.version) throw new Error(CONFIG_CHANGED);
  return { id: text.id, version: row.version };
}

/** What a page goes on from after its save: the agent as `saved`, but the prompt it `loaded` when the saved one isn't the page's `draft`. */
export function loadedAfterSave<A extends AgentPrompt>(saved: A, loaded: AgentPrompt, draft: string): A {
  if (saved.systemPrompt?.trim() === draft.trim()) return saved;
  return { ...saved, systemPrompt: loaded.systemPrompt, activePromptVersion: loaded.activePromptVersion };
}

/**
 * The config a page goes on from after a server's edit enabled `subagent` on the agent: the one claw-auth
 * has `now`, revision included, when that is all that changed since `loaded`; else `loaded`, so the next save is refused.
 */
export function configWithSubagent(loaded: Json, now: Json, subagent: string): Json {
  const tools = (loaded["tools"] ?? {}) as { subagents?: string[] };
  const expected = { ...loaded, tools: { ...tools, subagents: [...new Set([...(tools.subagents ?? []), subagent])] } };
  return settings(expected) === settings(now) ? now : loaded;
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
