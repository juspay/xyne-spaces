/**
 * Stored agent texts (the data plane's plane/texts.rs): a column holds `⟦text:t_<24 hex>⟧` (the
 * active version) or `⟦text:t_<24 hex>@<n>⟧` (one version), never the text. A key is the marker's
 * inside, `t_…` or `t_…@n`, as texts/open-for takes and answers it. Distinct from a run's
 * references, `⟦ref:r_<24 hex>⟧` (plane/refs.rs), so no ref reader ever touches a text. Pure:
 * claw-auth, the runtime and browsers share both kinds' helpers here.
 */

const TEXT_ID = "t_[0-9a-f]{24}";
const TEXT_PATTERN = `⟦text:(${TEXT_ID})(?:@([1-9][0-9]{0,8}))?⟧`;
export const TEXT_MARKER_START = "⟦text:";
/** Every text marker in a string: group 1 the id, group 2 the version when pinned. */
export const TEXT_MARKER_RE = new RegExp(TEXT_PATTERN, "g");
const WHOLE_RE = new RegExp(`^${TEXT_PATTERN}$`);
const ID_RE = new RegExp(`^${TEXT_ID}$`);
const KEY_RE = new RegExp(`^${TEXT_ID}(?:@[1-9][0-9]{0,8})?$`);
const MAX_VERSION = 999_999_999;

export const isTextId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);

/** True when `v` is a marker's key: `t_…` or `t_…@n`. */
export const isTextKey = (v: unknown): v is string => typeof v === "string" && KEY_RE.test(v);

/** True when `v` is exactly one text marker (no whitespace around it). */
export const isTextMarker = (v: unknown): v is string => typeof v === "string" && WHOLE_RE.test(v);

/** The marker for text `id`: its active version, or `version` pinned. Throws on a bad id or version. */
export function textMarker(id: string, version?: number): string {
  if (!isTextId(id)) throw new Error("not a text id");
  if (version === undefined) return `⟦text:${id}⟧`;
  if (!Number.isInteger(version) || version < 1 || version > MAX_VERSION) throw new Error("not a text version");
  return `⟦text:${id}@${version}⟧`;
}

/** The id and pinned version of a whole marker, else undefined. */
export function parseTextMarker(v: unknown): { id: string; version?: number } | undefined {
  const m = typeof v === "string" ? WHOLE_RE.exec(v) : null;
  if (!m) return undefined;
  return m[2] ? { id: m[1]!, version: Number(m[2]) } : { id: m[1]! };
}

/** Each string inside `value` (strings, arrays, object values). */
function eachString(value: unknown, fn: (s: string) => void): void {
  if (typeof value === "string") fn(value);
  else if (Array.isArray(value)) for (const v of value) eachString(v, fn);
  else if (value && typeof value === "object") for (const v of Object.values(value)) eachString(v, fn);
}

/** A copy of `value` with each string inside it replaced by `fn`'s answer. */
function mapStrings(value: unknown, fn: (s: string) => string): unknown {
  if (typeof value === "string") return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
  return value;
}

/** The distinct insides of `start…⟧` markers matching `re` in every string inside `value`, in first-seen order. */
function collect(value: unknown, start: string, re: RegExp): string[] {
  const keys = new Set<string>();
  eachString(value, (s) => {
    if (s.includes(start)) for (const m of s.matchAll(re)) keys.add(m[0].slice(start.length, -1));
  });
  return [...keys];
}

/** `value` with each marker whose inside is in `texts` replaced by its text, written as `into` says for the string it is in; other markers stay as they are. */
function fill<T>(value: T, start: string, re: RegExp, texts: ReadonlyMap<string, string>, into: (s: string) => (text: string) => string = () => (text) => text): T {
  return mapStrings(value, (s) => {
    if (!s.includes(start)) return s;
    const written = into(s);
    return s.replace(re, (m) => {
      const text = texts.get(m.slice(start.length, -1));
      return text === undefined ? m : written(text);
    });
  }) as T;
}

/** The distinct marker keys (`t_…` or `t_…@n`) in every string inside `value`, in first-seen order. */
export const collectTextMarkers = (value: unknown): string[] => collect(value, TEXT_MARKER_START, TEXT_MARKER_RE);

/** `value` with each marker whose key is in `texts` replaced by its text; other markers stay as they are. */
export const fillTextMarkers = <T>(value: T, texts: ReadonlyMap<string, string>): T => fill(value, TEXT_MARKER_START, TEXT_MARKER_RE, texts);

