/**
 * The tools a sealed sandbox call can name (POST /tool). The claw data plane seals
 * { tool, args } to the sandbox router, which hands it to this server: the agent's runtime
 * carries the call without reading it. The names and arguments are the data plane's TOOLS
 * (apps/claw-encryption/src/plane/sandbox_calls.rs), which applies the rules on commands and
 * paths. What a tool answers is ready for the model: secrets are replaced in the whole output
 * (redact.ts), then the lines asked for are picked, then it is cut if it is still too long. The
 * data plane seals it, and saves and previews it as it does any tool result.
 *
 * A tool answers with its result, or { error } with what the model is told.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, stat, writeFile, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { hasRange, sliceLines } from "./read-range.js";
import { outsideSecrets, redactSecrets } from "./redact.js";

export const WORKSPACE_ROOT = process.env["WORKSPACE_ROOT"] ?? "/workspace";
/** Of each of a command's stdout and stderr: past it, the command is stopped. */
const MAX_COMMAND_BUFFER = 100 * 1024 * 1024;
/** For a command whose caller names no time: longer than the router waits for any. */
export const DEFAULT_COMMAND_MS = 10 * 60_000;
/** What a stopped command gets to end by itself, so git, say, takes its lock away. */
const STOP_GRACE_MS = 5_000;
/** Of each of stdout and stderr. The whole answer, sealed, must fit the data plane's 16 MiB body. */
const MAX_STREAM_CHARS = 1_000_000;
/** Of a file read or delivered whole, for the same reason. A larger one is delivered as a stream (POST /file). */
const MAX_FILE_BYTES = 7 * 1024 * 1024;
/** Of a file delivered as a stream (the data plane's MAX_FILE_BYTES, run_files.rs), or read in part. */
export const MAX_STREAMED_BYTES = 100 * 1024 * 1024;
/** Of the text a read gives, and of it as JSON: the router's MAX_ANSWER_BYTES, less the rest. */
const MAX_TEXT_CHARS = 5 * 1024 * 1024;
const MAX_TEXT_BYTES = 12_000_000;
/** Of each stream of a background job kept: past it, the older half is dropped. */
const MAX_JOB_CHARS = 20_000_000;
/** Of those started by plain calls, and of those by sealed ones: jobs running, and ended ones kept to be polled. */
const MAX_RUNNING_JOBS = 100;
const MAX_ENDED_JOBS = 50;
/** Of what those ended jobs printed, together. */
const MAX_ENDED_CHARS = 100_000_000;

type Args = Record<string, unknown>;
type Result = Record<string, unknown>;

export interface Job {
  done: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  /** The start of its output was dropped. */
  truncated: boolean;
}

/** Background jobs by id: those a plain call started, and those only a sealed call sees. */
export const jobs = new Map<string, Job>();
const sealedJobs = new Map<string, Job>();

export function startJob(command: string, jobs: Map<string, Job>): string {
  if ([...jobs.values()].filter((job) => !job.done).length >= MAX_RUNNING_JOBS) throw new Error(`${MAX_RUNNING_JOBS} background jobs are running, the most there can be. End one first.`);
  const jobId = randomBytes(8).toString("hex");
  const job: Job = { done: false, stdout: "", stderr: "", exitCode: null, truncated: false };
  const child = spawn("/bin/bash", ["-c", command], { cwd: WORKSPACE_ROOT, stdio: ["ignore", "pipe", "pipe"] });
  jobs.set(jobId, job);
  const end = (exitCode: number) => {
    if (job.done) return;
    job.exitCode = exitCode;
    job.done = true;
    // Moved to the end of the map: the ended jobs in it are in the order they ended.
    jobs.delete(jobId);
    jobs.set(jobId, job);
    let [count, chars] = [0, 0];
    for (const [id, { stdout, stderr }] of [...jobs].filter(([, { done }]) => done).reverse()) {
      count += 1;
      chars += stdout.length + stderr.length;
      if (count > MAX_ENDED_JOBS || chars > MAX_ENDED_CHARS) jobs.delete(id);
    }
  };
  for (const name of ["stdout", "stderr"] as const) {
    child[name].setEncoding("utf8").on("data", (chunk: string) => {
      const all = job[name] + chunk;
      if (all.length <= MAX_JOB_CHARS) {
        job[name] = all;
        return;
      }
      // Never through a secret: the half left would no longer read as one.
      job[name] = all.slice(outsideSecrets(all, all.length - MAX_JOB_CHARS / 2));
      job.truncated = true;
    });
  }
  child.on("error", (err) => {
    job.stderr += err.message;
    end(1);
  });
  child.on("close", (code) => end(code ?? 1));
  return jobId;
}

