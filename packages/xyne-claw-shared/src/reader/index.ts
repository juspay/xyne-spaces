/**
 * Files and web pages are read in a process of their own (main.ts), one per file or page, with
 * limits on its time, memory and output. It gets the bytes on stdin and nothing else: no
 * environment, and (bundled) no files and no other programs. Past a limit only that process ends,
 * and the caller gets a FileReadError with a sentence for the agent.
 *
 * Memory is held three ways: V8's heap limit; on Linux the kernel's limit on private memory where
 * `prlimit` is installed; and this process, which looks at the reader's memory and ends it.
 *
 * The MCP service's own process starts readers in bubblewrap, and its google and microsoft servers
 * ask it for their places (setUpReader).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DerivedZipFile, ZipContents, ZipManifestEntry } from "../attachments/zip.js";
import { buildManifestMd } from "../attachments/zip-manifest.js";
import { createLogger } from "../logger.js";
import { Places, ReaderBusyError, type Release } from "./places.js";
import { canRenderThumbnail } from "./thumbnail-types.js";

export { ReaderBusyError, canRenderThumbnail };

const log = createLogger("reader");

/** What main.ts gives back for each kind of file. */
export interface FileResults {
  /** Attachments, as markdown. */
  xlsx: string;
  docx: string;
  pptx: string;
  pdf: string;
  zip: ZipContents;
  /** A knowledge base workbook, cell by cell. */
  "kb-xlsx": string;
  /** Drive, Gmail and OneDrive files, as plain text; null when the file has none of that kind. */
  "xlsx-text": string | null;
  "docx-text": string | null;
  "pptx-text": string | null;
  "pdf-text": { text: string; pages: number };
}

interface Limits {
  timeMs: number;
  memoryMb: number;
  heapMb: number;
  outputBytes: number;
}

const MB = 1024 * 1024;
const FILE: Limits = { timeMs: 30_000, memoryMb: 512, heapMb: 384, outputBytes: 24 * MB };
// Enough to convert a page of up to about 1.5 MB of HTML. Two files and two pages at once stay under half of an MCP service pod.
const PAGE: Limits = { timeMs: 20_000, memoryMb: 448, heapMb: 256, outputBytes: 60 * MB };
/** Only the text of a page: HTML of up to 25 MB fits. */
const PAGE_TEXT: Limits = { ...PAGE, heapMb: 320 };
const THUMBNAIL: Limits = { timeMs: 15_000, memoryMb: 448, heapMb: 256, outputBytes: 2 * MB };

/** A look is one small read of /proc on Linux, a `ps` elsewhere. */
const WATCH_MS = process.platform === "linux" ? 10 : 50;
/** After a kill, how long its end is waited for before its place is given back anyway. */
const KILL_GRACE_MS = 5_000;

/** Set once by the process at its start. */
export interface ReaderSetup {
  /** How many files are read at once here. */
  filesAtOnce?: number;
  /** How long a file waits for its place: longer than one read, where few are read at once. */
  fileWaitMs?: number;
  /** The command that starts a reader in a sandbox, which writes `{"child-pid": n}` to fd 3 (bwrap --info-fd). */
  sandbox?: (command: string, args: string[]) => { command: string; args: string[] };
  /** No reader can start here: every file and page is refused, never read in this process or without its sandbox. */
  unavailable?: boolean;
  /** Takes a file's place from another process instead of from here. */
  takeFilePlace?: (signal?: AbortSignal) => Promise<Release>;
}

let setup: ReaderSetup = {};
let files = new Places({ what: "files", atOnce: 2, waitMs: 30_000 });
const pages = new Places({ what: "pages", atOnce: 2, waitMs: 40_000, maxWaiting: 6 });
const thumbnails = new Places({ what: "thumbnails", atOnce: 1, waitMs: 60_000, maxWaiting: 4 });

export function setUpReader(next: ReaderSetup): void {
  setup = next;
  files = new Places({ what: "files", atOnce: next.filesAtOnce ?? 2, waitMs: next.fileWaitMs ?? 30_000 });
}

/** A place for one file, for a reader started in another process (the MCP service's servers). */
export const takeFilePlace = (person?: string, signal?: AbortSignal): Promise<Release> => files.take(person, signal);

/** Who the files read inside a call are for, and what ends their readers. */
export interface ReaderCall {
  person?: string | undefined;
  signal?: AbortSignal | undefined;
}

const call = new AsyncLocalStorage<ReaderCall>();

/** Runs `fn` with this person and signal for every file it reads; a signal already set stays in force. */
export function withReaderCall<T>(own: ReaderCall, fn: () => T): T {
  const outer = call.getStore();
  const signals = [outer?.signal, own.signal].filter((s) => s !== undefined);
  return call.run({ person: own.person ?? outer?.person, signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0] }, fn);
}

/** A file that couldn't be read; the message is for the agent. */
export class FileReadError extends Error {
  constructor(why: string) {
    super(`This file couldn't be read: ${why}.`);
    this.name = "FileReadError";
  }
}

