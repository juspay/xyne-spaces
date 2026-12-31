import { AnswerTooLargeError, MAX_FILE_BYTES } from "./answers.js";
import { durationMs, LIFETIME_SLACK_MS, type KataClient } from "./client.js";
import type { Session } from "./session.js";

/** A file written into the sandbox before the command runs. */
export interface RunOnceFile {
  /** Absolute path inside the sandbox, e.g. "/mnt/files/report.pdf". */
  path: string;
  content: Buffer | string;
}

export interface RunOnceOptions {
  /** Shell command, run with `bash -c` once the files are in place. */
  command: string;
  files?: RunOnceFile[];
  /** Wall-clock limit for the command, enforced inside the sandbox with `timeout`. Default 60s. */
  timeoutMs?: number;
  /** Directory the command starts in. Default: the sandbox user's $HOME. */
  workDir?: string;
  /** Files new or modified under this directory during the run are returned; none when they are too many to list. Unset: none. */
  outputDir?: string;
  /** Output files larger than this are listed in `skippedOutputFiles` instead. Default 25 MiB, at most 100 MiB. */
  maxOutputFileBytes?: number;
  /** Stop reading output files once this many bytes have been collected. Default 40 MiB. */
  maxOutputTotalBytes?: number;
  /** SandboxTemplate; defaults to the client's. */
  template?: string;
  namespace?: string;
  /** Time to get a ready sandbox (claim bound, pod running, agent answering). Default 120s. */
  readyTimeoutMs?: number;
}

export interface RunOnceOutputFile {
  path: string;
  size: number;
  content: Buffer;
}