/** A signal for the command and what it started. */
function signal(child: ChildProcess, name: NodeJS.Signals): void {
  try {
    process.kill(-child.pid!, name);
  } catch {
    // they have ended
  }
}

/**
 * Run `command`. After `timeoutMs` it is stopped with everything it started. What a command that
 * ended left in the background goes on.
 */
export function runCommand(command: string, timeoutMs: number): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    // Its own process group (detached), so that all of it can be stopped.
    const child = spawn("/bin/bash", ["-c", command], { cwd: WORKSPACE_ROOT, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    const output = { stdout: "", stderr: "" };
    let given = false;
    const give = (exitCode: number) => {
      given = true;
      clearTimeout(timer);
      resolve({ ...output, exitCode });
    };
    const stop = () => {
      const { exitCode } = child;
      if (exitCode === null && child.signalCode === null) {
        signal(child, "SIGTERM");
        setTimeout(() => signal(child, "SIGKILL"), STOP_GRACE_MS).unref();
      }
      give(exitCode ?? 1);
    };
    const timer = setTimeout(stop, Math.min(timeoutMs, 2 ** 31 - 1));
    for (const name of ["stdout", "stderr"] as const) {
      // Read to the end even when the answer was given: what still writes must not fail.
      child[name].setEncoding("utf8").on("data", (chunk: string) => {
        if (given) return;
        output[name] = (output[name] + chunk).slice(0, MAX_COMMAND_BUFFER);
        if (output[name].length === MAX_COMMAND_BUFFER) stop();
      });
    }
    child.stdin.on("error", () => undefined);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (!given) give(code ?? 1);
    });
  });
}

const text = (args: Args, name: string): string => {
  const value = args[name];
  if (typeof value !== "string") throw new Error(`${name} must be a string.`);
  return value;
};

/** The path as given, one that isn't absolute being in the workspace. Not normalized: `link/..` is the filesystem's to resolve. */
function pathOf(args: Args): string {
  const given = text(args, "path").trim();
  if (!given) throw new Error("path must not be empty.");
  return given.startsWith("/") ? given : `${WORKSPACE_ROOT}/${given}`;
}

/** The file a call reads. With `within`, only one in that folder, where its links lead too. */
async function readPath(args: Args): Promise<string> {
  const file = pathOf(args);
  const within = args["within"];
  if (within === undefined) return file;
  const real = file.split("/").includes("..") ? "" : await realpath(file);
  if (!real.startsWith(`${await realpath(String(within))}/`)) throw new Error(`${file} is not in ${String(within)}, the only folder that can be read in this sandbox.`);
  return real;
}

/**
 * `result` with the secrets in each stream replaced, then each cut to its first MAX_STREAM_CHARS,
 * or its last (`tail`), saying whether any of it is missing. A cut through a character leaves no half of
 * it: that isn't text the data plane can read.
 */
function streams<T extends { stdout: string; stderr: string; truncated?: boolean }>(result: T, tail = false): T & { truncated: boolean } {
  const [stdout, stderr] = [redactSecrets(result.stdout), redactSecrets(result.stderr)];
  const cut = (s: string) => (tail ? s.slice(-MAX_STREAM_CHARS) : s.slice(0, MAX_STREAM_CHARS)).toWellFormed();
  const truncated = result.truncated === true || stdout.length > MAX_STREAM_CHARS || stderr.length > MAX_STREAM_CHARS;
  return { ...result, stdout: cut(stdout), stderr: cut(stderr), truncated };
}

