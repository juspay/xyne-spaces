/**
 * Run ownership registry — claw's second deliberate Redis use (owner-approved,
 * scoped to the XYNE_RUN_QUEUE worker path only).
 *
 * BullMQ redelivers a stalled job after lockDuration. The previous pod may be
 * alive-but-choked rather than dead: when it un-chokes, its callback, its GCS
 * session flush and its progress posts would clobber the new runner's newer
 * state. Ownership beats arrival order — a run holds `claw:run-owner:<sessionId>`
 * with a heartbeated 3-minute TTL, and the moment the key is held by ANOTHER runner
 * every output channel goes silent (see the fenced-session set below). A missing
 * key is re-claimed by the heartbeat, never treated as a loss — a claim that
 * failed open (Redis briefly unreachable) must not fence its own run.
 *
 * The TTL matches BullMQ's lockDuration, but expiry alone can no longer decide a
 * takeover: a frozen-but-alive pod (seen in prod: 5-minute event-loop freezes)
 * lets every key lapse exactly like a dead one, and stealing from it fences and
 * aborts every run it still holds the moment it wakes. Liveness is therefore
 * published separately, from the loop-watchdog worker thread — an event loop of
 * its own that a blocked main thread cannot stall — as `claw:pod-alive:<pod>`
 * with a 120s TTL rewritten every 30s. The same worker also refreshes the owner
 * keys, so a frozen pod keeps its ownership even while its main thread is stuck.
 *
 * Redelivery therefore asks ownerStatus(): free → claim; mine → claim; held by a
 * pod whose alive key EXISTS → FROZEN, defer and never steal; held by a pod with
 * no alive key → DEAD, take over immediately. The claim itself is a compare-and-set
 * that only replaces the exact dead holder that was inspected, so two workers
 * racing for the same session cannot both win. Owner tokens are `<pod>:<signed record>`,
 * signed with the runtime's key for one session: other services share this Redis, and a
 * holder no pod signed neither ends a run nor counts as one that is alive.
 *
 * Fail-open on every Redis error: a registry outage must never block execution.
 */

import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import { hostname, networkInterfaces } from "node:os";
import { createLogger } from "./logger.js";
import { redisConnectionOptions } from "./redis.js";
import { readPodAddress, readPodRecord, signPodAddress, signPodRecord } from "./service-assertion.js";

const clog = createLogger("run-ownership");

export const OWNERSHIP_TTL_SECONDS = 180;
export const OWNERSHIP_REFRESH_INTERVAL_MS = 15_000;
export const POD_ALIVE_TTL_SECONDS = 120;
export const POD_ALIVE_REFRESH_INTERVAL_MS = 30_000;
export const OWNER_KEY_PREFIX = "claw:run-owner:";
export const POD_ALIVE_KEY_PREFIX = "claw:pod-alive:";
export const POD_ADDR_KEY_PREFIX = "claw:pod-addr:";

let client: Redis | null = null;
let disabled = false;
let warnedOnce = false;

function keyFor(sessionId: string): string {
  return `${OWNER_KEY_PREFIX}${sessionId}`;
}

export function podAliveKey(pod: string): string {
  return `${POD_ALIVE_KEY_PREFIX}${pod}`;
}

export function podName(): string {
  return process.env["POD_ID"] ?? hostname();
}

export function podAddrKey(pod: string): string {
  return `${POD_ADDR_KEY_PREFIX}${pod}`;
}

function ownIpv4(): string | null {
  const fromEnv = process.env["POD_IP"]?.trim();
  if (fromEnv) return fromEnv;
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === "IPv4" && !addr.internal) return addr.address;
    }
  }
  return null;
}

let podAddrTimer: ReturnType<typeof setInterval> | null = null;

export function startPodAddressPublisher(port: number): void {
  if (podAddrTimer) return;
  const ip = ownIpv4();
  if (!ip) {
    clog.warn("[run-ownership] no non-internal IPv4 found — pod address not published; /debug cannot be routed to this pod");
    return;
  }
  const url = `http://${ip}:${port}`;
  const publish = async (): Promise<void> => {
    const c = getClient();
    if (!c) return;
    try {
      await c.set(podAddrKey(podName()), signPodAddress(podName(), url, POD_ALIVE_TTL_SECONDS), "EX", POD_ALIVE_TTL_SECONDS);
    } catch (err) {
      warnFailOpen("pod-addr", err);
    }
  };
  void publish();
  podAddrTimer = setInterval(() => { void publish(); }, POD_ALIVE_REFRESH_INTERVAL_MS);
  podAddrTimer.unref();
}

/** The address `pod` published. One no pod signed reads as none: the caller then answers from here. */
export async function podAddress(pod: string): Promise<string | null> {
  const c = getClient();
  if (!c) return null;
  try {
    const value = await c.get(podAddrKey(pod));
    return typeof value === "string" ? readPodAddress(value, pod) : null;
  } catch (err) {
    warnFailOpen("pod-addr-read", err);
    return null;
  }
}