export interface RunOnceResult {
  stdout: string;
  stderr: string;
  /** -1 when the job never reported one. */
  exitCode: number;
  /** The command hit `timeoutMs` and was killed. */
  timedOut: boolean;
  /** Time the command ran, excluding sandbox start-up and file transfer. */
  durationMs: number;
  outputFiles: RunOnceOutputFile[];
  /** Output files not returned because of the limits on their size, number (1000) and time. At most 1000 are listed. */
  skippedOutputFiles: { path: string; size: number }[];
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_READY_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_FILE_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_TOTAL_BYTES = 40 * 1024 * 1024;
/** Past the command's own timeout: the `timeout -k` kill grace plus the final poll. */
const KILL_GRACE_MS = 15_000;
const JOB_POLL_MS = 500;
/** What the last poll gets when the time for the command is nearly over. */
const LAST_POLL_MS = 10_000;
const HOUSEKEEPING_TIMEOUT_MS = 30_000;
/** The names in an output folder: some 300,000 files. */
const MAX_NAMES_BYTES = 32 * 1024 * 1024;
/** Of the output files returned, and of those listed as skipped. */
const MAX_OUTPUT_FILES = 1000;
/** For reading them all: less than the sandbox lives after its command (LIFETIME_SLACK_MS). */
const COLLECT_TIMEOUT_MS = 3 * 60_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Single-quote for bash: 'it'\''s' style. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

interface ListedFile {
  path: string;
  mtime: number;
  size: number;
}

async function listFiles(session: Session, dir: string): Promise<ListedFile[]> {
  const { stdout } = await session.commands.run(
    `find ${shellQuote(dir)} -type f -printf '%T@\\t%s\\t%p\\n' 2>/dev/null || true`,
    HOUSEKEEPING_TIMEOUT_MS,
    MAX_NAMES_BYTES,
  );
  return stdout.split("\n").flatMap((line) => {
    const [mtime, size, ...rest] = line.split("\t");
    const path = rest.join("\t");
    return path ? [{ path, mtime: Number(mtime) || 0, size: Number(size) || 0 }] : [];
  });
}

/**
 * Run one command in a fresh sandbox and tear it down: create → write files → run → collect
 * output files → destroy. Nothing outlives the call, so the caller never holds a sandbox handle.
 *
 * The command runs as a detached job polled through the router, so it can outlast the router's
 * proxy timeout. The sandbox is destroyed whatever happens, and its claim's shutdownTime is a
 * backstop if this process dies mid-run.
 *
 * Create the client with `minCreateSpacingMs: 0` for templates that don't clone a snapshot.
 */
export async function runOnce(client: KataClient, options: RunOnceOptions): Promise<RunOnceResult> {
  if (options.command.trim().length === 0) throw new Error("command must be a non-empty string.");
  const timeoutMs = durationMs("timeoutMs", options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const readyTimeoutMs = durationMs("readyTimeoutMs", options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
  const maxFile = Math.min(options.maxOutputFileBytes ?? DEFAULT_MAX_OUTPUT_FILE_BYTES, MAX_FILE_BYTES);
  const maxTotal = options.maxOutputTotalBytes ?? DEFAULT_MAX_OUTPUT_TOTAL_BYTES;
  if (!(maxFile >= 0) || !(maxTotal >= 0)) throw new Error("The limits on output files must be numbers of bytes.");

  const session = await client.createSession({
    ...(options.template !== undefined && { template: options.template }),
    ...(options.namespace !== undefined && { namespace: options.namespace }),
    readyTimeoutMs,
    timeoutMs: readyTimeoutMs + timeoutMs + KILL_GRACE_MS + LIFETIME_SLACK_MS,
  });

  try {
    await session.waitUntilReady(readyTimeoutMs);

    for (const file of options.files ?? []) {
      await session.files.write(file.path, file.content);
    }

    // Undefined when there are too many, or it takes too long: the command's own result isn't lost for it.
    const list = (dir: string) =>
      listFiles(session, dir).catch((err: unknown) => {
        if (err instanceof AnswerTooLargeError || (err as { name?: string }).name === "TimeoutError") return undefined;
        throw err;
      });
    const there = options.outputDir ? await list(options.outputDir) : undefined;
    const before = there && new Map(there.map((f) => [f.path, f.mtime]));

    const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
    const cd = options.workDir ? `cd ${shellQuote(options.workDir)}` : `cd "$HOME" 2>/dev/null || cd /workspace`;
    const startedAt = Date.now();
    const jobId = await session.commands.runDetached(
      `${cd}; timeout -k 5 ${String(secs)} bash -c ${shellQuote(options.command)}`,
    );

    const deadline = startedAt + timeoutMs + KILL_GRACE_MS;
    let run: Pick<RunOnceResult, "stdout" | "stderr" | "exitCode" | "timedOut"> | undefined;
    while (!run && Date.now() < deadline) {
      const job = await session.commands.pollJob(jobId, Math.max(deadline - Date.now(), LAST_POLL_MS)).catch((err: unknown) => {
        if ((err as { name?: string }).name === "TimeoutError") return undefined;
        throw err;
      });
      if (!job) break;
      if (job.done) {
        const exitCode = job.exitCode ?? -1;
        // GNU timeout: 124 on TERM, 137 when -k had to SIGKILL.
        run = { stdout: job.stdout, stderr: job.stderr, exitCode, timedOut: exitCode === 124 || exitCode === 137 };
      } else {
        await sleep(JOB_POLL_MS);
      }
    }
    run ??= { stdout: "", stderr: "", exitCode: -1, timedOut: true };
    const durationMs = Date.now() - startedAt;

    const outputFiles: RunOnceOutputFile[] = [];
    const skippedOutputFiles: { path: string; size: number }[] = [];
    if (options.outputDir && before) {
      const collectUntil = Date.now() + COLLECT_TIMEOUT_MS;
      let total = 0;
      for (const f of (await list(options.outputDir)) ?? []) {
        const prev = before.get(f.path);
        if (prev !== undefined && !(f.mtime > prev)) continue;
        if (f.size <= 0) continue;
        const leftMs = collectUntil - Date.now();
        const fits = f.size <= maxFile && total + f.size <= maxTotal && outputFiles.length < MAX_OUTPUT_FILES && leftMs > 0;
        // It may be larger than it was listed as, or take too long.
        const content = fits
          ? await session.files.read(f.path, Math.min(maxFile, maxTotal - total), leftMs).catch((err: unknown) => {
            if (err instanceof AnswerTooLargeError || (err as { name?: string }).name === "TimeoutError") return undefined;
            throw err;
          })
          : undefined;
        if (!content) {
          skippedOutputFiles.push({ path: f.path, size: f.size });
          if (skippedOutputFiles.length >= MAX_OUTPUT_FILES) break;
          continue;
        }
        total += content.byteLength;
        outputFiles.push({ path: f.path, size: content.byteLength, content });
      }
    }

    return { ...run, durationMs, outputFiles, skippedOutputFiles };
  } finally {
    // If this fails it is tried again in the background; the claim's shutdownTime is a backstop.
    await session.destroy().catch(() => {});
  }
}