async function run(args: Args, timeoutMs = DEFAULT_COMMAND_MS): Promise<Result> {
  return streams(await runCommand(text(args, "command"), timeoutMs));
}

async function start(args: Args): Promise<Result> {
  return { jobId: startJob(text(args, "command"), sealedJobs) };
}

async function job(args: Args): Promise<Result> {
  const jobId = text(args, "jobId");
  const found = sealedJobs.get(jobId) ?? jobs.get(jobId);
  return found ? { ...streams(found, true) } : { error: "Job not found." };
}

export class FileTooLargeError extends Error {}
const tooLarge = (file: string, size: number, limit: number) => new FileTooLargeError(`${file} is ${size} bytes, over the ${limit} byte limit. Read or send a part of it.`);

/** `file` opened for reading, and its size: a regular file of at most `limit` bytes. */
async function openWithin(file: string, limit: number): Promise<{ handle: FileHandle; size: number }> {
  // Without O_NONBLOCK, opening a pipe waits for a writer.
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error(`That is not a file: ${file}`);
    if (stats.size > limit) throw tooLarge(file, stats.size, limit);
    return { handle, size: stats.size };
  } catch (err) {
    await handle.close().catch(() => undefined);
    throw err;
  }
}

/** The bytes of `file`, at most `limit` even when it grows as it is read. */
export async function bytesOf(file: string, limit: number): Promise<Buffer> {
  const { handle } = await openWithin(file, limit);
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      size += (chunk as Buffer).length;
      if (size > limit) throw tooLarge(file, size, limit);
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  } finally {
    await handle.close();
  }
}

/** A text file, or lines `offset` to `offset + limit` of it; a binary one as its bytes. */
async function read(args: Args): Promise<Result> {
  const file = await readPath(args);
  const bytes = await bytesOf(file, MAX_STREAMED_BYTES);
  if (bytes.subarray(0, 512).includes(0)) {
    if (bytes.length > MAX_FILE_BYTES) throw tooLarge(file, bytes.length, MAX_FILE_BYTES);
    return fileOf(file, bytes);
  }
  // Replaced in the whole text, so a secret the lines asked for start inside is gone too.
  const content = redactSecrets(bytes.toString("utf8"));
  const given = hasRange(args["offset"], args["limit"]) ? sliceLines(content, args["offset"], args["limit"]) : { content, totalLines: content.split("\n").length };
  if (given.content.length > MAX_TEXT_CHARS || Buffer.byteLength(JSON.stringify(given.content)) > MAX_TEXT_BYTES) throw new Error(`That is ${given.content.length} characters of ${file}, too many for one read. Pass offset and limit to read fewer of its ${given.totalLines} lines.`);
  return { path: file, ...given, encoding: "utf8" };
}

async function write(args: Args): Promise<Result> {
  const file = pathOf(args);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, Buffer.from(text(args, "content"), args["encoding"] === "base64" ? "base64" : "utf8"));
  return { path: file, written: true };
}

async function edit(args: Args): Promise<Result> {
  const [file, from, to] = [pathOf(args), text(args, "oldString"), text(args, "newString")];
  const all = args["replaceAll"] === true;
  const parts = (await bytesOf(file, MAX_STREAMED_BYTES)).toString("utf8").split(from);
  const count = parts.length - 1;
  if (count === 0) return { error: `oldString not found in ${file}. Read the file and copy the exact text (including whitespace).` };
  if (count > 1 && !all) return { error: `oldString matches ${count} times in ${file}. Add surrounding context to make it unique, or pass replaceAll: true.` };
  await writeFile(file, parts.join(to));
  return { path: file, replaced: count };
}