const REF_ID = "r_[0-9a-f]{24}";
const REF_PATTERN = `⟦ref:(${REF_ID})⟧`;
export const REF_MARKER_START = "⟦ref:";
/** Every reference marker in a string: group 1 the id. */
export const REF_MARKER_RE = new RegExp(REF_PATTERN, "g");
const REF_WHOLE_RE = new RegExp(`^${REF_PATTERN}$`);
const REF_ID_RE = new RegExp(`^${REF_ID}$`);
const ANY_MARKER_RE = new RegExp(`${REF_PATTERN}|${TEXT_PATTERN}`, "g");

/**
 * The conversation id a person's Digital Twin rows are sealed under (proposed memories, pipeline
 * events). No chat has it: the owner opens them with POST /digital-twin/twin-memory/open.
 */
export const TWIN_TEXTS_CONVERSATION = "twin-memory";

/** A finished run's answer that can't be opened any more. The run isn't started again. */
export const ANSWER_NOT_KEPT =
  "I finished this, but my answer was lost before I could send it. What I did is done, so please ask me for the result instead of sending the request again.";

/** How a run ends whose answer can't be sealed, as its error and as what the person reads. The run isn't started again. */
export const ANSWER_NOT_SEALED = "I finished this, but my answer could not be sent. I won't run it again, so nothing is done twice.";

/** The answer of a run that only delivered files, when its own words can't be sealed. */
export const FILES_ONLY_ANSWER = "Here you go.";

export const isRefId = (v: unknown): v is string => typeof v === "string" && REF_ID_RE.test(v);

/** The id when `v` is exactly one reference marker (no whitespace around it), else undefined. */
export const refIdOf = (v: unknown): string | undefined => (typeof v === "string" ? REF_WHOLE_RE.exec(v)?.[1] : undefined);

/** The distinct reference ids in every string inside `value`, in first-seen order. */
export const collectRefMarkers = (value: unknown): string[] => collect(value, REF_MARKER_START, REF_MARKER_RE);

