import { randomUUID } from "node:crypto";
import { compileSources, reindexBrain, type CompileEvent } from "./compile.js";
import { CONFIG } from "./config.js";
import { commitBrain } from "./git.js";
import { runPeopleJob } from "./people.js";
import { analyze, applyProposal, setProposalStatus } from "./reconcile.js";
import { readMeta } from "./sources.js";
import { ensureBrain, updateState } from "./store.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type JobKind = "compile" | "reindex" | "import-spaces" | "people" | "apply-proposal";
export type JobStatus = "queued" | "running" | "done" | "failed";

export interface Job {
  id: string;
  userId: string;
  kind: JobKind;
  sourceId?: string;
  /** import-spaces: channel id and how many recent threads. */
  channelId?: string;
  /** apply-proposal */
  proposalId?: string;
  limit?: number;
  title: string;
  status: JobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
  /** Network-failure retries so far (compile jobs). */
  attempts?: number;
}

/** Errors that mean "the connection dropped", not "this source is bad": retried after the network is back. */
const NETWORK_ERROR = /stalled|network|disconnect|connection|ECONN|ENOTFOUND|EAI_AGAIN|timed? ?out|fetch failed|stream (error|closed)|reconnect|socket|502|503|504|unavailable|offline/i;
const MAX_NETWORK_RETRIES = 3;
/** The model account is out of quota: every further run would fail the same way, so the queue pauses. */
const QUOTA_ERROR = /usage limit|limit reached|hit your limit|quota|purchase more credits|insufficient credits|rate.?limit|429/i;
let paused: string | null = null;

