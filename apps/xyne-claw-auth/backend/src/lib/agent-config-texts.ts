/**
 * The texts of an agent's config (xyne-claw-shared/agent-config-texts) as claw-auth stores them:
 * the config holds a marker per text, the data plane the text (kind agent-setting). A save sends
 * a text's own marker back when it didn't change, and a sealed box when it did.
 */
import { randomBytes } from "node:crypto";
import { ConfigEntryIdError, configTexts, emptyConfigTexts, withEntryIds, type ConfigText } from "xyne-claw-shared/agent-config-texts";
import { collectTextMarkers, isTextMarker, parseTextMarker } from "xyne-claw-shared/text-refs";
import { createLogger } from "../logger.js";
import { configChanged } from "./agent-config.js";
import { copyStoredText, DataPlaneError, deleteTexts, storeText, TEXT_AGENT, type PutTextResult, type SignedDelete, type TextActor, type TextSource } from "./data-plane.js";
import { errMsg } from "./errors.js";
import { badRequest } from "./http.js";

const log = createLogger("agent-config-texts");

type Json = Record<string, unknown>;
type AgentRow = { id: string; orgId: string };
type Source = { source: TextSource; base?: number };

/** What a person reads when a text is longer than the data plane keeps for its key (its MAX_UNITS). */
const LIMITS: Record<string, string> = {
  "outputFormat.template": "outputFormat.template is too large (max 16KB)",
  designSystem: "designSystem must be at most 32,000 characters",
};

const row = (agent: AgentRow, key: string) => ({ orgId: agent.orgId, agentId: agent.id, key });

/** The marker `stored` holds per text key. */
function markersOf(stored: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const { key, holder, field } of configTexts(stored)) if (isTextMarker(holder[field])) out.set(key, holder[field]);
  return out;
}

export interface ConfigPlan {
  /** The config to store. A new text is "" in it until storeConfigTexts. */
  config: Json;
  puts: Array<ConfigText & Source>;
  /** The texts the stored config names and this one doesn't. */
  removed: string[];
}

/**
 * What saving `incoming` over `stored` keeps, stores and deletes. A marker is taken only at the key
 * where this agent's stored config has it; `sourceOf` reads any other value, or refuses it.
 */
export function planConfigTexts(stored: unknown, incoming: Json, sourceOf: (value: unknown) => Source): ConfigPlan {
  const config = structuredClone(withEntryIds(incoming, () => randomBytes(8).toString("hex")));
  let texts: ConfigText[];
  try {
    texts = configTexts(config);
  } catch (err) {
    if (err instanceof ConfigEntryIdError) throw badRequest(err.message);
    throw err;
  }
  const kept = markersOf(stored);
  const puts: ConfigPlan["puts"] = [];
  for (const t of texts) {
    const value = t.holder[t.field];
    if (!isTextMarker(value)) puts.push({ ...t, ...sourceOf(value) });
    else if (kept.get(t.key) !== value) throw configChanged();
    // Taken out for the check below, and back in after it.
    t.holder[t.field] = "";
  }
  if (collectTextMarkers(config).length > 0) throw badRequest("A stored text can only be sent back in its own setting");
  const written = new Set(puts.map((p) => p.key));
  for (const t of texts) if (!written.has(t.key)) t.holder[t.field] = kept.get(t.key);
  const keys = new Set(texts.map((t) => t.key));
  return { config, puts, removed: [...kept].filter(([key]) => !keys.has(key)).map(([, marker]) => parseTextMarker(marker)!.id) };
}

/** Store the plan's new texts for `agent`; its config then names them. */
export async function storeConfigTexts(actor: TextActor, agent: AgentRow, plan: ConfigPlan): Promise<void> {
  for (const { key, holder, field, source, base } of plan.puts) {
    try {
      holder[field] = (await storeText(actor, "agent-setting", row(agent, key), source, { base })).marker;
    } catch (err) {
      if (err instanceof DataPlaneError && err.status === 413) throw badRequest(LIMITS[key] ?? `The text of ${key} is too long`, "text-too-long");
      if (err instanceof DataPlaneError && err.reason === "text-changed") throw configChanged();
      throw err;
    }
  }
}

/** Delete the texts the saved config no longer names, as their editor signed it. The save stands without it. */
export async function deleteRemovedTexts(actor: TextActor, plan: ConfigPlan, signed?: SignedDelete): Promise<void> {
  await deleteTexts(actor, plan.removed, signed).catch((err: unknown) => log.warn(`${plan.removed.length} removed config text(s) not deleted: ${errMsg(err)}`));
}

/** `config` with its texts empty: a new row's, until its own are stored. */
export function withoutTexts(config: unknown): Json {
  const out = structuredClone((config ?? {}) as Json);
  for (const { holder, field } of configTexts(out)) holder[field] = "";
  return out;
}

/** The stored config with `marker` as its text `key`, where that is still empty. */
export function withText(stored: Json, key: string, marker: string): Json {
  const config = structuredClone(stored);
  const place = emptyConfigTexts(config).find((t) => t.key === key);
  if (place) place.holder[place.field] = marker;
  return config;
}

/**
 * Give `to`, a provisioned copy of `from` in another org, copies of the texts its config still has
 * empty, made at the data plane. `add` stores each marker as it comes, so a copy that failed goes on
 * where it stopped.
 */
export async function copyConfigTexts(from: AgentRow & { config: unknown }, to: AgentRow & { config: unknown }, add: (key: string, marker: string) => Promise<unknown>): Promise<void> {
  const source = markersOf(from.config);
  for (const { key } of emptyConfigTexts(to.config)) {
    if (!source.has(key)) continue;
    const put = await copyStoredText("agent-setting", row(from, key), row(to, key), "provision");
    if (put) await add(key, put.marker);
  }
}

/** `config` as the code has it, for a seeded agent: each text stored by the server, one a person changed kept (`keep`). */
export async function seedConfigTexts(
  agent: AgentRow & { config: unknown },
  config: Json,
  keep: (what: string, put: Promise<PutTextResult>) => Promise<PutTextResult | undefined>,
): Promise<Json> {
  const out = structuredClone(config);
  const stored = markersOf(agent.config);
  for (const { key, holder, field } of configTexts(out)) {
    const put = storeText({ orgId: agent.orgId, userId: TEXT_AGENT }, "agent-setting", row(agent, key), { plain: String(holder[field]), reason: "seed" }, { ifChanged: stored.has(key) });
    holder[field] = (await keep(key, put))?.marker ?? stored.get(key) ?? "";
  }
  return out;
}
