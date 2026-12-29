// A Brain file's extract as the transformer answers it. It travels through the encryption service, which encrypts every string
// of `chunks` and passes the rest on as it is, for any file. So all written text goes in `chunks`, and `brain.texts` says
// which is which by position (@xyne/brain-core's unpackExtract reads it back in the backend). `brain.plain` is what the
// backend may read, and nothing looks at it again after here: a value that isn't of its fixed shape is refused.
import { EVENT_KINDS, isRealDay, PAGE_TYPES, STATES, THING_KINDS } from './page.js';
import { ROW_LIMITS, type BrainExtract, type BrainExtractProfile } from './extract.js';
import { SOURCE_ID_RE } from './ids.js';
import { MAX_CHUNKS } from './source.js';
import { TASK_ID_RE, TASK_STATES } from './task.js';

/** Field name → the position of its text in `chunks`, or of each of a list's. A field with no text is left out. */
type BrainTexts = Record<string, number | number[]>;

interface BrainAnswer {
  chunks: string[];
  brain: { plain: Record<string, unknown>; texts: BrainTexts };
}

type Check = (value: unknown) => boolean;
const text =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
const orEmpty =
  (check: Check): Check =>
  (value) =>
    value === '' || check(value);
const word =
  (words: readonly string[]): Check =>
  (value) =>
    typeof value === 'string' && words.includes(value);
const list =
  (item: Check, most: number): Check =>
  (value) =>
    Array.isArray(value) && value.length <= most && value.every(item);
/** An object with exactly these fields, each passing its check. */
const shape =
  (fields: Record<string, Check>): Check =>
  (value) =>
    problemOf(value, fields) === null;

const day: Check = (value) => typeof value === 'string' && isRealDay(value);
const digest = text(/^[0-9a-f]{64}$/);
const sourceId = text(SOURCE_ID_RE);
const span = text(/^L\d{1,10}-\d{1,10}$/);
const pages = list(digest, ROW_LIMITS.refs);

const PAGE_FIELDS: Record<string, Check> = {
  digest,
  type: word(PAGE_TYPES),
  kind: word([...THING_KINDS, ...EVENT_KINDS]),
  date: orEmpty(day),
  partOf: orEmpty(digest),
  affects: pages,
  causedBy: pages,
  supersedes: pages,
  people: list(digest, ROW_LIMITS.participants),
  ownerDigest: orEmpty(digest),
  links: (value) => {
    const links = Object.entries((value ?? {}) as object);
    return typeof value === 'object' && value !== null && !Array.isArray(value) && links.length <= ROW_LIMITS.links && links.every(([n, target]) => /^\d{1,10}$/.test(n) && digest(target));
  },
  state: orEmpty(word(STATES)),
  status: word(['draft', 'validated']),
  updatedAt: orEmpty(day),
  footnotes: list(shape({ sourceId, date: day }), ROW_LIMITS.sourceIds),
  sourceIds: list(sourceId, ROW_LIMITS.sourceIds),
  problems: (value) => typeof value === 'number',
};

const TASK_FIELDS: Record<string, Check> = {
  taskId: text(TASK_ID_RE),
  ownerDigest: orEmpty(digest),
  forDigest: orEmpty(digest),
  due: orEmpty(day),
  state: word(TASK_STATES),
  track: orEmpty(digest),
  createdFrom: orEmpty(sourceId),
  updatedAt: orEmpty(day),
  firstDate: orEmpty(day),
  firstSourceId: orEmpty(sourceId),
  lastDate: orEmpty(day),
  sourceIds: list(sourceId, ROW_LIMITS.sourceIds),
};

const PLAIN_FIELDS: Record<BrainExtractProfile, Record<string, Check>> = {
  'brain-thing': PAGE_FIELDS,
  'brain-event': PAGE_FIELDS,
  'brain-task': TASK_FIELDS,
  'brain-source': { chunkSpans: list(span, MAX_CHUNKS) },
};

/** The first field of `value` that isn't one of `fields` or fails its check, or is missing; null when there is none. Never a value. */
function problemOf(value: unknown, fields: Record<string, Check>): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'it is not an object';
  const plain = value as Record<string, unknown>;
  // The name of a field that shouldn't be there could be text of the file.
  if (Object.keys(plain).some((name) => !Object.keys(fields).includes(name))) return 'it has a field it should not have';
  const wrong = Object.entries(fields).find(([name, check]) => !check(plain[name]));
  return wrong ? `${wrong[0]} does not have its shape` : null;
}

/**
 * Throws, naming the field and never its value, when `plain` holds anything but the ids, digests, dates and fixed words of
 * this kind of file. Run here before an extract is answered, and again by the backend before it stores one.
 */
export function assertPlain(profile: BrainExtractProfile, plain: unknown): void {
  const problem = problemOf(plain, PLAIN_FIELDS[profile]);
  if (problem) throw new Error(`brain: the readable half of a ${profile} extract is refused: ${problem}`);
}

/** `extract` as the transformer answers it (assertPlain). */
export function packExtract(profile: BrainExtractProfile, extract: BrainExtract): BrainAnswer {
  assertPlain(profile, extract.brain.plain);
  const chunks: string[] = [];
  const add = (value: string): number => chunks.push(value) - 1;
  const texts: BrainTexts = { chunks: extract.chunks.map(add) };
  for (const [name, value] of Object.entries(extract.brain.sealed)) {
    if (typeof value === 'string') texts[name] = add(value);
    else if (value) texts[name] = value.map(add);
  }
  return { chunks, brain: { plain: { ...extract.brain.plain }, texts } };
}
