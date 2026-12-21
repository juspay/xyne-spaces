/**
 * Markers in list rows (a chat's title, a run's task), opened in this browser.
 *
 * A list shows its rows at once and asks here for the text behind their markers. References are
 * opened a conversation at a time (each request is signed by this browser's device for one
 * conversation of one agent), a few conversations at once, and what was opened is kept in memory
 * for the page's life, so a row is opened once however often it is listed.
 */
import { currentDevice } from '../../../../../packages/xyne-claw-shared/browser/device';
import { TransitReader } from '../../../../../packages/xyne-claw-shared/browser/transit';
import { CLAW_API_BASE } from './clawRequest';

export { fillMarkers, markerIds, wholeMarkerId } from './markerText';

/** The references one list row needs opened: they belong to `conversationId` of agent `slug`. */
export interface ListMarkerRow {
  slug: string;
  conversationId: string;
  ids: readonly string[];
  /** Ids that may not be written yet (a chat title): asked for again while they are missing. */
  retryIds?: readonly string[];
}

/** Whether a reference's text is here, may still come, or will not be opened in this browser. */
export type ListMarkerState = 'opened' | 'pending' | 'unavailable';

/** Conversations opened at the same time. */
export const LIST_OPEN_CONCURRENCY = 6;
/** How long a missing retry id waits before it is asked for again. */
export const LIST_RETRY_MS = 30_000;
/** How many times a retry id is asked for before it counts as unavailable. */
export const LIST_RETRY_ASKS = 5;

export interface ListMarkerDeps {
  /** The text of `ids` in `conversationId` of agent `slug`, by id; ids not found are left out. */
  openRefs: (slug: string, conversationId: string, ids: string[]) => Promise<Map<string, string>>;
  /** Whether this browser can sign for opening at all (it has an approved device). */
  canOpen: () => Promise<boolean>;
  now: () => number;
}

/** What a list reads opened references from. */
export interface ListMarkerReader {
  text: (id: string) => string | undefined;
  state: (id: string) => ListMarkerState;
}

export class ListMarkerStore implements ListMarkerReader {
  private readonly opened = new Map<string, string>();
  /** Ids asked for and not opened: how often, and when last. */
  private readonly missing = new Map<string, { asks: number; at: number }>();
  /** Ids that may still be written (a row named them in `retryIds`). */
  private readonly retryable = new Set<string>();
  private readonly inflight = new Set<string>();
  private readonly queue = new Map<
    string,
    { slug: string; conversationId: string; ids: Set<string> }
  >();
  private readonly listeners = new Set<() => void>();
  private flushing: Promise<void> | undefined;
  /** This browser had no approved device when it last tried: nothing opens until it has one. */
  private locked = false;
  private changes = 0;
  private readonly deps: ListMarkerDeps;

  constructor(deps: ListMarkerDeps) {
    this.deps = deps;
  }

  text = (id: string): string | undefined => this.opened.get(id);

  state = (id: string): ListMarkerState => {
    if (this.opened.has(id)) return 'opened';
    if (this.inflight.has(id)) return 'pending';
    const missed = this.missing.get(id);
    if (missed) {
      return this.retryable.has(id) && missed.asks < LIST_RETRY_ASKS ? 'pending' : 'unavailable';
    }
    return this.locked ? 'unavailable' : 'pending';
  };

  /** A number that changes whenever something was opened or given up on. */
  version = (): number => this.changes;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Whether `id` is to be asked for now: never asked, or a retry id whose wait is over. */
  private due(id: string): boolean {
    if (this.opened.has(id) || this.inflight.has(id)) return false;
    const missed = this.missing.get(id);
    if (!missed) return true;
    return (
      this.retryable.has(id) &&
      missed.asks < LIST_RETRY_ASKS &&
      this.deps.now() - missed.at >= LIST_RETRY_MS
    );
  }

