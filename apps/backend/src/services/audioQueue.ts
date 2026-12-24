/**
 * Audio handed from a socket to `transcribeStream`: frames go in as they arrive and come out as the
 * engine takes them.
 */
export class AudioQueue implements AsyncIterable<Buffer> {
  private frames: Buffer[] = [];
  private ended = false;
  private wake: (() => void) | null = null;

  push(frame: Buffer): void {
    if (this.ended || frame.length === 0) return;
    this.frames.push(frame);
    this.wake?.();
  }

  end(): void {
    this.ended = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Buffer> {
    for (;;) {
      const frame = this.frames.shift();
      if (frame) {
        yield frame;
      } else if (this.ended) {
        return;
      } else {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = null;
      }
    }
  }
}

/** Audio a client may send ahead of the clock: what it kept while it had no connection. */
const MAX_AHEAD_SECONDS = 120;
/** What a frame counts for at least, so that a flood of tiny ones is a flood too. */
const MIN_FRAME_SECONDS = 0.005;

interface PausableSocket {
  pause(): void;
  resume(): void;
}

/**
 * Reads a live socket no faster than its audio is spoken, with some leeway. The SDK takes audio as
 * it comes and keeps what its engine has not heard yet, so without this one fast sender could fill
 * the memory.
 */
export class LivePace {
  private readonly startedAt = Date.now();
  private seconds = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly socket: PausableSocket,
    private readonly bytesPerSecond: number,
  ) {}

  took(frame: Buffer): void {
    this.seconds += Math.max(frame.length / this.bytesPerSecond, MIN_FRAME_SECONDS);
    const ahead = this.seconds - (Date.now() - this.startedAt) / 1000 - MAX_AHEAD_SECONDS;
    if (ahead <= 0 || this.timer) return;
    this.socket.pause();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.socket.resume();
    }, ahead * 1000);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    // A paused socket never reads the other side's goodbye.
    this.socket.resume();
  }
}
