/**
 * Bitbucket call throttle, backoff and real-status classification, applied to
 * dispatched calls flagged `throttle: "bitbucket"`.
 *
 * Bitbucket Server rate-limits per token, and `@nexus2520/bitbucket-mcp-server`
 * reports every non-2xx (403, 429, 401) as the same "Permission denied …"
 * string, so a rate-limit storm reads as missing access. For each session (one
 * token) this:
 *   (a) caps concurrency and spaces out call starts, so a burst doesn't trip
 *       the limit;
 *   (b) on "Permission denied", probes Bitbucket once for the real status:
 *       401/403 fail fast; 429 or unknown back off and retry; an exhausted 429
 *       is reported as a rate limit.
 * The probe reads the token and base URL from the session's launch env and is
 * held to the launch policy's address rules.
 */
import { errMsg } from "xyne-claw-shared/mcp/errors";
import { isListedHttpHost, type LaunchPolicy } from "xyne-claw-mcp-common/launch-policy";
import { connectionFetch } from "xyne-claw-shared/mcp/safe-fetch";
import type { LaunchSpec } from "xyne-claw-shared/mcp/protocol";
import { numberSetting } from "./number-setting.js";

const MAX_CONCURRENT_PER_SESSION = numberSetting("BITBUCKET_MAX_CONCURRENCY", 2);
const MIN_INTERVAL_MS = numberSetting("BITBUCKET_MIN_INTERVAL_MS", 300, 0);
const MAX_RETRIES = numberSetting("BITBUCKET_MAX_RETRIES", 3, 0);
const PROBE_TIMEOUT_MS = 8_000;

interface Gate {
  active: number;
  queue: Array<() => void>;
  /** Wall-clock ms before which the next call may not start. */
  nextAllowedStart: number;
}

const gates = new Map<string, Gate>();

async function withGate<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let g = gates.get(key);
  if (!g) {
    g = { active: 0, queue: [], nextAllowedStart: 0 };
    gates.set(key, g);
  }
  if (g.active >= MAX_CONCURRENT_PER_SESSION) {
    await new Promise<void>((resolve) => g.queue.push(resolve));
  }
  g.active++;
  try {
    const wait = Math.max(0, g.nextAllowedStart - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    g.nextAllowedStart = Date.now() + MIN_INTERVAL_MS;
    return await fn();
  } finally {
    g.active = Math.max(0, g.active - 1);
    const next = g.queue.shift();
    if (next) next();
    else if (g.active === 0) gates.delete(key);
  }
}

const SEGMENT = /^[A-Za-z0-9._~-]+$/;

/**
 * The real HTTP status behind a failed call: parses project/repo/PR out of the
 * error ("… for pull request 529 in PICAF/arya") and does one GET. Null when it
 * can't tell.
 */
async function probeStatus(launch: LaunchSpec, errorMsg: string, policy: LaunchPolicy): Promise<number | null> {
  if (launch.transport !== "stdio") return null;
  const m = errorMsg.match(/pull request (\d+) in ([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)/);
  if (!m) return null;
  const [, prId, project, repo] = m;
  if (![prId, project, repo].every((s) => s && SEGMENT.test(s) && s !== "." && s !== "..")) return null;
  const username = launch.env["BITBUCKET_USERNAME"];
  const token = launch.env["BITBUCKET_TOKEN"];
  const baseUrl = (launch.env["BITBUCKET_BASE_URL"] ?? "").replace(/\/+$/, "");
  if (!username || !token || !baseUrl) return null;
  const url = `${baseUrl}/rest/api/1.0/projects/${encodeURIComponent(project!)}/repos/${encodeURIComponent(repo!)}/pull-requests/${encodeURIComponent(prId!)}`;
  try {
    // A host in MCP_ALLOWED_HTTP_HOSTS (the internal Bitbucket) as configured; any other only when public.
    const res = await connectionFetch(url, {
      method: "GET",
      headers: { Authorization: "Basic " + Buffer.from(`${username}:${token}`).toString("base64") },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    }, { trusted: isListedHttpHost(url, policy) ? [baseUrl] : [], maxRedirects: 0 });
    return res.status;
  } catch {
    return null;
  }
}

/** Run a bitbucket call under its session's throttle, retrying rate limits. */
export async function callBitbucketThrottled<T>(
  sessionKey: string,
  launch: LaunchSpec,
  tool: string,
  policy: LaunchPolicy,
  call: () => Promise<T>,
): Promise<T> {
  return withGate(sessionKey, async () => {
    let probed: number | null | undefined; // undefined = not yet probed
    let lastErr: unknown;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await call();
      } catch (err) {
        lastErr = err;
        const msg = errMsg(err);
        // Only the generic "Permission denied" hides the real status.
        if (!/permission denied/i.test(msg)) throw err;
        if (probed === undefined) probed = await probeStatus(launch, msg, policy);
        if (probed === 403 || probed === 401) {
          throw new Error(`Bitbucket ${probed} (genuine ${probed === 401 ? "unauthorized" : "permission denied"}) for ${tool}: ${msg}`);
        }
        if (attempt < MAX_RETRIES) {
          const backoff = Math.min(8_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, backoff));
          continue;
        }
        throw new Error(
          probed === 429
            ? `Bitbucket 429 (RATE LIMITED — not a permission problem) for ${tool} after ${MAX_RETRIES} retries. Reduce concurrency / batch size and back off.`
            : `Bitbucket call failed for ${tool} after ${MAX_RETRIES} retries (status=${probed ?? "unknown"}): ${msg}`,
        );
      }
    }
    throw lastErr;
  });
}
