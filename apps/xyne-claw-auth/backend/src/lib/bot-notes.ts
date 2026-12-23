/**
 * Bot notes: Spaces' signed word that claw-auth may act as the agents of one workspace (Spaces
 * claw/botNote.ts). Sent back when claw-auth asks Spaces for a bot's token or a directory read
 * (lib/spaces-agent-client.ts). They come from:
 *   - `x-claw-bot-note` on an event, a card click, a chat or a run Spaces starts (a day),
 *   - the session of a person using Claw's own pages (a day),
 *   - the session of a person approving a scheduled job (90 days, while they are active).
 *
 * Kept in Redis, as a retry, a callback or a job may run on another replica: one hash per workspace,
 * with the day note that lasts longest and each person's job note, as `<exp>|<note>`.
 */

import type { NextFunction, Request, Response } from "express";
import { decodeProtectedHeader, importSPKI, jwtVerify } from "jose";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";

const log = createLogger("bot-notes");

export const BOT_NOTE_HEADER = "x-claw-bot-note";
const BOT_NOTE_TYP = "claw-bot-note+jwt";
/** While Redis is down its client queues commands: a request waits this long once, then none does for a while. */
const REDIS_WAIT_MS = 300;
const REDIS_PAUSE_MS = 10_000;
/** Job notes tried for one call: each may be from someone who has left. */
const MAX_JOB_NOTES = 5;
/** A day note with less than this left is renewed: a run started now may outlast it. */
const RENEW_BEFORE_SECONDS = 12 * 60 * 60;

const NoteClaims = z.object({ ws: z.string().min(1), kind: z.string(), person: z.string().min(1).optional(), exp: z.number() });

const DAY = "day";
const notesKey = (workspaceId: string): string => `spaces-bot-notes:${workspaceId}`;
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** HSET unless the kept note lasts at least as long; the hash lives as long as its longest note. ARGV: field, exp, note, now. */
const KEEP_LUA = `
local kept = redis.call('HGET', KEYS[1], ARGV[1])
if kept and (tonumber(string.match(kept, '^%d+')) or 0) >= tonumber(ARGV[2]) then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2] .. '|' .. ARGV[3])
local left = tonumber(ARGV[2]) - tonumber(ARGV[4])
if redis.call('TTL', KEYS[1]) < left then redis.call('EXPIRE', KEYS[1], left) end
return 1`;
/** HDEL, unless the note was replaced meanwhile. ARGV: field, entry. */
const DROP_LUA = `if redis.call('HGET', KEYS[1], ARGV[1]) == ARGV[2] then return redis.call('HDEL', KEYS[1], ARGV[1]) end return 0`;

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

/** Keeps `note` for its workspace; false when it couldn't. A note Spaces didn't sign is dropped. Never throws. */
export async function keepBotNote(note: string): Promise<boolean> {
  try {
    const { kid, typ } = decodeProtectedHeader(note);
    const pem = kid ? CONFIG.spacesDelegationPublicKeys[kid] : undefined;
    if (!pem || typ !== BOT_NOTE_TYP) throw new Error("unknown key or type");
    const { payload } = await jwtVerify(note, await importSPKI(pem, "ES256"), {
      algorithms: ["ES256"],
      issuer: "xyne-spaces",
      audience: "xyne-spaces-api",
    });
    const { ws, kind, person, exp } = NoteClaims.parse(payload);
    if (kind === "job" && !person) throw new Error("a job note names no person");
    const field = kind === "job" ? `job:${person}` : DAY;
    await onRedis((redis) => redis.eval(KEEP_LUA, 1, notesKey(ws), field, String(exp), note, String(nowSeconds())));
    return true;
  } catch (err) {
    log.warn(`[bot-notes] note not kept: ${errMsg(err)}`);
    return false;
  }
}

interface KeptNote {
  field: string;
  entry: string;
  exp: number;
  note: string;
}

function kept(field: string, entry: string): KeptNote {
  const at = entry.indexOf("|");
  return { field, entry, exp: Number(entry.slice(0, at)), note: entry.slice(at + 1) };
}

/** Whether `workspaceId` has a day note with enough time left for a run started now. */
export async function hasDayNote(workspaceId: string): Promise<boolean> {
  const entry = await onRedis((redis) => redis.hget(notesKey(workspaceId), DAY));
  return !!entry && kept(DAY, entry).exp > nowSeconds() + RENEW_BEFORE_SECONDS;
}

/** The workspace's live notes: the day note first, then the job notes, newest first. */
async function notesOf(workspaceId: string): Promise<KeptNote[]> {
  try {
    const all = Object.entries(await onRedis((redis) => redis.hgetall(notesKey(workspaceId))));
    const live = all.map(([field, entry]) => kept(field, entry)).filter(({ exp }) => exp > nowSeconds());
    const jobs = live.filter(({ field }) => field !== DAY).sort((a, b) => b.exp - a.exp);
    return [...live.filter(({ field }) => field === DAY), ...jobs.slice(0, MAX_JOB_NOTES)];
  } catch (err) {
    log.warn(`[bot-notes] notes not read: ${errMsg(err)}`);
    return [];
  }
}

/** Spaces' answer to a note: "gone" when the person who gave it has left, "refused" for any other no. */
export type NoteAnswer = "gone" | "refused" | null;

/**
 * Runs a Spaces call with the workspace's notes in turn, while Spaces refuses them (`answer`), and
 * last without one: Spaces decides whether it needs a note.
 */
export async function withBotNote<T>(workspaceId: string, answer: (err: unknown) => NoteAnswer, call: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  for (const { field, entry, note } of await notesOf(workspaceId)) {
    try {
      return await call({ [BOT_NOTE_HEADER]: note });
    } catch (err) {
      const said = answer(err);
      if (!said) throw err;
      if (said === "gone") {
        void onRedis((redis) => redis.eval(DROP_LUA, 1, notesKey(workspaceId), field, entry)).catch(() => undefined);
      }
    }
  }
  return call({});
}

/** Keeps the bot note a request carries before its route runs. Its signature is the check: any route may bring one. */
export async function keepRequestBotNote(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const note = req.headers[BOT_NOTE_HEADER];
  if (typeof note === "string" && note) await keepBotNote(note);
  next();
}