/** The pod that signed `token` to hold `sessionId`; null when none did. */
export function ownerPodFromToken(token: string, sessionId: string): string | null {
  const cut = token.lastIndexOf(":");
  if (cut <= 0) return null;
  const pod = token.slice(0, cut);
  const claims = readPodRecord("xyne-run-owner+jwt", token.slice(cut + 1));
  return claims?.["pod"] === pod && claims["sid"] === sessionId ? pod : null;
}

function warnFailOpen(op: string, err: unknown): void {
  if (warnedOnce) return;
  warnedOnce = true;
  clog.warn(
    `[run-ownership] ${op} failed — failing open (no ownership fencing until Redis recovers; one pod per run is up to the data plane's lease): ${err instanceof Error ? err.message : String(err)}`,
  );
}

function getClient(): Redis | null {
  if (disabled) return null;
  if (client) return client;
  const connection = redisConnectionOptions();
  if (!connection) {
    disabled = true;
    clog.warn("[run-ownership] REDIS_HOST not set — ownership fencing disabled");
    return null;
  }
  if (!client) {
    client = new Redis({
      ...connection,
      connectTimeout: 3_000,
      maxRetriesPerRequest: 1,
    });
    client.on("error", (err: Error) => {
      clog.warn(`[run-ownership] connection error: ${err.message}`);
    });
  }
  return client;
}

export function ownershipClient(): Redis | null {
  return getClient();
}

export function warmOwnershipClient(): void {
  getClient();
}

export function __setOwnershipClientForTests(stub: Redis | null): void {
  client = stub;
  disabled = false;
  warnedOnce = false;
}

export function createOwnerToken(sessionId: string): string {
  const pod = podName();
  return `${pod}:${signPodRecord("xyne-run-owner+jwt", { pod, sid: sessionId, jti: randomUUID() })}`;
}

export const OWNERSHIP_CLAIM_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current == false or current == ARGV[1] or (ARGV[3] ~= '' and current == ARGV[3]) then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return 1
end
return 0`;

export async function claimOwnership(sessionId: string, ownerToken: string, takeoverFrom?: string | null): Promise<boolean> {
  const c = getClient();
  if (!c) return true;
  try {
    const res = await c.eval(
      OWNERSHIP_CLAIM_SCRIPT,
      1,
      keyFor(sessionId),
      ownerToken,
      String(OWNERSHIP_TTL_SECONDS),
      takeoverFrom ?? "",
    );
    return Number(res) === 1;
  } catch (err) {
    warnFailOpen("claim", err);
    return true;
  }
}

export const OWNERSHIP_REFRESH_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current == false or current == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return 1
end
return 0`;

export async function refreshOwnership(sessionId: string, ownerToken: string): Promise<boolean> {
  const c = getClient();
  if (!c) return true;
  try {
    const res = await c.eval(OWNERSHIP_REFRESH_SCRIPT, 1, keyFor(sessionId), ownerToken, String(OWNERSHIP_TTL_SECONDS));
    return Number(res) === 1;
  } catch (err) {
    warnFailOpen("refresh", err);
    return true;
  }
}

export async function isOwnedByOther(sessionId: string, ownerToken: string): Promise<boolean> {
  const c = getClient();
  if (!c) return false;
  try {
    const current = await c.get(keyFor(sessionId));
    return typeof current === "string" && current.length > 0 && current !== ownerToken;
  } catch (err) {
    warnFailOpen("lookup", err);
    return false;
  }
}

export type OwnerStatus = "free" | "mine" | "alive-other" | "dead-other";

export interface OwnerSnapshot {
  status: OwnerStatus;
  holder: string | null;
}

export async function inspectOwner(sessionId: string, myToken: string): Promise<OwnerSnapshot> {
  const c = getClient();
  if (!c) return { status: "free", holder: null };
  try {
    const current = await c.get(keyFor(sessionId));
    if (typeof current !== "string" || current.length === 0) return { status: "free", holder: null };
    if (current === myToken) return { status: "mine", holder: current };
    const pod = ownerPodFromToken(current, sessionId);
    if (!pod) return { status: "dead-other", holder: current };
    const alive = await c.exists(podAliveKey(pod));
    return { status: Number(alive) > 0 ? "alive-other" : "dead-other", holder: current };
  } catch (err) {
    warnFailOpen("owner-status", err);
    return { status: "free", holder: null };
  }
}

export async function ownerStatus(sessionId: string, myToken: string): Promise<OwnerStatus> {
  return (await inspectOwner(sessionId, myToken)).status;
}

export async function currentOwnerPod(sessionId: string): Promise<string | null> {
  const c = getClient();
  if (!c) return null;
  try {
    const current = await c.get(keyFor(sessionId));
    return typeof current === "string" && current.length > 0 ? ownerPodFromToken(current, sessionId) : null;
  } catch (err) {
    warnFailOpen("owner-pod", err);
    return null;
  }
}

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

export async function releaseOwnership(sessionId: string, ownerToken: string): Promise<boolean> {
  const c = getClient();
  if (!c) return false;
  try {
    const res = await c.eval(RELEASE_SCRIPT, 1, keyFor(sessionId), ownerToken);
    return Number(res) === 1;
  } catch (err) {
    warnFailOpen("release", err);
    return false;
  }
}