  /** Whether some retry id of `rows` is still missing and will be asked for again. */
  waiting(rows: readonly ListMarkerRow[]): boolean {
    return rows.some(row =>
      (row.retryIds ?? []).some(id => {
        const missed = this.missing.get(id);
        return !this.opened.has(id) && missed !== undefined && missed.asks < LIST_RETRY_ASKS;
      }),
    );
  }

  /**
   * Open what `rows` name and this store has not opened yet. Rows of one conversation of one
   * agent go in one request; calls made in the same tick are grouped together. Resolves when
   * everything asked for has been answered; it never rejects.
   */
  open(rows: readonly ListMarkerRow[]): Promise<void> {
    for (const row of rows) {
      if (!row.slug || !row.conversationId) continue;
      for (const id of row.retryIds ?? []) this.retryable.add(id);
      const ids = row.ids.filter(id => this.due(id));
      if (ids.length === 0) continue;
      const key = `${row.slug}\n${row.conversationId}`;
      const group = this.queue.get(key) ?? {
        slug: row.slug,
        conversationId: row.conversationId,
        ids: new Set<string>(),
      };
      for (const id of ids) {
        group.ids.add(id);
        this.inflight.add(id);
      }
      this.queue.set(key, group);
    }
    if (this.queue.size === 0) return this.flushing ?? Promise.resolve();
    this.flushing ??= Promise.resolve().then(() => this.flush());
    return this.flushing;
  }

  private async flush(): Promise<void> {
    try {
      while (this.queue.size > 0) {
        const groups = [...this.queue.values()];
        this.queue.clear();
        const canOpen = await this.deps.canOpen().catch(() => false);
        this.locked = !canOpen;
        if (!canOpen) {
          // Left unasked: they open once this browser is approved and the list asks again.
          for (const group of groups) for (const id of group.ids) this.inflight.delete(id);
          this.changed();
          continue;
        }
        let next = 0;
        const worker = async (): Promise<void> => {
          for (let group = groups[next++]; group; group = groups[next++]) {
            await this.openGroup(group);
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(LIST_OPEN_CONCURRENCY, groups.length) }, worker),
        );
      }
    } finally {
      this.flushing = undefined;
    }
  }

  private async openGroup(group: {
    slug: string;
    conversationId: string;
    ids: Set<string>;
  }): Promise<void> {
    const ids = [...group.ids];
    const texts = await this.deps
      .openRefs(group.slug, group.conversationId, ids)
      .catch(() => new Map<string, string>());
    const at = this.deps.now();
    for (const id of ids) {
      this.inflight.delete(id);
      const text = texts.get(id);
      if (text !== undefined) {
        this.opened.set(id, text);
        this.missing.delete(id);
      } else {
        this.missing.set(id, { asks: (this.missing.get(id)?.asks ?? 0) + 1, at });
      }
    }
    this.changed();
  }

  private changed(): void {
    this.changes += 1;
    for (const listener of this.listeners) listener();
  }
}

const readers = new Map<string, TransitReader>();

/** The page's store: opens through claw-auth's `/open`, as chat history does. */
export const listMarkers = new ListMarkerStore({
  openRefs: (slug, conversationId, ids): Promise<Map<string, string>> => {
    let reader = readers.get(slug);
    if (!reader) {
      reader = new TransitReader(
        `${CLAW_API_BASE}/api/v1/agent-chat/${encodeURIComponent(slug)}/chat`,
        {},
      );
      readers.set(slug, reader);
    }
    return reader.openRefs(conversationId, ids);
  },
  canOpen: async (): Promise<boolean> => (await currentDevice()) !== undefined,
  now: Date.now,
});

/**
 * Open the markers of the list rows `rows`: one request per conversation of an agent, at most
 * `LIST_OPEN_CONCURRENCY` at a time; what is already opened is not asked for again.
 */
export function openListMarkers(rows: readonly ListMarkerRow[]): Promise<void> {
  return listMarkers.open(rows);
}
