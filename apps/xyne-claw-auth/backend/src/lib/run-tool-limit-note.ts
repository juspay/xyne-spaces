/**
 * The run's tool limit (xyne-claw-shared run-tool-limit.ts), noted per session for claw-auth's
 * own gates: the MCP listing and call routes and the knowledge-base dispatch read it here, by the
 * session the run's token names, as SDLC runs are noted (sdlc-run-tools.ts). Signed, so only
 * claw-auth writes one; start-run writes it before the run starts, and refuses the run when it
 * cannot. The runner narrows its own tools as well (claw routes/run.ts); the knowledge-base tools
 * are limited only here, so for knowledge this note is the one gate.
 */
import { parseRunToolLimit, type RunToolLimit } from "xyne-claw-shared";
import { redisService } from "../redis.js";
import { readNote, signNote } from "./session-note.js";

/** As long as the session itself (session-context.ts SESSION_TTL): a missing note reads as no limit. */
const RUN_TOOL_LIMIT_TTL_SECONDS = 24 * 60 * 60;
const runToolLimitKey = (sessionId: string) => `sealed:run-tool-limit:${sessionId}`;

export async function markRunToolLimit(sessionId: string, limit: RunToolLimit): Promise<void> {
  const key = runToolLimitKey(sessionId);
  await redisService.getConnection().set(key, signNote(key, limit), "EX", RUN_TOOL_LIMIT_TTL_SECONDS);
}

/**
 * The limit noted for this session, or `undefined` for a run that has none. A note that is there
 * but unreadable, or a Redis that cannot answer, throws: the gate refuses rather than lists all.
 */
export async function runToolLimitFor(sessionId: string): Promise<RunToolLimit | undefined> {
  const key = runToolLimitKey(sessionId);
  const raw = await redisService.getConnection().get(key);
  if (raw === null) return undefined;
  const note = readNote<unknown>(key, raw);
  const limit = parseRunToolLimit(note);
  if (note === null || limit === undefined || limit === "invalid") throw new Error(`the tool limit noted for session ${sessionId} cannot be read`);
  return limit;
}
