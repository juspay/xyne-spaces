/**
 * The run's tool limit (xyne-claw-shared run-tool-limit.ts), noted per session for claw-auth's
 * own gates: the MCP listing and call routes and the knowledge-base dispatch read it here, by the
 * session the run's token names, as SDLC runs are noted (sdlc-run-tools.ts). Signed, so only
 * claw-auth writes one; start-run writes it before the run starts, and refuses the run when it
 * cannot. The runner narrows its own tools as well (claw routes/run.ts); the knowledge-base tools
 * are limited only here, so for knowledge this note is the one gate.
 *
 * The same note is kept on the run's row (`metadata.runToolLimit`), which outlives Redis: a note
 * that is gone (evicted, flushed, expired) is read back from there, so a limited run never reads
 * as unlimited. Only a run whose row says nothing has no limit.
 */
import type { Prisma } from "@prisma/client";
import { parseRunToolLimit, type RunToolLimit } from "xyne-claw-shared";
import { prisma } from "../db.js";
import { redisService } from "../redis.js";
import { readNote, signNote } from "./session-note.js";

/** As long as the session itself (session-context.ts SESSION_TTL); a note gone sooner is read from the row. */
const RUN_TOOL_LIMIT_TTL_SECONDS = 24 * 60 * 60;
const runToolLimitKey = (sessionId: string) => `sealed:run-tool-limit:${sessionId}`;

export async function markRunToolLimit(sessionId: string, limit: RunToolLimit): Promise<void> {
  const key = runToolLimitKey(sessionId);
  await redisService.getConnection().set(key, signNote(key, limit), "EX", RUN_TOOL_LIMIT_TTL_SECONDS);
}

/** Written in place of a limit for a session whose row has none, so the row is read once. */
const NO_LIMIT = { none: true } as const;

/** The row's key for the sealed note (`AgentRun.metadata`). */
const ROW_KEY = "runToolLimit";

/**
 * Keep the run's limit on its row as well, once the row is written (start-run persistRunStart).
 * False when there is no row for the session: the run must not be dispatched then.
 */
export async function recordRunToolLimit(sessionId: string, limit: RunToolLimit): Promise<boolean> {
  const row = await prisma.agentRun.findUnique({ where: { sessionId }, select: { metadata: true } });
  if (!row) return false;
  const metadata = isRecord(row.metadata) ? row.metadata : {};
  await prisma.agentRun.update({
    where: { sessionId },
    data: { metadata: { ...metadata, [ROW_KEY]: signNote(runToolLimitKey(sessionId), limit) } as Prisma.InputJsonObject },
  });
  return true;
}

/**
 * The limit noted for this session, or `undefined` for a run that has none. A note that is there
 * but unreadable, or a Redis or database that cannot answer, throws: the gate refuses rather than
 * lists all. A note that is gone is read back from the run's row.
 */
export async function runToolLimitFor(sessionId: string): Promise<RunToolLimit | undefined> {
  const key = runToolLimitKey(sessionId);
  const raw = await redisService.getConnection().get(key);
  if (raw === null) return limitFromRow(sessionId);
  const note = readNote<unknown>(key, raw);
  if (isRecord(note) && note.none === true) return undefined;
  return readableLimit(sessionId, note);
}

/** The limit kept on the session's row, noted again in Redis for the calls that follow. */
async function limitFromRow(sessionId: string): Promise<RunToolLimit | undefined> {
  const key = runToolLimitKey(sessionId);
  const row = await prisma.agentRun.findUnique({ where: { sessionId }, select: { metadata: true } });
  if (!row) return undefined;
  const sealed = isRecord(row.metadata) ? row.metadata[ROW_KEY] : undefined;
  if (sealed === undefined) {
    // Only where there is still no note (NX): a limit noted meanwhile, by a limited run starting
    // in this session, is never replaced by "no limit".
    await redisService.getConnection().set(key, signNote(key, NO_LIMIT), "EX", RUN_TOOL_LIMIT_TTL_SECONDS, "NX");
    return undefined;
  }
  const limit = readableLimit(sessionId, typeof sealed === "string" ? readNote<unknown>(key, sealed) : null);
  await markRunToolLimit(sessionId, limit);
  return limit;
}

function readableLimit(sessionId: string, note: unknown): RunToolLimit {
  const limit = parseRunToolLimit(note);
  if (note === null || limit === undefined || limit === "invalid") throw new Error(`the tool limit noted for session ${sessionId} cannot be read`);
  return limit;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
