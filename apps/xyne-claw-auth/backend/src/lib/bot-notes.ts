/**
 * Bot notes: Spaces' signed word that claw-auth may act as the agents of one workspace (Spaces
 * claw/botNote.ts). Sent back when claw-auth asks Spaces for a bot's token or a directory read
 * (lib/spaces-agent-client.ts). They come from:
 *   - `x-claw-bot-note` on an event, a card click, a chat or a run Spaces starts (a day),
 *   - the session of a person using Claw's own pages (a day),
 *   - the data plane, for a run a person's scheduled-job approval started: its job ticket (a day),
 *     which names the workspace they approved (its plane/devices.rs `job_ticket`).
 *
 * Kept in Redis, as a retry, a callback or a job may run on another replica: per workspace, the
 * note and the job ticket that last longest, as `<exp>|<note>`.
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
type Slot = "note" | "job";
/** What claw-auth keeps, by the token's `typ`: who signs it, and its slot in Redis. */
const KINDS: Record<string, { issuer: string; keys: () => Record<string, string>; slot: Slot }> = {
  "claw-bot-note+jwt": { issuer: "xyne-spaces", keys: () => CONFIG.spacesDelegationPublicKeys, slot: "note" },
  "claw-job-ticket+jwt": { issuer: "xyne-claw-data-plane", keys: () => CONFIG.clawDataPlanePublicKeys, slot: "job" },
};
/** While Redis is down its client queues commands: a request waits this long once, then none does for a while. */
const REDIS_WAIT_MS = 300;
const REDIS_PAUSE_MS = 10_000;
/** A note with less than this left is renewed: a run started now may outlast it. */
const RENEW_BEFORE_SECONDS = 12 * 60 * 60;

const NoteClaims = z.object({ ws: z.string().min(1), exp: z.number() });

const noteKey = (workspaceId: string, slot: Slot): string => `spaces-bot-${slot}:${workspaceId}`;
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** SET unless the kept note lasts at least as long. ARGV: exp, note, now. */
const KEEP_LUA = `
local kept = redis.call('GET', KEYS[1])
if kept and (tonumber(string.match(kept, '^%d+')) or 0) >= tonumber(ARGV[1]) then return 0 end
redis.call('SET', KEYS[1], ARGV[1] .. '|' .. ARGV[2], 'EX', math.max(1, tonumber(ARGV[1]) - tonumber(ARGV[3])))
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
    const pem = kid ? kind?.keys()[kid] : undefined;
    if (!kind || !pem) throw new Error("unknown key or type");
    const { payload } = await jwtVerify(note, await importSPKI(pem, "ES256"), {
      algorithms: ["ES256"],
      issuer: kind.issuer,
      audience: "xyne-spaces-api",
    });
    const { ws, exp } = NoteClaims.parse(payload);
    await onRedis((redis) => redis.eval(KEEP_LUA, 1, noteKey(ws, kind.slot), String(exp), note, String(nowSeconds())));
    return true;
  } catch (err) {
    log.warn(`[bot-notes] note not kept: ${errMsg(err)}`);
    return false;
  }
}

/** What the workspace has in `slots` that is still live, in that order. */
async function keptNotes(workspaceId: string, slots: Slot[]): Promise<Array<{ exp: number; note: string }>> {
  const entries = await onRedis((redis) => redis.mget(...slots.map((slot) => noteKey(workspaceId, slot))));
  return entries.flatMap((entry) => {
    const at = entry?.indexOf("|") ?? -1;
    const exp = Number(entry?.slice(0, at));
    return entry && exp > nowSeconds() ? [{ exp, note: entry.slice(at + 1) }] : [];
  });
}

/** Whether `workspaceId` has a note of Spaces' with enough time left for a run started now. */
export async function hasBotNote(workspaceId: string): Promise<boolean> {
  return (await keptNotes(workspaceId, ["note"])).some(({ exp }) => exp > nowSeconds() + RENEW_BEFORE_SECONDS);
}

/**
 * Runs a Spaces call with the workspace's notes in turn while Spaces refuses them (`refused`), and
 * last without one: Spaces decides whether it needs a note.
 */
export async function withBotNote<T>(workspaceId: string, refused: (err: unknown) => boolean, call: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  const notes = await keptNotes(workspaceId, ["note", "job"]).catch((err) => {
    log.warn(`[bot-notes] notes not read: ${errMsg(err)}`);
    return [];
  });
  for (const { note } of notes) {
    try {
      return await call({ [BOT_NOTE_HEADER]: note });
    } catch (err) {
      if (!refused(err)) throw err;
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