/** "… try again at 6:51 PM" → that time (today, or tomorrow if already past) plus a minute of slack. */
export function resumeTime(error: string, now = new Date()): Date | null {
  // Codex: "try again at 6:51 PM"; Claude: "resets 7pm" / "resets at 7:30 PM".
  const m = /(?:try again at|resets?(?: at)?)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(error);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if ((m[3] ?? "").toLowerCase() === "pm") h += 12;
  if (!m[3] && Number(m[1]) === 12) h = 12;
  const at = new Date(now);
  at.setHours(h, Number(m[2] ?? 0) + 1, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}

export function pauseReason(): string | null {
  return paused;
}

export type JobMessage =
  | { type: "job"; job: Job }
  | { type: "event"; jobId: string; event: CompileEvent; at: string };

type Listener = (msg: JobMessage) => void;

const jobs: Job[] = [];
const queue: Job[] = [];
const listeners = new Map<string, Set<Listener>>();
/** Jobs running now; compiles may overlap (BRAIN_WORKERS), every other kind runs alone. */
let workers = CONFIG.agent.workers;
let active = 0;
let runningCompiles = 0;
let exclusive = false;

export function subscribe(userId: string, fn: Listener): () => void {
  const set = listeners.get(userId) ?? new Set();
  set.add(fn);
  listeners.set(userId, set);
  return () => set.delete(fn);
}

function publish(userId: string, msg: JobMessage): void {
  for (const fn of listeners.get(userId) ?? []) fn(msg);
}

function touch(job: Job, patch: Partial<Job>): void {
  Object.assign(job, patch);
  publish(job.userId, { type: "job", job });
}

export function listJobs(userId: string): Job[] {
  return jobs.filter((j) => j.userId === userId).slice(-50).reverse();
}

export function isQueued(userId: string, sourceId: string): boolean {
  return jobs.some((j) => j.userId === userId && j.sourceId === sourceId && (j.status === "queued" || j.status === "running"));
}

/** Change how many compiles run at once, without a restart. Lowering it lets running jobs finish. */
export function setWorkers(n: number): number {
  workers = Math.max(1, Math.min(8, Math.floor(n) || 1));
  drain();
  return workers;
}

export function workerCount(): number {
  return workers;
}

/** Resume after a pause (e.g. a usage limit): called when the owner presses Build again. */
export function resume(): void {
  paused = null;
  void drain();
}

export function enqueue(userId: string, kind: JobKind, sourceId?: string, opts: { channelId?: string; limit?: number; proposalId?: string } = {}): Job {
  const title =
    kind === "reindex"
      ? "Rebuild Vespa index"
      : kind === "import-spaces"
        ? `Import Spaces channel ${opts.channelId}`
        : kind === "people"
          ? "Update person pages"
          : kind === "apply-proposal"
            ? `Apply reconcile proposal ${opts.proposalId}`
        : (readMeta(userId, sourceId!)?.title ?? sourceId!);
  const job: Job = { id: randomUUID(), userId, kind, sourceId, ...opts, title, status: "queued", createdAt: new Date().toISOString() };
  jobs.push(job);
  queue.push(job);
  publish(userId, { type: "job", job });
  if (!paused) void drain();
  return job;
}

function sourceLines(userId: string, sourceId: string): number {
  try {
    return readFileSync(join(ensureBrain(userId).raw, `${sourceId}.md`), "utf8").split("\n").length;
  } catch {
    return 0;
  }
}

/** The compile jobs that follow `first` in the queue and fit in the same agent run. */
function takeBatch(first: Job): Job[] {
  const batch = [first];
  let lines = sourceLines(first.userId, first.sourceId!);
  while (batch.length < CONFIG.agent.batchMax && queue.length) {
    const next = queue[0];
    if (next.kind !== "compile" || next.userId !== first.userId) break;
    const n = sourceLines(next.userId, next.sourceId!);
    if (lines + n > CONFIG.agent.batchLines) break;
    batch.push(queue.shift()!);
    lines += n;
  }
  return batch;
}

/**
 * Start queued jobs while there is room. Compiles run up to BRAIN_WORKERS at a time: two agents
 * can't overwrite each other's page edits, because Claude Code refuses a Write/Edit to a file that
 * changed since the agent read it. People, reconcile, import and reindex jobs rewrite pages wholesale,
 * so they wait for an empty house and run alone, in queue order.
 */
function drain(): void {
  while (!paused && queue.length && !exclusive && active < workers) {
    const head = queue[0];
    if (head.kind !== "compile" && active > 0) return;
    const job = queue.shift()!;
    // A compile picks up the small compiles queued behind it; they share one agent run.
    const batch = job.kind === "compile" ? takeBatch(job) : [job];
    active++;
    if (job.kind === "compile") runningCompiles++;
    else exclusive = true;
    void runJob(job, batch).finally(() => {
      active--;
      if (job.kind === "compile") runningCompiles--;
      else exclusive = false;
      drain();
    });
  }
}

async function runJob(job: Job, batch: Job[]): Promise<void> {
  const emit = (event: CompileEvent) => {
    for (const b of batch) publish(b.userId, { type: "event", jobId: b.id, event, at: new Date().toISOString() });
  };
  const startedAt = new Date().toISOString();
  for (const b of batch) touch(b, { status: "running", startedAt });
  try {
    if (job.kind === "compile") {
      const ids = batch.map((b) => b.sourceId!);
      const r = await compileSources(job.userId, ids, emit);
      if (r.ok) commitBrain(job.userId, `compile: ${batch.length === 1 ? job.title : batch.map((b) => b.title).join(" | ")}`);
      const pending = (error?: string) =>
        updateState(job.userId, (s) => {
          for (const id of ids) s.sources[id] = { status: "pending", error };
        });
      if (!r.ok && QUOTA_ERROR.test(r.error ?? "")) {
        // Out of quota: keep these and every queued source pending, stop the queue until the next Build.
        paused = `Paused: the model account hit its usage limit (${(r.error ?? "").slice(0, 160)}). Press Build wiki to resume.`;
        pending();
        for (const b of batch) touch(b, { status: "queued", error: paused });
        queue.unshift(...batch);
        const at = resumeTime(r.error ?? "");
        if (at) {
          paused += ` Resuming automatically at ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;
          setTimeout(resume, at.getTime() - Date.now());
        }
        emit({ kind: "status", text: paused });
        return;
      }
      if (!r.ok && NETWORK_ERROR.test(r.error ?? "") && (job.attempts ?? 0) < MAX_NETWORK_RETRIES) {
        // The connection dropped mid-run: put them back at the front, wait for the network, try again.
        const attempts = (job.attempts ?? 0) + 1;
        pending(`retrying after network error (${attempts}/${MAX_NETWORK_RETRIES})`);
        for (const b of batch) {
          b.attempts = attempts;
          touch(b, { status: "queued", error: `network error, retry ${attempts}/${MAX_NETWORK_RETRIES}: ${(r.error ?? "").slice(0, 120)}` });
        }
        // Back off 1, 2, 4 minutes so a short outage passes before the retry.
        const wait = 60_000 * 2 ** (attempts - 1);
        emit({ kind: "status", text: `Connection problem — retrying in ${wait / 60_000} min` });
        await new Promise((res) => setTimeout(res, wait));
        queue.unshift(...batch);
        return;
      }
      const shared = batch.length > 1 ? ` (batch of ${batch.length})` : "";
      for (const b of batch) {
        touch(b, {
          status: r.ok ? "done" : "failed",
          finishedAt: new Date().toISOString(),
          error: r.error,
          summary: r.ok
            ? `${r.created.length} created, ${r.updated.length} updated${r.warnings.length ? `, ${r.warnings.length} warning(s)` : ""}${r.costUsd ? ` · $${(r.costUsd / batch.length).toFixed(2)}` : ""}${shared}`
            : undefined,
        });
      }
      // After the last compile of a build, refresh person pages from what accumulated.
      // (Other workers may still be compiling: only the last one to finish queues it.)
      if (runningCompiles === 1 && !queue.some((q) => q.userId === job.userId && (q.kind === "compile" || q.kind === "people"))) {
        enqueue(job.userId, "people");
      }
    } else if (job.kind === "people") {
      const r = await runPeopleJob(job.userId, emit);
      commitBrain(job.userId, `people: ${r.written.length} page(s) written`);
      // Reconcile analysis is script-only; new proposals wait for the owner's approval.
      const proposals = analyze(job.userId);
      if (proposals.length) emit({ kind: "status", text: `${proposals.length} new reconcile proposal(s) — see Proposals` });
      touch(job, {
        status: r.failed.length && !r.written.length ? "failed" : "done",
        finishedAt: new Date().toISOString(),
        summary: `${r.written.length} written, ${r.skipped} unchanged, ${r.deferred} left for next run, ${r.candidates} with enough history${r.failed.length ? `, ${r.failed.length} failed` : ""}`,
        error: r.failed[0]?.error,
      });
    } else if (job.kind === "apply-proposal") {
      const r = await applyProposal(job.userId, job.proposalId!, emit);
      setProposalStatus(job.userId, job.proposalId!, r.ok ? "applied" : "failed", r.error);
      touch(job, {
        status: r.ok ? "done" : "failed",
        finishedAt: new Date().toISOString(),
        error: r.error,
        summary: r.ok ? `applied${r.removed.length ? `, removed ${r.removed.join(", ")}` : ""}` : undefined,
      });
    } else if (job.kind === "import-spaces") {
      const { importSpacesChannel } = await import("./connectors/spaces.js");
      const r = await importSpacesChannel(job.userId, job.channelId!, job.limit ?? 20, (text) => emit({ kind: "status", text }));
      commitBrain(job.userId, `import #${r.channel}: ${r.added} added`);
      touch(job, {
        status: "done",
        finishedAt: new Date().toISOString(),
        title: `Import #${r.channel}`,
        summary: `${r.added} added, ${r.unchanged} unchanged, ${r.skipped.length} skipped as noise${r.failed.length ? `, ${r.failed.length} failed` : ""} — press Build wiki`,
      });
    } else {
      const r = await reindexBrain(job.userId, emit);
      touch(job, {
        status: "done",
        finishedAt: new Date().toISOString(),
        summary: `${r.pages} pages, ${r.sources} sources indexed, ${r.removed} stale removed${r.invalid.length ? `, ${r.invalid.length} invalid` : ""}`,
      });
    }
  } catch (e) {
    const error = (e as Error).message;
    if (job.kind === "compile") {
      updateState(job.userId, (s) => {
        for (const b of batch) s.sources[b.sourceId!] = { status: "failed", error };
      });
    }
    for (const b of batch) touch(b, { status: "failed", finishedAt: new Date().toISOString(), error });
  }
}
