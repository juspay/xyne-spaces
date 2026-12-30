/** The places for stdio servers in one process: each holds one from before its start until its process is gone. */
import { createCheckedLogger } from "xyne-claw-shared";
import { logId } from "xyne-claw-shared/log-values";

const log = createCheckedLogger("mcp-pool");

/** How long a new server waits for a place. */
const PLACE_WAIT_MS = 5_000;

/** Every stdio server the pool may hold is busy: the caller can ask again. */
export class PoolBusyError extends Error {
  constructor() {
    super("Too many connector calls are running at the moment. Try again shortly.");
    this.name = "PoolBusyError";
  }
}

export interface Place {
  closing: boolean;
  /** A process was started for it. */
  process?: boolean;
}

export class Places {
  private readonly taken = new Set<Place>();
  /** Starts waiting for a place, the first one first. */
  private readonly waiting: Array<(place: Place) => void> = [];

  /** `closeIdle` ends up to `count` servers that run no call. */
  constructor(
    private readonly max: number,
    private readonly closeIdle: (count: number) => void,
  ) {}

  /** A place now, or once one is free; a wait ends with `signal`. */
  take(signal: AbortSignal): Place | Promise<Place> {
    if (this.taken.size < this.max) return this.add();
    return new Promise((resolve, reject) => {
      const end = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", leave);
      };
      const take = (place: Place) => {
        end();
        resolve(place);
      };
      const giveUp = (err: Error) => {
        end();
        this.waiting.splice(this.waiting.indexOf(take), 1);
        reject(err);
      };
      const leave = () => giveUp(new Error("The wait for a place was ended."));
      const timer = setTimeout(() => giveUp(new PoolBusyError()), PLACE_WAIT_MS);
      signal.addEventListener("abort", leave);
      this.waiting.push(take);
      this.makeRoom();
    });
  }

  /** Has a server closed for each waiting start that no closing one makes room for. */
  makeRoom(): void {
    const missing = this.waiting.length - [...this.taken].filter((place) => place.closing).length;
    if (missing > 0) this.closeIdle(missing);
  }

  free(place: Place): void {
    if (this.taken.delete(place)) this.waiting.shift()?.(this.add());
  }

  /** Frees the place of a server that was told to end: its exit does (`free`), or `limitMs`. */
  freeAfterExit(place: Place, name: string, limitMs: number): void {
    if (!place.process) return this.free(place);
    setTimeout(() => {
      if (!this.taken.has(place)) return;
      log.warn`[mcp-pool] the server of ${logId(name)} did not exit in time: its place is used again`;
      this.free(place);
    }, limitMs).unref();
  }

  private add(): Place {
    const place: Place = { closing: false };
    this.taken.add(place);
    return place;
  }
}
