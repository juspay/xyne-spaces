/** How many readers run at once in this process, and who is next. */

/** No place came free: the caller tells the agent to try again. */
export class ReaderBusyError extends Error {
  constructor(what: PlaceLimits["what"]) {
    super(`too many ${what} are being read at once, try again in a minute`);
    this.name = "ReaderBusyError";
  }
}

export interface PlaceLimits {
  what: "files" | "pages" | "thumbnails";
  atOnce: number;
  /** The longest a caller waits for a place. */
  waitMs: number;
  /** Refused at once past this many waiting. Unset: only `waitMs` bounds the wait. */
  maxWaiting?: number;
}

interface Waiting {
  person: string | undefined;
  start: () => void;
}

/** Gives the place back; a second call does nothing. */
export type Release = () => void;

/** One place per person (when the person is known), and the person served longest ago goes first. */
export class Places {
  private running = 0;
  private readonly people = new Set<string>();
  private readonly waiting: Waiting[] = [];
  /** When each person last got a place, kept while somebody waits. */
  private readonly served = new Map<string, number>();
  private turn = 0;

  constructor(private readonly limits: PlaceLimits) {}

  async take(person?: string, signal?: AbortSignal): Promise<Release> {
    signal?.throwIfAborted();
    if (this.free(person)) return this.enter(person);
    const { what, waitMs, maxWaiting = Infinity } = this.limits;
    if (this.waiting.length >= maxWaiting) throw new ReaderBusyError(what);
    return new Promise<Release>((resolve, reject) => {
      const leave = (err: unknown) => {
        this.waiting.splice(this.waiting.indexOf(entry), 1);
        settle();
        reject(err);
      };
      const timer = setTimeout(() => leave(new ReaderBusyError(what)), waitMs);
      const cancelled = () => leave(signal?.reason);
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancelled);
      };
      const entry: Waiting = {
        person,
        start: () => {
          settle();
          resolve(this.enter(person));
        },
      };
      signal?.addEventListener("abort", cancelled, { once: true });
      this.waiting.push(entry);
    });
  }

  private free(person: string | undefined): boolean {
    return this.running < this.limits.atOnce && !(person !== undefined && this.people.has(person));
  }

  private enter(person: string | undefined): Release {
    this.running += 1;
    if (person !== undefined) {
      this.people.add(person);
      this.served.set(person, ++this.turn);
    }
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.running -= 1;
      if (person !== undefined) this.people.delete(person);
      this.next();
    };
  }

  private next(): void {
    const last = (w: Waiting) => this.served.get(w.person ?? "") ?? 0;
    let first: Waiting | undefined;
    for (const w of this.waiting) if (this.free(w.person) && (!first || last(w) < last(first))) first = w;
    if (first) {
      this.waiting.splice(this.waiting.indexOf(first), 1);
      first.start();
    }
    if (this.waiting.length === 0) this.served.clear();
  }
}