/** True when `s` is a JSON object or array as text. */
function isJsonText(s: string): boolean {
  if (!/^\s*[{[]/.test(s)) return false;
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/** `text` as it stands inside a JSON string: quotes, backslashes and line breaks escaped. */
const inJson = (text: string): string => JSON.stringify(text).slice(1, -1);

/**
 * `value` with each marker whose id is in `texts` replaced by its text; other markers stay as they
 * are. A string that is JSON (an answer in an agent's output format) stays that JSON, its strings filled.
 */
export const fillRefMarkers = <T>(value: T, texts: ReadonlyMap<string, string>): T =>
  fill(value, REF_MARKER_START, REF_MARKER_RE, texts, (s) => (isJsonText(s) ? inJson : (text) => text));

/** True when a string inside `value` holds the start of a marker of either kind. */
export function hasAnyMarker(value: unknown): boolean {
  let found = false;
  eachString(value, (s) => void (found ||= s.includes(REF_MARKER_START) || s.includes(TEXT_MARKER_START)));
  return found;
}

const SEALED_TEXT_START = "sealed:";
const SEALED_TEXT_RE = new RegExp(`${SEALED_TEXT_START}(${REF_ID})`, "g");
const SEALED_TEXT_WHOLE_RE = new RegExp(`^${SEALED_TEXT_START}${REF_ID}$`);
/** What stands on an approval card for a text this screen can't open. */
export const SEALED_TEXT_NOTE = "(open Claw on the web to read this)";

/** A reference as an approval card carries it (tools/own-write-tools.ts): no marker, so nothing on the way fills or refuses it. */
export const sealedText = (id: string): string => `${SEALED_TEXT_START}${id}`;
export const isSealedText = (v: unknown): v is string => typeof v === "string" && SEALED_TEXT_WHOLE_RE.test(v);
/** `value` with each card text as the reference marker it stands for. */
export const sealedTextMarkers = <T>(value: T): T => mapStrings(value, (s) => s.replace(SEALED_TEXT_RE, "⟦ref:$1⟧")) as T;
export function hasSealedText(value: unknown): boolean {
  let found = false;
  eachString(value, (s) => void (found ||= s.search(SEALED_TEXT_RE) >= 0));
  return found;
}
const FENCE_OR_SEALED_RE = new RegExp(`^(\`{3,})(\\w*)\\n([\\s\\S]*?)\\n\\1$|${SEALED_TEXT_RE.source}`, "gm");

/**
 * `value` with its card texts as `open` reads them (their markers, in the same order; a marker it
 * can't open comes back as it was, and stays sealed here). `show` writes each text for display.
 * A code block that holds one gets a fence none of its text can close.
 */
export async function openSealedTexts<T>(value: T, open: (markers: string[]) => Promise<string[]>, show = (text: string): string => text): Promise<T> {
  const ids = new Set<string>();
  eachString(value, (s) => { for (const m of s.matchAll(SEALED_TEXT_RE)) ids.add(m[1]!); });
  const markers = [...ids].map((id) => `⟦ref:${id}⟧`);
  if (markers.length === 0) return value;
  const opened = await open(markers);
  const texts = new Map([...ids].flatMap((id, i) => (opened[i] === undefined || opened[i] === markers[i] ? [] : [[sealedText(id), opened[i]] as const])));
  const filled = (s: string): string => s.replace(SEALED_TEXT_RE, (whole) => (texts.has(whole) ? show(texts.get(whole)!) : whole));
  return mapStrings(value, (s) =>
    s.replace(FENCE_OR_SEALED_RE, (whole, _fence: string | undefined, lang: string | undefined, inner: string | undefined) => {
      if (inner === undefined) return filled(whole);
      if (inner.search(SEALED_TEXT_RE) < 0) return whole;
      const text = filled(inner);
      const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
      return `${fence}${lang}\n${text}\n${fence}`;
    }),
  ) as T;
}

/** `value` with `note` for each card text. */
export const withoutSealedTexts = <T>(value: T, note = SEALED_TEXT_NOTE): T => mapStrings(value, (s) => s.replace(SEALED_TEXT_RE, note)) as T;

/** An input's props for a text: one that couldn't be opened stays empty and read-only, while the page keeps its marker. */
export const textInput = (text: string, readOnly = false): { value: string; readOnly: boolean } => (hasAnyMarker(text) ? { value: "", readOnly: true } : { value: text, readOnly });

/** `text.slice(start, end)`, except a marker (either kind) the cut would split is left out whole. */
export function sliceOutsideMarkers(text: string, start: number, end: number = text.length): string {
  const at = (i: number) => (i < 0 ? Math.max(0, text.length + i) : Math.min(i, text.length));
  let s = at(start);
  let e = at(end);
  for (const m of text.matchAll(ANY_MARKER_RE)) {
    const a = m.index;
    const b = a + m[0].length;
    if (a < s && s < b) s = b;
    if (a < e && e < b) e = a;
  }
  return e > s ? text.slice(s, e) : "";
}

/** True when `text` holds only markers (either kind) and whitespace, or nothing: no stored text of its own. */
export function isRefsOnly(text: string): boolean {
  return text.replace(ANY_MARKER_RE, "").trim() === "";
}

/** True for a stored answer: only markers, or a JSON object or list whose every text is only markers (an agent's output format keeps keys, numbers and yes/no values). */
export function isSealedAnswer(text: string): boolean {
  if (isRefsOnly(text)) return true;
  if (!isJsonText(text)) return false;
  let sealed = true;
  eachString(JSON.parse(text), (s) => void (sealed &&= isRefsOnly(s)));
  return sealed;
}

/**
 * MCP metadata the data plane sealed as JSON (claw-encryption plane/tool.rs `seal_meta`):
 * citation records, a pending write action, a generated file, debug, as `{ sealedJson: "⟦ref:r_…⟧" }`.
 */
export interface SealedJson {
  sealedJson: string;
}

export function isSealedJson(v: unknown): v is SealedJson {
  return !!v && typeof v === "object" && typeof (v as { sealedJson?: unknown }).sealedJson === "string";
}

/** The ref ids of every sealed JSON inside `value`. */
export function sealedJsonIds(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (isSealedJson(v)) {
    const id = refIdOf(v.sealedJson);
    if (id) out.add(id);
  } else if (Array.isArray(v)) v.forEach((x) => sealedJsonIds(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => sealedJsonIds(x, out));
  return out;
}

/** A sealed JSON → its opened text parsed as JSON; one not opened (or not JSON) stays. */
export function fillSealedJson(v: unknown, texts: ReadonlyMap<string, string>): unknown {
  if (isSealedJson(v)) {
    const text = texts.get(refIdOf(v.sealedJson) ?? "");
    if (text === undefined) return v;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return v;
    }
  }
  if (Array.isArray(v)) return v.map((x) => fillSealedJson(x, texts));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillSealedJson(x, texts)]));
  return v;
}
