type Meta = Record<string, number | string>;
type Entry = {
  kind: 'open' | 'event';
  id?: string | undefined;
  name: string;
  ms?: number | undefined;
  meta?: Meta | undefined;
};

const MAX_ENTRIES = 500;
const entries: Entry[] = [];
const startTimes = new Map<string, number>();

// Only numbers and short enums; anything else (text, IDs) is dropped.
const cleanMeta = (meta?: Meta): Meta | undefined => {
  if (!meta) return undefined;
  const out: Meta = {};
  for (const [k, v] of Object.entries(meta)) {
    if (typeof v === 'number' || (typeof v === 'string' && /^[a-z0-9_-]{1,24}$/i.test(v)))
      out[k] = v;
  }
  return out;
};

const isDev = (): boolean => typeof __DEV__ !== 'undefined' && __DEV__;

function push(entry: Entry): void {
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.shift();
  if (!isDev()) return;
  const tag = entry.kind === 'open' ? 'chat-open' : 'chat-perf';
  console.log(`[${tag}] ${entry.name} ${entry.ms ?? ''}ms ${JSON.stringify(entry.meta ?? {})}`);
}

/** Starts a new open for openId; later milestones measure from here. */
export function startOpen(openId: string, meta?: Meta): void {
  startTimes.delete(openId);
  markOpen(openId, 'start', meta);
}

/** Milestone of one chat open; ms is measured from `startOpen` (or the first milestone). */
export function markOpen(openId: string, milestone: string, meta?: Meta): void {
  const now = Date.now();
  const start = startTimes.get(openId) ?? now;
  startTimes.set(openId, start);
  if (startTimes.size > MAX_ENTRIES) startTimes.delete(startTimes.keys().next().value as string);
  push({ kind: 'open', id: openId, name: milestone, ms: now - start, meta: cleanMeta(meta) });
}

export function recordEvent(name: string, ms: number, meta?: Meta): void {
  push({ kind: 'event', name, ms, meta: cleanMeta(meta) });
}

export const timelineEntries = (): readonly Entry[] => entries;
