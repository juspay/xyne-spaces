/**
 * G4 B3: take the plain run text out of Redis and BullMQ, once the deploy has put the new
 * writers in (they keep ids and markers only, and every key has a TTL of a day at most).
 *   - Keys of the old shapes that never expire (a queue, a payload hash) or live more than a day
 *     (group context) are deleted. The keys that expire within the day are left: runs in flight
 *     need them, and the canary scan after that day shows none is left.
 *   - A scheduled job's scheduler and delayed jobs are rewritten to the ids the worker reads
 *     (the task and context come from the row); any other waiting job holding run text is
 *     removed, and every finished job's data and failure reason is dropped.
 * It reads and writes Redis only. Run it once, with the old pods gone.
 *
 * Usage:
 *   npx tsx --env-file=.env scripts/g4-redis-cleanup.ts --dry-run [--canary <text>]
 *   npx tsx --env-file=.env scripts/g4-redis-cleanup.ts
 * In a pod: node --import tsx/esm scripts/g4-redis-cleanup.ts, with the same options, behind the boot
 * script that gives the service its keys, if the deployment has one.
 * `--dry-run` counts what a run would change (exit 1 if anything) and, with `--canary`, scans
 * every key for the text and counts the keys that hold it by prefix, never printing a value.
 */

import { Queue } from "bullmq";
import { isRefsOnly } from "xyne-claw-shared/text-refs";
import { redisService } from "../src/redis.js";
import { errMsg } from "../src/lib/errors.js";
import { RUN_ERROR_CLASSES } from "../src/lib/run-error-class.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const at = args.indexOf("--canary");
const canary = at >= 0 ? args[at + 1] : undefined;
if (at >= 0 && !canary) throw new Error("--canary needs the text to look for");

const redis = redisService.getConnection();

/** Old keys of these families held plain text. Messaging is off, so its keys go too. */
const FAMILIES = [
  "claw:mq:*", "claw:agent-runq:queue:*", "claw:agent-runq:payloads:*", "session:*", "session-by-conv:*", "run-recovery:*", "run-recovery-session:*",
  "approval-retry:*", "capacity-retry-ctx:*", "pending-question:*", "plan-active-card:*", "plan-exec-meta:*", "plan-last-todos:*", "claw:channel:*",
  // Now under "sealed:". The plain flags still in use here (a Stop, a start) last a day at most.
  "brain-card:*", "brain-card-state:*", "claw:schedjob:card:*", "claw:design-share-msg:*", "claw:mcp-tool-names*",
];
const DAY_SEC = 86_400;
/** Fields of a job's data that hold a text (a marker once converted), and those that hold an error (a class). */
const TEXT_FIELDS = new Set(["task", "context", "rootTask", "question", "label", "placeholder", "desc", "document", "summary", "message"]);
const ERROR_FIELDS = new Set(["lastError", "reason", "error"]);

const plainText = (v: unknown, key = ""): boolean =>
  typeof v === "string" ? (ERROR_FIELDS.has(key) ? v !== "" && !RUN_ERROR_CLASSES.includes(v) : TEXT_FIELDS.has(key) && !isRefsOnly(v))
  : Array.isArray(v) ? v.some((x) => plainText(x, key))
  : v && typeof v === "object" ? Object.entries(v).some(([k, x]) => plainText(x, k))
  : false;

async function scan(match: string, each: (key: string) => Promise<void>): Promise<void> {
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", match, "COUNT", 500);
    for (const key of keys) await each(key);
    cursor = next;
  } while (cursor !== "0");
}

/** Every key's value as one string, for the canary. */
async function valueOf(key: string): Promise<string> {
  switch (await redis.type(key)) {
    case "string": return (await redis.get(key)) ?? "";
    case "list": return (await redis.lrange(key, 0, -1)).join("\n");
    case "hash": return JSON.stringify(await redis.hgetall(key));
    case "set": return (await redis.smembers(key)).join("\n");
    case "zset": return (await redis.zrange(key, 0, -1)).join("\n");
    case "stream": return JSON.stringify(await redis.xrange(key, "-", "+"));
    default: return "";
  }
}

const SLIM = ["scheduledJobId", "userId", "agentSlug", "channelId", "conversationId"];
const slim = (data: Record<string, unknown>) => Object.fromEntries(SLIM.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]));

async function main(): Promise<void> {
  const found = { keys: 0, schedulers: 0, jobs: 0, finished: 0 };

  for (const family of FAMILIES) {
    await scan(family, async (key) => {
      if (key.startsWith("claw:mq:seen:")) return;
      const ttl = await redis.ttl(key);
      if (ttl !== -1 && ttl <= DAY_SEC) return;
      found.keys++;
      if (!dryRun) await redis.del(key);
    });
  }

  const queues: string[] = [];
  await scan("bull:*:meta", async (key) => void queues.push(key.slice("bull:".length, -":meta".length)));
  for (const name of queues) {
    const queue = new Queue(name, { connection: redis });
    try {
      if (name === "agent-scheduled-jobs") {
        for (const s of await queue.getJobSchedulers()) {
          const data = (s.template?.data ?? {}) as Record<string, unknown>;
          if (!plainText(data)) continue;
          found.schedulers++;
          if (!dryRun) await queue.upsertJobScheduler(s.key, { pattern: s.pattern!, tz: s.tz! }, { name: s.name, data: slim(data) });
        }
      }
      for (const job of await queue.getJobs(["delayed", "waiting", "prioritized", "waiting-children"])) {
        if (!plainText(job.data)) continue;
        found.jobs++;
        if (dryRun) continue;
        if (name === "agent-scheduled-jobs") await job.updateData(slim(job.data));
        else await job.remove().catch((err: unknown) => console.warn(`[g4-redis-cleanup] ${name}:${job.id} not removed: ${errMsg(err)}`));
      }
      // A finished job's data and failure reason are history: all of it goes.
      for (const state of ["completed", "failed"] as const) {
        found.finished += await queue.getJobCountByTypes(state);
        if (!dryRun) await queue.clean(0, 0, state);
      }
    } finally {
      await queue.close();
    }
  }
  console.log(`[g4-redis-cleanup] oldKeys=${found.keys} schedulers=${found.schedulers} jobsWithText=${found.jobs} finishedJobs=${found.finished}${dryRun ? " (dry run)" : ""}`);

  let canaryKeys = 0;
  if (dryRun && canary) {
    const byPrefix = new Map<string, number>();
    await scan("*", async (key) => {
      if (!(await valueOf(key)).includes(canary)) return;
      canaryKeys++;
      const prefix = key.split(":").slice(0, 2).join(":");
      byPrefix.set(prefix, (byPrefix.get(prefix) ?? 0) + 1);
    });
    console.log(`[g4-redis-cleanup] canary in ${canaryKeys} key(s)${[...byPrefix].map(([p, n]) => ` ${p}=${n}`).join("")}`);
  }
  process.exitCode = dryRun && (found.keys + found.schedulers + found.jobs + found.finished + canaryKeys > 0) ? 1 : 0;
}

main()
  .catch((err) => {
    console.error(`[g4-redis-cleanup] ${errMsg(err)}`);
    process.exitCode = 1;
  })
  .finally(() => void redisService.disconnect());