/** Why a file couldn't be read, for the text the agent gets in its place. */
export const readFailure = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Why a call's signal ended the reading: its time was up, or it was cancelled. */
const stopped = (signal: AbortSignal | undefined): string =>
  (signal?.reason as { name?: string } | undefined)?.name === "TimeoutError" ? "the time for reading this message's files was up, so send fewer or smaller files at once" : "reading was stopped";

/** An archive from the entries its reader sent: all of them, or those before it was ended (`failure`). */
function zipContents(name: string, result: Buffer | undefined, entries: { entry: ZipManifestEntry; file?: DerivedZipFile }[], failure: string): ZipContents {
  if (result && !entries.length) return JSON.parse(result.toString("utf8")) as ZipContents;
  const manifest = entries.map((e) => e.entry);
  const list = { path: "_MANIFEST.md", content: buildManifestMd(name, manifest, result ? undefined : failure) };
  return { files: [list, ...entries.flatMap((e) => (e.file ? [e.file] : []))], manifest };
}

export async function readFile<K extends keyof FileResults>(kind: K, name: string, bytes: Buffer): Promise<FileResults[K]> {
  if (setup.unavailable) throw new FileReadError(UNAVAILABLE);
  const { person, signal } = call.getStore() ?? {};
  let release: Release;
  try {
    release = await (setup.takeFilePlace ? setup.takeFilePlace(signal) : files.take(person, signal));
  } catch (err) {
    throw new FileReadError(err instanceof ReaderBusyError ? err.message : stopped(signal));
  }
  try {
    const { parts, failure } = await run({ kind, name }, bytes, FILE, signal);
    const result = parts.get("result");
    if (kind === "zip") {
      const entries = [...parts].flatMap(([part, json]) => (part.startsWith("entry") ? [JSON.parse(json.toString("utf8")) as { entry: ZipManifestEntry; file?: DerivedZipFile }] : []));
      if (result || entries.length) return zipContents(name, result, entries, failure ?? "the reader ended") as FileResults[K];
    }
    if (!result) throw new FileReadError(failure ?? "it may be damaged");
    return JSON.parse(result.toString("utf8")) as FileResults[K];
  } finally {
    release();
  }
}

/**
 * A web page's plain text, and its markdown when `convert` is set. The text comes first, so a page
 * that runs into a limit while it is converted still gives its text. Throws ReaderBusyError when no
 * place comes free.
 */
export async function readPage(html: string, opts: { convert: boolean; signal?: AbortSignal }): Promise<{ text: string; markdown?: string }> {
  if (setup.unavailable) throw new Error(`the page could not be read: ${UNAVAILABLE}`);
  const release = await pages.take(undefined, opts.signal);
  try {
    const { parts } = await run({ kind: "page", convert: opts.convert }, Buffer.from(html), opts.convert ? PAGE : PAGE_TEXT, opts.signal);
    opts.signal?.throwIfAborted();
    const text = parts.get("text");
    if (!text) throw new Error("the page could not be read");
    const markdown = parts.get("markdown");
    return { text: text.toString("utf8"), ...(markdown ? { markdown: markdown.toString("utf8") } : {}) };
  } finally {
    release();
  }
}

export async function readThumbnail(mimeType: string, bytes: Buffer, signal?: AbortSignal): Promise<Buffer | null> {
  if (!canRenderThumbnail(mimeType)) return null;
  if (setup.unavailable) throw new FileReadError(UNAVAILABLE);
  let release: Release;
  try {
    release = await thumbnails.take(undefined, signal);
  } catch (err) {
    throw new FileReadError(err instanceof ReaderBusyError ? err.message : stopped(signal));
  }
  try {
    const { parts, failure } = await run({ kind: "thumbnail", type: mimeType }, bytes, THUMBNAIL, signal);
    const image = parts.get("thumbnail");
    if (!image) throw new FileReadError(failure ?? "it may be damaged");
    if (image.length === 0) return null;
    if (image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) throw new FileReadError("the reader gave back something other than a jpeg");
    return Buffer.from(image);
  } finally {
    release();
  }
}

/** The reader's entry file, and node's arguments for it: the bundle in a build, the source with tsx otherwise. */
function entry(limits: Limits): string[] {
  const heap = `--max-old-space-size=${limits.heapMb}`;
  const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
  // The MCP service's bundle has this code in dist/main.mjs and dist/servers/*.mjs, the reader in dist/reader/.
  const bundled = process.env.XYNE_MCP_BUNDLED === "1" ? ["./reader/main.mjs", "../reader/main.mjs"].map(here).find(existsSync) : undefined;
  if (bundled ?? process.env["NODE_ENV"] === "production") {
    // scripts/build-reader.mjs, in the images that run from source.
    const file = bundled ?? here("../../dist/reader/main.mjs");
    return [heap, "--permission", `--allow-fs-read=${path.dirname(file)}/`, file];
  }
  const tsx = createRequire(import.meta.url).resolve("tsx/esm");
  return [heap, "--import", pathToFileURL(tsx).href, here("./main.ts")];
}

const UNAVAILABLE = "reading files and web pages isn't available on this server right now";
const NOT_STARTED = "the reader could not start";

