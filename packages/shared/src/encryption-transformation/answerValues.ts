/**
 * Facts read from a remote API's answer (an egress gateway answer): bounded, typed values only,
 * so a contract can never ask for free text back. Anything that is not the expected shape is null.
 */

const EXTERNAL_ID = /^[A-Za-z0-9._:@-]{1,256}$/;
const MAX_URL_LENGTH = 2048;

/** The value when it is identifier-shaped (an event id, a message id); null otherwise. */
export function extractExternalId(raw: string): string | null {
  const value = raw.trim();
  return EXTERNAL_ID.test(value) ? value : null;
}

/** Microsoft Graph ids are base64 (`+`, `/`, `=`); RFC 5322 message ids are `<…@…>`. No spaces, no other punctuation. */
const MESSAGE_REF = /^[A-Za-z0-9._:@=+/<>-]{1,512}$/;

/** The value when it is a mail service's message or conversation reference; null otherwise. */
export function extractMessageRef(raw: string): string | null {
  const value = raw.trim();
  return MESSAGE_REF.test(value) ? value : null;
}

/** The value when it is an https URL of at most MAX_URL_LENGTH characters; null otherwise. */
export function extractHttpsUrl(raw: string): string | null {
  const value = raw.trim();
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

// ── Model answers: facts read from an AI model's JSON reply ────────────────────────────────────
// The model's reply is free text holding JSON. Each extractor below parses it as the backend
// did and returns only bounded values (numbers, booleans, id-shaped strings), never its prose.

const MAX_ANSWER_KEYS = 64;
const MAX_THREAD_TYPES = 20;
const MAX_CITED_IDS = 20;
const THREAD_TYPE_NAME = /^[A-Z0-9_]{1,64}$/;

/** The reply without its reasoning blocks (`<think>` / `<thinking>`). */
function withoutReasoning(raw: string): string {
  // One pass forward: each block ends at the first matching close tag after its open tag, and no
  // close tag after an open one means no later block closes either (linear, unlike a lazy regex).
  const open = /<(think|thinking)>/gi;
  let result = '';
  let position = 0;
  for (let found = open.exec(raw); found; found = open.exec(raw)) {
    const close = new RegExp(`</${found[1]}>`, 'gi');
    close.lastIndex = found.index + found[0].length;
    const end = close.exec(raw);
    if (!end) break;
    result += raw.slice(position, found.index);
    position = end.index + end[0].length;
    open.lastIndex = position;
  }
  return (result + raw.slice(position)).trim();
}

/**
 * The JSON object from the first `{` to the last `}` of a model reply (reasoning blocks dropped);
 * null when there is none. Shared by the answer extractors and the model-reply compose templates.
 */
export function outermostJsonObject(raw: string): Record<string, unknown> | null {
  const text = withoutReasoning(raw);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const idShaped = (value: unknown): string | null => (typeof value === 'string' ? extractExternalId(value) : null);

/** A probability as the model may give it: a number, or yes/no/true/false. */
function probabilityOf(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^(yes|no|true|false)$/i.test(value.trim()) ? (/^(yes|true)$/i.test(value.trim()) ? 1 : 0) : Number(value);
  return typeof value !== 'boolean' && value !== null && value !== '' && Number.isFinite(n) && n >= 0 && n <= 1 ? n : undefined;
}

/** One decision answer's bounded values. */
export type DecisionAnswerFact = { noul?: number; level?: number; choice?: string };

/**
 * An LLM decision reply (`{ answers: { <question id>: { noul | choice | level } | <bare value> } }`):
 * per question id, the probability, the integer level and the id-shaped option it may hold. The
 * backend applies each question's type to these (llmDecision's readAnswer).
 */
export function extractDecisionAnswers(raw: string): Record<string, DecisionAnswerFact> | null {
  const answers = outermostJsonObject(raw)?.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return null;
  const out: Record<string, DecisionAnswerFact> = {};
  for (const [id, value] of Object.entries(answers as Record<string, unknown>).slice(0, MAX_ANSWER_KEYS)) {
    if (!extractExternalId(id)) continue;
    const wrapped = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
    const fact: DecisionAnswerFact = {};
    const noul = probabilityOf(wrapped ? wrapped.noul : value);
    if (noul !== undefined) fact.noul = noul;
    const level = Number(wrapped ? wrapped.level : value);
    if (Number.isInteger(level) && level >= 0 && level <= 100) fact.level = level;
    const choice = idShaped(wrapped ? wrapped.choice : value);
    if (choice) fact.choice = choice;
    out[id] = fact;
  }
  return out;
}

/** A summary template selection reply (`{ "templateId": "…" }`): the id-shaped template id. */
export function extractTemplateChoice(raw: string): string | null {
  // From the first `{` to the first `}` after it (indexOf, so many `{` cannot make it slow).
  const start = raw.indexOf('{');
  const end = start < 0 ? -1 : raw.indexOf('}', start);
  if (end < 0) return null;
  try {
    return idShaped((JSON.parse(raw.slice(start, end + 1)) as { templateId?: unknown }).templateId);
  } catch {
    return null;
  }
}

/** One thread type the classifier cited: its name (upper snake case) and the message ids it cites. */
export type ThreadTypeCitation = { name: string; sourceMessageIds: string[] };

/**
 * A message classification reply (`{ threadTypes: <name | { name, sourceMessageIds }> | [...] }`):
 * the names normalised as the classifier does (upper snake case) and the id-shaped message ids.
 * The backend keeps those in its vocabulary and the ids it sent. Null when there is no JSON.
 */
export function extractThreadTypeCitations(raw: string): ThreadTypeCitation[] | null {
  const parsed = outermostJsonObject(raw);
  if (!parsed) return null;
  const items = Array.isArray(parsed.threadTypes) ? parsed.threadTypes : parsed.threadTypes == null ? [] : [parsed.threadTypes];
  const out: ThreadTypeCitation[] = [];
  for (const item of items.slice(0, MAX_THREAD_TYPES)) {
    const rawName = typeof item === 'string' ? item : item && typeof item === 'object' ? (item as { name?: unknown }).name : null;
    if (typeof rawName !== 'string') continue;
    const name = rawName.trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (!THREAD_TYPE_NAME.test(name)) continue;
    const cited = item && typeof item === 'object' ? (item as { sourceMessageIds?: unknown }).sourceMessageIds : undefined;
    const ids = (Array.isArray(cited) ? cited : cited == null ? [] : [cited])
      .map(idShaped)
      .filter((id): id is string => id !== null)
      .slice(0, MAX_CITED_IDS);
    out.push({ name, sourceMessageIds: ids });
  }
  return out;
}

/** A duplicate check's verdict: whether, which candidate (id-shaped), how sure. */
export type DuplicateVerdict = { isDuplicate: boolean; duplicateTicketId: string | null; confidence: number };

/**
 * A duplicate analysis reply (`{ isDuplicate, duplicateTicketId, confidence, reason }`): the verdict
 * without the model's reason. Null when the reply does not hold a valid verdict.
 */
export function extractDuplicateVerdict(raw: string): DuplicateVerdict | null {
  const parsed = outermostJsonObject(raw);
  if (!parsed || typeof parsed.isDuplicate !== 'boolean') return null;
  const confidence = parsed.confidence;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null;
  if (parsed.duplicateTicketId !== null && typeof parsed.duplicateTicketId !== 'string') return null;
  const duplicateTicketId = parsed.duplicateTicketId === null ? null : idShaped(parsed.duplicateTicketId);
  return { isDuplicate: parsed.isDuplicate, duplicateTicketId, confidence };
}
