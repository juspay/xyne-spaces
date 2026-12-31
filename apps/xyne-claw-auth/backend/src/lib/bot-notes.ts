/**
 * Bot notes: Spaces' signed word that claw-auth may act as the agents of one workspace (Spaces
 * auth/core/tokens/claw/botNote.ts). Sent back when claw-auth asks Spaces for a bot's token or a directory read
 * (lib/spaces-agent-client.ts). They come from:
 *   - `x-claw-bot-note` on an event, a card click, a chat or a run Spaces starts (a day),
 *   - the session of a person using Claw's own pages (a day),
 *   - the data plane, for a run a person's scheduled-job approval started: its job ticket (a day),
 *     which names the workspace they approved (its plane/devices.rs `job_ticket`).
 *
 * Kept in Redis, as a retry, a callback or a job may run on another replica: per workspace, Spaces'
 * note and each approver's job ticket (Spaces may refuse one person's and take another's), the one
 * that lasts longest of each, as `<exp>|<the note, by signNote>`.
 */

import type { NextFunction, Request, Response } from "express";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { z } from "zod";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { issuerKey } from "./service-assertion.js";
import { readNote, signNote } from "./session-note.js";

const log = createLogger("bot-notes");

export const BOT_NOTE_HEADER = "x-claw-bot-note";
/** The field of Spaces' own note; a job ticket's is `job:<approver>`. */
const NOTE = "note";
/** What claw-auth keeps, by the token's `typ`: who signs it, and its field in the workspace's hash. */
const KINDS: Record<string, { issuer: string; field: (om?: string) => string }> = {
  "claw-bot-note+jwt": { issuer: "xyne-spaces", field: () => NOTE },
  "claw-job-ticket+jwt": { issuer: "xyne-claw-data-plane", field: (om) => `job:${om}` },
};
/** While Redis is down its client queues commands: a request waits this long once, then none does for a while. */
const REDIS_WAIT_MS = 300;
const REDIS_PAUSE_MS = 10_000;
/** A note with less than this left is renewed: a run started now may outlast it. */
const RENEW_BEFORE_SECONDS = 12 * 60 * 60;

const NoteClaims = z.object({ ws: z.string().min(1), om: z.string().optional(), exp: z.number() });

const notesKey = (workspaceId: string): string => `sealed:spaces-bot-notes:${workspaceId}`;
const notePlace = (workspaceId: string, field: string): string => `${notesKey(workspaceId)}:${field}`;
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** Sets the field unless what it holds lasts at least as long; drops ended ones. ARGV: field, exp, note, now, an entry to replace whatever it says. */
const KEEP_LUA = `
local kept = redis.call('HGETALL', KEYS[1])
for i = 1, #kept, 2 do
  local exp = tonumber(string.match(kept[i + 1], '^%d+')) or 0
  if exp <= tonumber(ARGV[4]) then redis.call('HDEL', KEYS[1], kept[i])
  elseif kept[i] == ARGV[1] and kept[i + 1] ~= ARGV[5] and exp >= tonumber(ARGV[2]) then return 0 end
end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2] .. '|' .. ARGV[3])
local ttl = tonumber(ARGV[2]) - tonumber(ARGV[4])
if redis.call('TTL', KEYS[1]) < ttl then redis.call('EXPIRE', KEYS[1], ttl) end
return 1`;

let pausedUntil = 0;

async function onRedis<T>(run: (redis: ReturnType<typeof redisService.getConnection>) => Promise<T>): Promise<T> {
  if (Date.now() < pausedUntil) throw new Error("Redis is not answering");
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      run(redisService.getConnection()),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          pausedUntil = Date.now() + REDIS_PAUSE_MS;
          reject(new Error(`no answer in ${REDIS_WAIT_MS} ms`));
        }, REDIS_WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Keeps `note` for its workspace; false when it couldn't. One not signed by Spaces or the data plane is dropped. Never throws. */
export async function keepBotNote(note: string): Promise<boolean> {
  try {
    const { kid, typ } = decodeProtectedHeader(note);
    const kind = typ && Object.hasOwn(KINDS, typ) ? KINDS[typ] : undefined;
    const key = kind && kid ? issuerKey(kind.issuer, kid) : null;
    if (!kind || !key) throw new Error("unknown key or type");
    const { payload } = await jwtVerify(note, key, {
      algorithms: ["ES256"],
      issuer: kind.issuer,
      audience: "xyne-spaces-api",
    });
    const { ws, om, exp } = NoteClaims.parse(payload);
    const field = kind.field(om);
    const entry = (await onRedis((redis) => redis.hgetall(notesKey(ws))))[field] ?? "";
    const unreadable = openEntry(ws, field, entry) === null ? entry : "";
    await onRedis((redis) => redis.eval(KEEP_LUA, 1, notesKey(ws), field, String(exp), signNote(notePlace(ws, field), note), String(nowSeconds()), unreadable));
    return true;
  } catch (err) {
    log.warn(`[bot-notes] note not kept: ${errMsg(err)}`);
    return false;
  }
}

const openEntry = (workspaceId: string, field: string, entry: string): string | null =>
  readNote<string>(notePlace(workspaceId, field), entry.slice(entry.indexOf("|") + 1));

/** What the workspace has that is still live: Spaces' note, then the job tickets, newest first. */
async function keptNotes(workspaceId: string): Promise<Array<{ field: string; exp: number; note: string }>> {
  const entries = await onRedis((redis) => redis.hgetall(notesKey(workspaceId)));
  return Object.entries(entries)
    .map(([field, entry]) => ({ field, exp: Number(entry.split("|")[0]), note: openEntry(workspaceId, field, entry) }))
    .filter((kept): kept is { field: string; exp: number; note: string } => kept.note !== null && kept.exp > nowSeconds())
    .sort((a, b) => Number(b.field === NOTE) - Number(a.field === NOTE) || b.exp - a.exp);
}

/** Whether `workspaceId` has a note of Spaces' with enough time left for a run started now. */
export async function hasBotNote(workspaceId: string): Promise<boolean> {
  return (await keptNotes(workspaceId)).some(({ field, exp }) => field === NOTE && exp > nowSeconds() + RENEW_BEFORE_SECONDS);
}

/** Runs a Spaces call with the workspace's notes in turn while Spaces refuses them (`refused`). With none, Spaces refuses the call. */
export async function withBotNote<T>(workspaceId: string, refused: (err: unknown) => boolean, call: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  const notes = await keptNotes(workspaceId).catch((err) => {
    log.warn(`[bot-notes] notes not read: ${errMsg(err)}`);
    return [];
  });
  for (const { note } of notes.slice(0, -1)) {
    try {
      return await call({ [BOT_NOTE_HEADER]: note });
    } catch (err) {
      if (!refused(err)) throw err;
    }
  }
  const last = notes.at(-1);
  return call(last ? { [BOT_NOTE_HEADER]: last.note } : {});
}

/** Keeps the bot note a request carries before its route runs. Its signature is the check: any route may bring one. */
export async function keepRequestBotNote(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const note = req.headers[BOT_NOTE_HEADER];
  if (typeof note === "string" && note) await keepBotNote(note);
  next();
}
