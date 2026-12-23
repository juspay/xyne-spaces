/**
 * The tools a sealed sandbox call can name (POST /tool). The claw data plane seals
 * { tool, args } to the sandbox router, which hands it to this server: the agent's runtime
 * carries the call without reading it. The names and arguments are the data plane's TOOLS
 * (apps/claw-encryption/src/plane/sandbox_calls.rs), which also applies the rules on commands,
 * paths and secrets; here a tool only does its work.
 *
 * A tool answers with its result, or { error } with what the model is told.
 */

import { exec, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";

const execAsync = promisify(exec);

export const WORKSPACE_ROOT = process.env["WORKSPACE_ROOT"] ?? "/workspace";
export const MAX_COMMAND_BUFFER = 100 * 1024 * 1024;
/** Of each of stdout and stderr. The whole answer, sealed, must fit the data plane's 16 MiB body. */
const MAX_STREAM_CHARS = 1_000_000;
/** Of a file read or delivered whole, for the same reason. A larger one is delivered as a stream (POST /file). */
const MAX_FILE_BYTES = 7 * 1024 * 1024;
/** Of a file delivered as a stream: the data plane's MAX_FILE_BYTES (run_files.rs). */
const MAX_STREAMED_BYTES = 100 * 1024 * 1024;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
/** Of each stream of a background job kept: the end of it. */
const MAX_JOB_CHARS = 20_000_000;

type Args = Record<string, unknown>;
type Result = Record<string, unknown>;

export interface Job {
  done: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/** Background jobs by id: a sealed call's and a plain one's. */
export const jobs = new Map<string, Job>();

export function startJob(command: string): string {
  const jobId = randomBytes(8).toString("hex");
  const job: Job = { done: false, stdout: "", stderr: "", exitCode: null };
  jobs.set(jobId, job);
  const child = spawn("/bin/bash", ["-c", command], { cwd: WORKSPACE_ROOT, stdio: ["ignore", "pipe", "pipe"] });
  for (const name of ["stdout", "stderr"] as const) {
    child[name].setEncoding("utf8").on("data", (chunk: string) => {
      const all = job[name] + chunk;
      job[name] = all.length > MAX_JOB_CHARS ? all.slice(-MAX_JOB_CHARS / 2) : all;
    });
  }
  child.on("error", (err) => {
    job.stderr += err.message;
    job.exitCode = 1;
    job.done = true;
  });
  child.on("close", (code) => {
    job.exitCode = code ?? 1;
    job.done = true;
  });
  return jobId;
}

const text = (args: Args, name: string): string => {
  const value = args[name];
  if (typeof value !== "string") throw new Error(`${name} must be a string.`);
  return value;
};

const pathOf = (args: Args): string => path.resolve(WORKSPACE_ROOT, text(args, "path").trim());

/** `result` with each stream cut to its first MAX_STREAM_CHARS, or its last (`tail`), saying whether one was. */
function streams<T extends { stdout: string; stderr: string }>(result: T, tail = false): T & { truncated: boolean } {
  const cut = (s: string) => (tail ? s.slice(-MAX_STREAM_CHARS) : s.slice(0, MAX_STREAM_CHARS));
  return {
    ...result,
    stdout: cut(result.stdout),
    stderr: cut(result.stderr),
    truncated: result.stdout.length > MAX_STREAM_CHARS || result.stderr.length > MAX_STREAM_CHARS,
  };
}

async function run(args: Args): Promise<Result> {
  try {
    const { stdout, stderr } = await execAsync(text(args, "command"), { cwd: WORKSPACE_ROOT, encoding: "utf8", shell: "/bin/bash", maxBuffer: MAX_COMMAND_BUFFER });
    return streams({ stdout, stderr, exitCode: 0 });
  } catch (err) {
    const { stdout, stderr, code } = err as { stdout?: unknown; stderr?: unknown; code?: unknown };
    if (typeof stdout !== "string" || typeof stderr !== "string") throw err;
    return streams({ stdout, stderr, exitCode: typeof code === "number" ? code : 1 });
  }
}

async function start(args: Args): Promise<Result> {
  return { jobId: startJob(text(args, "command")) };
}

async function job(args: Args): Promise<Result> {
  const found = jobs.get(text(args, "jobId"));
  return found ? { ...streams(found, true) } : { error: "Job not found." };
}

async function sizeWithin(file: string, limit: number): Promise<number> {
  const { size } = await stat(file);
  if (size > limit) throw new Error(tooLarge(file, size, limit));
  return size;
}

const tooLarge = (file: string, size: number, limit: number) => `${file} is ${size} bytes, over the ${limit} byte limit. Read or send a part of it.`;

async function read(args: Args): Promise<Result> {
  const file = pathOf(args);
  await sizeWithin(file, MAX_FILE_BYTES);
  const bytes = await readFile(file);
  if (bytes.subarray(0, 512).includes(0)) return fileOf(file, bytes);
  if (bytes.length > MAX_TEXT_BYTES) throw new Error(`${file} is ${bytes.length} bytes of text, over the ${MAX_TEXT_BYTES} byte limit. Read a part of it with sandbox-run.`);
  return { path: file, content: bytes.toString("utf8") };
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
  const parts = (await readFile(file, "utf8")).split(from);
  const count = parts.length - 1;
  if (count === 0) return { error: `oldString not found in ${file}. Read the file and copy the exact text (including whitespace).` };
  if (count > 1 && !all) return { error: `oldString matches ${count} times in ${file}. Add surrounding context to make it unique, or pass replaceAll: true.` };
  await writeFile(file, parts.join(to));
  return { path: file, replaced: count };
}

/** The file, or `{ stream: true }` for one too large for an answer: the caller asks for it at POST /file. */
async function deliver(args: Args): Promise<Result> {
  const file = pathOf(args);
  if ((await sizeWithin(file, MAX_STREAMED_BYTES)) > MAX_FILE_BYTES) return { stream: true };
  return fileOf(file, await readFile(file));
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
    const file = pathOf((args ?? {}) as Args);
    const handle = await open(file);
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) throw new Error(`${file} is not a file.`);
      if (stats.size > MAX_STREAMED_BYTES) throw new Error(tooLarge(file, stats.size, MAX_STREAMED_BYTES));
      const body = stats.size > 0 ? handle.createReadStream({ start: 0, end: stats.size - 1 }) : Readable.from([]);
      if (stats.size === 0) await handle.close();
      return { name: path.basename(file), mimeType: mimeTypeOf(file), size: stats.size, body };
    } catch (err) {
      await handle.close().catch(() => undefined);
      throw err;
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : "The file could not be read." };
  }
}

const fileOf = (file: string, bytes: Buffer): Result => ({ name: path.basename(file), mimeType: mimeTypeOf(file), data: bytes.toString("base64") });

const TOOLS: Record<string, (args: Args) => Promise<Result>> = { run, start, job, read, write, edit, deliver };

/** Run `tool`; undefined when there is none by that name. */
export async function runTool(tool: unknown, args: unknown): Promise<Result | undefined> {
  if (typeof tool !== "string" || !Object.hasOwn(TOOLS, tool) || !args || typeof args !== "object") return undefined;
  try {
    return await TOOLS[tool]!(args as Args);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "The tool failed." };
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