const PRLIMIT = "/usr/bin/prlimit";

function command(limits: Limits): { command: string; args: string[] } {
  const node = [process.execPath, ...entry(limits)];
  const [cmd = "", ...args] = process.platform === "linux" && existsSync(PRLIMIT) ? [PRLIMIT, `--data=${limits.memoryMb * MB}`, ...node] : node;
  return setup.sandbox ? setup.sandbox(cmd, args) : { command: cmd, args };
}

/** The memory of a process in MB; undefined when it can't be told. */
async function memoryOf(pid: number): Promise<number | undefined> {
  if (process.platform === "linux") {
    try {
      const kb = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
      return kb ? Number(kb) / 1024 : undefined;
    } catch {
      return undefined;
    }
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "rss=", "-p", String(pid)], (err, out) => resolve(err ? undefined : Number(out) / 1024));
  });
}

/**
 * One reader, from start to end: `header` and the bytes in, the parts it finished out, and why it
 * ended early, if it did. Never throws, and settles only once the process is gone.
 */
async function run(
  header: { kind: string; name?: string; convert?: boolean; type?: string },
  bytes: Buffer,
  limits: Limits,
  signal: AbortSignal | undefined,
): Promise<{ parts: Map<string, Buffer>; failure?: string }> {
  const out: Buffer[] = [];
  let failure: string | undefined;
  let ended = "";
  try {
    const cmd = command(limits);
    const child = spawn(cmd.command, cmd.args, { env: {}, cwd: "/", stdio: ["pipe", "pipe", "ignore", setup.sandbox ? "pipe" : "ignore"] });
    await new Promise<void>((resolve) => {
      let pid = setup.sandbox ? undefined : child.pid;
      let size = 0;
      let watch: NodeJS.Timeout | undefined;
      let grace: NodeJS.Timeout | undefined;
      const stop = (why: string) => {
        if (failure) return;
        failure = why;
        child.kill("SIGKILL");
        grace = setTimeout(done, KILL_GRACE_MS);
      };
      const look = async () => {
        const mb = pid === undefined ? undefined : await memoryOf(pid);
        if (mb !== undefined && mb > limits.memoryMb) stop(`it needs more than ${limits.memoryMb} MB of memory`);
        else if (watch) watch = setTimeout(look, WATCH_MS);
      };
      const timer = setTimeout(() => stop(`it took longer than ${limits.timeMs / 1000} seconds`), limits.timeMs);
      const cancelled = () => stop(stopped(signal));
      const done = () => {
        clearTimeout(timer);
        clearTimeout(grace);
        clearTimeout(watch);
        watch = undefined;
        signal?.removeEventListener("abort", cancelled);
        resolve();
      };
      watch = setTimeout(look, WATCH_MS);
      child.once("error", (err: NodeJS.ErrnoException) => {
        ended = err.code ?? err.name;
        failure ??= NOT_STARTED;
        done();
      });
      child.once("close", (code, sig) => {
        ended = sig ?? String(code);
        done();
      });
      child.stdout?.on("data", (chunk: Buffer) => {
        // The part up to the limit is kept: whole parts may be in it.
        if (size < limits.outputBytes) out.push(chunk.subarray(0, limits.outputBytes - size));
        size += chunk.length;
        if (size > limits.outputBytes) stop("it has too much text");
      });
      if (setup.sandbox) {
        (child.stdio[3] as Readable).on("error", () => undefined).on("data", (chunk: Buffer) => {
          pid ??= Number(/"child-pid":\s*(\d+)/.exec(chunk.toString())?.[1]) || undefined;
        });
      }
      // A reader that ended early closes its stdin; its end is reported above.
      child.stdin?.on("error", () => undefined);
      child.stdin?.write(`${JSON.stringify(header)}\n`);
      child.stdin?.end(bytes);
      if (signal?.aborted) cancelled();
      else signal?.addEventListener("abort", cancelled, { once: true });
    });
  } catch (err) {
    ended = (err as NodeJS.ErrnoException).code ?? "not started";
    failure = NOT_STARTED;
  }
  // V8 ends the process itself at its heap limit.
  if (!failure && /^(SIGABRT|SIGTRAP|133|134)$/.test(ended)) failure = `it needs more than ${limits.memoryMb} MB of memory`;
  if (failure || ended !== "0") log.warn(`[reader] ${header.kind} of ${bytes.length} bytes not read to the end: ${failure ?? "the reader ended"} (${ended})`);
  return { parts: partsOf(Buffer.concat(out)), ...(failure ? { failure } : {}) };
}

/** The parts main.ts wrote whole: a line `<name> <bytes>` before each. */
function partsOf(out: Buffer): Map<string, Buffer> {
  const parts = new Map<string, Buffer>();
  for (let at = 0; at < out.length; ) {
    const line = out.indexOf(10, at);
    const [name = "", length] = out.subarray(at, line).toString("latin1").split(" ");
    const end = line + 1 + Number(length);
    if (line === -1 || !(end <= out.length)) break;
    parts.set(name, out.subarray(line + 1, end));
    at = end;
  }
  return parts;
}