interface OwnedSession {
  ownerToken: string;
  onLost: () => void;
}

const ownedSessions = new Map<string, OwnedSession>();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

async function heartbeatTick(): Promise<void> {
  const c = getClient();
  if (!c || ownedSessions.size === 0) return;
  const entries = [...ownedSessions.entries()];
  try {
    const pipeline = c.pipeline();
    for (const [sessionId, owned] of entries) {
      pipeline.eval(OWNERSHIP_REFRESH_SCRIPT, 1, keyFor(sessionId), owned.ownerToken, String(OWNERSHIP_TTL_SECONDS));
    }
    const results = await pipeline.exec();
    if (!results) return;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const result = results[i];
      if (!entry || !result) continue;
      const [sessionId, owned] = entry;
      const [err, value] = result;
      if (err) continue;
      if (Number(value) !== 1) void handleOwnershipLoss(sessionId, owned.ownerToken);
    }
  } catch (err) {
    warnFailOpen("heartbeat", err);
  }
}

export interface OwnershipRefreshPort {
  postMessage(message: unknown): void;
}

let refreshPort: OwnershipRefreshPort | null = null;

export function setOwnershipRefreshPort(port: OwnershipRefreshPort | null): void {
  refreshPort = port;
  if (!port) {
    if (ownedSessions.size > 0 && !heartbeatTimer) {
      heartbeatTimer = setInterval(() => { void heartbeatTick(); }, OWNERSHIP_REFRESH_INTERVAL_MS);
      heartbeatTimer.unref?.();
    }
    return;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const [sessionId, owned] of ownedSessions) {
    port.postMessage({ type: "own", sessionId, ownerToken: owned.ownerToken });
  }
}

/** Whether another pod signed for `sessionId`. Any other value in the key is replaced with `ownerToken`. */
async function takenByAnotherPod(sessionId: string, ownerToken: string): Promise<boolean> {
  const c = getClient();
  if (!c) return false;
  try {
    const current = await c.get(keyFor(sessionId));
    if (!current || current === ownerToken) return false;
    if (ownerPodFromToken(current, sessionId)) return true;
    clog.warn(`[run-ownership] session=${sessionId} was held by a value no pod signed — taking it back`);
    await claimOwnership(sessionId, ownerToken, current);
  } catch (err) {
    warnFailOpen("loss-check", err);
  }
  return false;
}

/** The refresh found another value in this run's key: the run ends here only when another pod holds it. */
export async function handleOwnershipLoss(sessionId: string, ownerToken: string): Promise<void> {
  const owned = ownedSessions.get(sessionId);
  if (!owned || owned.ownerToken !== ownerToken) return;
  const taken = await takenByAnotherPod(sessionId, ownerToken);
  if (ownedSessions.get(sessionId) !== owned) return;
  if (!taken) {
    // The watchdog stopped refreshing it when it reported the loss.
    refreshPort?.postMessage({ type: "own", sessionId, ownerToken });
    return;
  }
  ownedSessions.delete(sessionId);
  owned.onLost();
}

export function registerOwnedSession(sessionId: string, ownerToken: string, onLost: () => void): void {
  ownedSessions.set(sessionId, { ownerToken, onLost });
  if (refreshPort) {
    refreshPort.postMessage({ type: "own", sessionId, ownerToken });
    return;
  }
  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => { void heartbeatTick(); }, OWNERSHIP_REFRESH_INTERVAL_MS);
    heartbeatTimer.unref?.();
  }
}

export function unregisterOwnedSession(sessionId: string): void {
  ownedSessions.delete(sessionId);
  if (refreshPort) {
    refreshPort.postMessage({ type: "release", sessionId });
    return;
  }
  if (ownedSessions.size === 0 && heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

/** Hold a direct run's session. Once another runner holds it, its outputs here are fenced and `onLost` stops it. */
export async function advertiseRunOwner(sessionId: string, onLost: () => void): Promise<string | null> {
  const ownerToken = createOwnerToken(sessionId);
  if (!(await claimOwnership(sessionId, ownerToken))) return null;
  registerOwnedSession(sessionId, ownerToken, () => {
    fenceSession(sessionId);
    onLost();
  });
  return ownerToken;
}

export async function withdrawRunOwner(sessionId: string, ownerToken: string | null): Promise<void> {
  if (!ownerToken) return;
  unfenceSession(sessionId);
  if (ownedSessions.get(sessionId)?.ownerToken === ownerToken) unregisterOwnedSession(sessionId);
  await releaseOwnership(sessionId, ownerToken).catch(() => false);
}

const fencedSessions = new Set<string>();

export function fenceSession(sessionId: string): void {
  if (sessionId) fencedSessions.add(sessionId);
}

export function unfenceSession(sessionId: string): void {
  fencedSessions.delete(sessionId);
}

export function isFencedSession(sessionId: string | undefined | null): boolean {
  if (!sessionId || fencedSessions.size === 0) return false;
  return fencedSessions.has(sessionId);
}
