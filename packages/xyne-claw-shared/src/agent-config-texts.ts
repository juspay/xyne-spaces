/**
 * The texts inside `Agent.config`. Each is a stored text of its own (the data plane's
 * plane/texts.rs, kind `agent-setting`, slot `agents/<agentId>/setting/<key>`); the config holds
 * its marker. The rest of the config stays readable: names, ids, switches, numbers, and a json
 * output format's schema and template, which the runtime fills in itself. Pure: claw-auth, its
 * database guard and the browsers find the texts here and nowhere else.
 */

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isEmpty = (v: unknown) => v === undefined || v === null || v === "";

/** One text of a config: its slot key, and the object and field that hold it. */
export interface ConfigText {
  key: string;
  holder: Json;
  field: string;
}

/** The settings that are one text each: the key is the setting's name. */
const WHOLE = ["planModePrompt", "designSystem", "verifyResponseCriteria"] as const;
/** The lists whose entries hold texts: a text's key is `<prefix>.<entry id>`, and the field's suffix. */
const LISTS = [
  { list: "skillTriggers", prefix: "trigger", fields: [["prompt", ""]] },
  { list: "promptInjections", prefix: "reminder", fields: [["content", ".content"], ["label", ".label"]] },
] as const;
const TEMPLATE = "outputFormat.template";

const ENTRY_ID = "[A-Za-z0-9_-]{1,64}";
const ENTRY_ID_RE = new RegExp(`^${ENTRY_ID}$`);
const KEYS_RE = LISTS.flatMap((l) => l.fields.map(([, suffix]) => new RegExp(`^${l.prefix}\\.${ENTRY_ID}${suffix.replace(".", "\\.")}$`)));

/** Whether `key` names a text a config can hold. */
export const isConfigTextKey = (key: string): boolean => key === TEMPLATE || (WHOLE as readonly string[]).includes(key) || KEYS_RE.some((re) => re.test(key));

/** A list entry holds a text and has no id of its own to name it by. */
export class ConfigEntryIdError extends Error {}

/**
 * The texts of `config`, in place: `holder[field]` is the text, its marker, or what a save sends
 * for it. Throws a ConfigEntryIdError for a list entry with a text and no id of its own.
 */
export const configTexts = (config: unknown): ConfigText[] => textFields(config).filter((t) => !isEmpty(t.holder[t.field]));

/** The places in `config` that hold an empty text: a copy's, until its own texts are stored. */
export const emptyConfigTexts = (config: unknown): ConfigText[] => textFields(config).filter((t) => t.holder[t.field] === "");

function textFields(config: unknown): ConfigText[] {
  if (!isObject(config)) return [];
  const out: ConfigText[] = [];
  for (const key of WHOLE) out.push({ key, holder: config, field: key });
  const format = config["outputFormat"];
  if (isObject(format) && format["type"] === "markdown") out.push({ key: TEMPLATE, holder: format, field: "template" });
  for (const { list, prefix, fields } of LISTS) {
    const seen = new Set<string>();
    const entries = config[list];
    for (const entry of Array.isArray(entries) ? (entries as unknown[]) : []) {
      if (!isObject(entry)) continue;
      const id = entry["id"];
      const named = typeof id === "string" && ENTRY_ID_RE.test(id) && !seen.has(id);
      const bare = fields.every(([field]) => isEmpty(entry[field]));
      if (bare && !named) continue;
      if (!named) throw new ConfigEntryIdError(`${list}: each entry needs an id of its own`);
      if (!bare) seen.add(id);
      for (const [field, suffix] of fields) out.push({ key: `${prefix}.${id}${suffix}`, holder: entry, field });
    }
  }
  return out;
}

/** The template an editor shows when the output format is switched to `type`: the stored one of that type, never the other's. */
export function outputTemplateFor(config: unknown, type: string): string {
  const format = isObject(config) ? config["outputFormat"] : undefined;
  const template = isObject(format) && format["type"] === type ? format["template"] : undefined;
  return typeof template === "string" ? template : "";
}

/** Which state of an agent's config this is; claw-auth names it anew on every change. */
export function configRevision(config: unknown): string | undefined {
  const revision = isObject(config) ? config["revision"] : undefined;
  return typeof revision === "string" && revision ? revision : undefined;
}

/** A copy of `config` whose list entries all have an id: `newId` names the ones without. */
export function withEntryIds(config: Json, newId: () => string): Json {
  const out = { ...config };
  for (const { list } of LISTS) {
    const entries = out[list];
    if (Array.isArray(entries)) out[list] = entries.map((e: unknown) => (isObject(e) && !e["id"] ? { ...e, id: newId() } : e));
  }
  return out;
}