/** The file, or `{ stream: true }` for one too large for an answer: the caller asks for it at POST /file. */
async function deliver(args: Args): Promise<Result> {
  const file = await readPath(args);
  const { size } = await stat(file);
  if (size > MAX_STREAMED_BYTES) throw tooLarge(file, size, MAX_STREAMED_BYTES);
  return size > MAX_FILE_BYTES ? { stream: true } : fileOf(file, await bytesOf(file, MAX_FILE_BYTES));
}

export interface StreamedFile {
  name: string;
  mimeType: string;
  size: number;
  body: Readable;
}

/** A file to deliver as a stream of exactly `size` bytes; one cut short while it is sent ends early. */
export async function openFile(args: unknown): Promise<StreamedFile | { error: string }> {
  try {
    const file = await readPath((args ?? {}) as Args);
    const { handle, size } = await openWithin(file, MAX_STREAMED_BYTES);
    const body = size > 0 ? handle.createReadStream({ start: 0, end: size - 1 }) : Readable.from([]);
    if (size === 0) await handle.close();
    return { name: path.basename(file), mimeType: mimeTypeOf(file), size, body };
  } catch (err) {
    return told(err, "The file could not be read.");
  }
}

/** What the model is told of an error: a message can hold what the tool was given or read. */
const told = (err: unknown, otherwise: string): { error: string } => ({ error: err instanceof Error ? redactSecrets(err.message) : otherwise });

const fileOf = (file: string, bytes: Buffer): Result => ({ name: path.basename(file), mimeType: mimeTypeOf(file), data: bytes.toString("base64") });

const TOOLS: Record<string, (args: Args, timeoutMs?: number) => Promise<Result>> = { run, start, job, read, write, edit, deliver };

/** Run `tool`, a command for at most `timeoutMs`; undefined when there is none by that name. */
export async function runTool(tool: unknown, args: unknown, timeoutMs?: number): Promise<Result | undefined> {
  if (typeof tool !== "string" || !Object.hasOwn(TOOLS, tool) || !args || typeof args !== "object") return undefined;
  try {
    return await TOOLS[tool]!(args as Args, timeoutMs);
  } catch (err) {
    return told(err, "The tool failed.");
  }
}

/** By extension, as the sandbox tools name types (public packages/xyne-claw-shared sandbox/tools.ts BINARY_MIME). */
export function mimeTypeOf(file: string): string {
  return MIME_TYPES[path.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream";
}

const MIME_TYPES: Record<string, string> = {
  // images
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  bmp: "image/bmp", tiff: "image/tiff", tif: "image/tiff",
  ico: "image/x-icon", avif: "image/avif", heic: "image/heic",
  // video / audio
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", avi: "video/x-msvideo",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg",
  // documents
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "application/rtf",
  // text / data
  txt: "text/plain", md: "text/markdown", log: "text/plain",
  csv: "text/csv", tsv: "text/tab-separated-values",
  json: "application/json", jsonl: "application/x-ndjson",
  xml: "application/xml", yaml: "application/yaml", yml: "application/yaml",
  toml: "application/toml", ini: "text/plain", conf: "text/plain",
  sql: "application/sql", har: "application/json",
  html: "text/html", htm: "text/html",
  // source / dev
  ts: "text/x-typescript", tsx: "text/x-typescript",
  js: "text/javascript", mjs: "text/javascript", cjs: "text/javascript",
  jsx: "text/jsx",
  py: "text/x-python", sh: "application/x-sh", bash: "application/x-sh",
  java: "text/x-java-source", go: "text/x-go", rs: "text/x-rust", rb: "text/x-ruby",
  c: "text/x-c", h: "text/x-c", cpp: "text/x-c++", hpp: "text/x-c++",
  patch: "text/x-patch", diff: "text/x-patch",
  ipynb: "application/x-ipynb+json",
  // archives
  zip: "application/zip", tar: "application/x-tar", gz: "application/gzip",
  tgz: "application/gzip", bz2: "application/x-bzip2", xz: "application/x-xz",
  "7z": "application/x-7z-compressed", rar: "application/vnd.rar",
  // fonts / misc with real traffic
  ttf: "font/ttf", otf: "font/otf", stl: "model/stl",
};
