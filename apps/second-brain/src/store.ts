import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { CONFIG } from "./config.js";
import { SCHEMA_MD } from "./schema-doc.js";

/** Pages follow the shape of knowledge, not a domain: see design decision "knowledge-shape". */
export const PAGE_TYPES = ["thing", "event"] as const;
export type PageType = (typeof PAGE_TYPES)[number];

/** Fixed states for status events, so the Tracks table can be computed (decision "project-logbook"). */
export const STATES = ["not-started", "in-progress", "blocked", "in-review", "done", "dropped"] as const;

/** A track with no status event for this long is shown as stale. */
export const STALE_DAYS = 14;

const USER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

export function assertUserId(userId: string): string {
  if (!USER_ID_RE.test(userId)) throw new HttpError(400, `Invalid user id: ${userId}`);
  return userId;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface BrainPaths {
  root: string;
  raw: string;
  wiki: string;
  index: string;
  log: string;
  schema: string;
  state: string;
}

export function brainPaths(userId: string): BrainPaths {
  const root = join(CONFIG.root, assertUserId(userId));
  return {
    root,
    raw: join(root, "raw"),
    wiki: join(root, "wiki"),
    index: join(root, "index.md"),
    log: join(root, "log.md"),
    schema: join(root, "SCHEMA.md"),
    state: join(root, ".brain", "state.json"),
  };
}

/** Create the folder layout for a user's brain if it does not exist yet. */
export function ensureBrain(userId: string): BrainPaths {
  const p = brainPaths(userId);
  mkdirSync(p.raw, { recursive: true });
  for (const t of PAGE_TYPES) mkdirSync(join(p.wiki, t), { recursive: true });
  mkdirSync(join(p.root, ".brain"), { recursive: true });
  // Written once here; builds refresh it (writeSchema), so a long-running import with older code
  // can't overwrite a newer rules file.
  if (!existsSync(p.schema)) writeFileSync(p.schema, SCHEMA_MD);
  if (!existsSync(p.log)) writeFileSync(p.log, "# Log\n\n");
  if (!existsSync(p.index)) writeFileSync(p.index, "# Index\n\n_Empty — upload a source and build._\n");
  return p;
}

/** Refresh the rules file from the running code; called at the start and end of every build. */
export function writeSchema(userId: string): void {
  writeFileSync(brainPaths(userId).schema, SCHEMA_MD);
}

export type SourceStatus = "pending" | "compiling" | "compiled" | "failed";

export interface SourceState {
  status: SourceStatus;
  compiledAt?: string;
  error?: string;
  pagesCreated?: string[];
  pagesUpdated?: string[];
  warnings?: string[];
  costUsd?: number;
  /** Other sources compiled in the same agent run. */
  batch?: string[];
}

export interface BrainState {
  sources: Record<string, SourceState>;
}

export function readState(userId: string): BrainState {
  const p = brainPaths(userId);
  if (!existsSync(p.state)) return { sources: {} };
  return JSON.parse(readFileSync(p.state, "utf8")) as BrainState;
}

export function updateState(userId: string, fn: (s: BrainState) => void): BrainState {
  const p = ensureBrain(userId);
  const state = readState(userId);
  fn(state);
  const tmp = `${p.state}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, p.state);
  return state;
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Append-only history with a grep-able prefix: `## [YYYY-MM-DD] kind | title`. */
export function appendLog(userId: string, kind: string, title: string, details: string[] = []): void {
  const p = ensureBrain(userId);
  const lines = [`## [${today()}] ${kind} | ${title}`, ...details.map((d) => `- ${d}`), ""];
  appendFileSync(p.log, lines.join("\n") + "\n");
}
