// Parses files one at a time in a child process (parseProcess.ts), so a bad file never blocks or kills this one, which
// also answers the encryption service's writes. A process that dies or runs too long is replaced for the next file.
// Not a worker thread: V8 aborts the whole process when a thread's heap jumps past its limit in one allocation.
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

export type FileToParse = { bytes: Uint8Array; fileName: string; mimeType: string; profile?: string };
export type ParseSetup = { brainHashKey?: string };
export type ParseReply = { ready: true } | { json: Uint8Array } | { error: string };

export type ParseLimits = {
  /** Longest one file may take. The encryption service waits 5 minutes, its turn included. */
  timeoutMs: number;
  /** The process's JavaScript heap; the pod has 4 GB. Buffers are not counted in it. */
  heapMb: number;
};
const DEFAULT_LIMITS: ParseLimits = { timeoutMs: 60_000, heapMb: 2048 };
const START_TIMEOUT_MS = 30_000;

/** The file could not be parsed, and trying again would not help. `reason` is safe to log. */
export class FileParseError extends Error {
  constructor(readonly reason: string) {
    super(`the file could not be parsed: ${reason}`);
  }
}

// The same file from source (tsx) and built.
const PROCESS_FILE = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './parseProcess.ts' : './parseProcess.js', import.meta.url));

/** Files waiting or parsing at once: a caller above it is answered 503 (and retries), so slow files cannot queue up without end. */
const MAX_QUEUED_FILES = 20;

export class FileParser {
  private child: ChildProcess | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private queued = 0;

  constructor(
    private readonly setup: ParseSetup = {},
    private readonly limits: ParseLimits = DEFAULT_LIMITS,
  ) {}

  /** Whether a new file would wait behind MAX_QUEUED_FILES others. */
  isFull(): boolean {
    return this.queued >= MAX_QUEUED_FILES;
  }

  /** Runs `job` once every earlier one is done. A caller reads its file inside it, so waiting files hold no memory. */
  inTurn<T>(job: () => Promise<T>): Promise<T> {
    this.queued += 1;
    const run = this.last.then(job).finally(() => {
      this.queued -= 1;
    });
    this.last = run.catch(() => undefined);
    return run;
  }

  /** The JSON of the file's result. One call at a time (inTurn). FileParseError when it is the file's fault. */
  async parse(file: FileToParse): Promise<Uint8Array> {
    // A process that never gets ready is our fault, not the file's: a plain error, answered 500.
    const child = (this.child ??= await this.start());
    const reply = await this.ask(child, file, this.limits.timeoutMs).catch(async (error: unknown) => {
      await this.stop(child); // its memory is free before the next file starts
      throw error;
    });
    if ('json' in reply) return reply.json;
    throw new FileParseError('error' in reply ? reply.error : 'unknown');
  }

  private async start(): Promise<ChildProcess> {
    const child = fork(PROCESS_FILE, {
      execArgv: [...process.execArgv, `--max-old-space-size=${this.limits.heapMb}`],
      serialization: 'advanced', // bytes as bytes
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    child.on('error', () => undefined); // ask() hears it too; without a listener it would be thrown
    child.once('exit', () => {
      if (this.child === child) this.child = null; // one that dies between files is replaced too
    });
    child.stderr!.pipe(process.stderr, { end: false });
    try {
      await this.ask(child, this.setup, START_TIMEOUT_MS);
    } catch (error) {
      await this.stop(child);
      throw new Error(`the parse process did not start: ${(error as FileParseError).reason}`);
    }
    // From here on it handles files, and what a parser prints can quote one.
    child.stderr!.unpipe().resume();
    return child;
  }

  /** Sends a message and waits for the answer; FileParseError when the process dies or takes too long. */
  private ask(child: ChildProcess, message: ParseSetup | FileToParse, timeoutMs: number): Promise<ParseReply> {
    return new Promise((resolve, reject) => {
      const done = (settle: () => void): void => {
        clearTimeout(timer);
        child.off('message', onReply).off('error', onError).off('exit', onExit);
        settle();
      };
      const onReply = (reply: unknown): void => done(() => resolve(reply as ParseReply));
      const onError = (error: NodeJS.ErrnoException): void => done(() => reject(new FileParseError(error.code ?? error.name)));
      // SIGABRT: out of memory.
      const onExit = (code: number | null, signal: string | null): void => done(() => reject(new FileParseError(`exit ${signal ?? code}`)));
      const timer = setTimeout(() => done(() => reject(new FileParseError('timeout'))), timeoutMs);
      child.on('message', onReply).on('error', onError).on('exit', onExit);
      child.send(message);
    });
  }

  private async stop(child: ChildProcess): Promise<void> {
    if (this.child === child) this.child = null;
    // No pid: it was never spawned, so there is no exit to wait for.
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGKILL');
    await once(child, 'exit');
  }

  /** Ends the process; the next file would start a new one. */
  close(): void {
    this.child?.kill('SIGKILL');
  }
}
