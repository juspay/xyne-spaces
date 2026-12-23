/**
 *
 * Human explanation of this file :
 *
 * a sandbox has no git keys. all its git traffic goes through git-gateway, and
 * git-gateway only lets it fetch/push the repos on the sandbox's signed list.
 * this file gets that signed list for one sandbox, before the sandbox is created.
 *
 * gitScopeSignerUrl -> builds the claw-auth address to ask for the list
 * checkGitScopeToken -> looks inside the token claw-auth sent back and makes sure
 *                       it is well-formed and made for this exact sandbox claim
 * requestGitScope -> calls claw-auth, checks the answer, returns the token
 * runPush -> whether this run may push, asked once per run and kept
 * gitScopeForProfile -> wraps requestGitScope in the shape kata-sdk's createSession
 *                       expects (its `gitScope` option), for one profile
 *
 * Why this is required : the token is put on the SandboxClaim as the annotation
 * xyne.ai/git-scope in the same create call, and git-gateway reads the list from
 * there. if claw-auth cannot give a good token, requestGitScope throws and the
 * sandbox for that profile is not created at all.
 *
 * one list per sandbox: the runtime may only create and delete claims (rbac.yaml),
 * so the list on a claim cannot be swapped later.
 *
 * the shared read-only sandboxes' profile keys live in shared-profile-keys.ts.
 */

import type { GitScopeClaim } from "@xyne/kata-sdk";
import { readUnverifiedGitScope } from "../../git-scope/token.js";
import { createLogger } from "../../logger.js";
import { configuredFetch } from "../../mcp/safe-fetch.js";

const log = createLogger("git-scope-signer");

/** The claw-auth route, for one run session. */

export function gitScopeSignerUrl(authUrl: string, runSessionId: string): string {
  // drop trailing slashes from the base url, and escape the session id so it is safe inside the path
  let base = authUrl.trim();
  while (base.endsWith("/")) base = base.slice(0, -1);
  return `${base}/claw/api/v1/sessions/${encodeURIComponent(runSessionId)}/git-scope`;
}
const SIGNER_TIMEOUT_MS = 10_000;
const LOOKS_STALE_RE = /not found|could not connect|HTTP request failed|ECONN|socket hang up/i;

export interface GitScopeSignRequest {
  profile: string;
  claimName: string;
  namespace: string;
  template: string;
  /** Unix seconds: the claim's shutdownTime, rounded up to a whole second. This becomes the list's end time. */
  endTime: number;
}

export interface GitScopeSignResponse {
  token: string;
}

/** Sandbox creation for a profile stops with this; the message always names the signer. */
export class GitScopeSignerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitScopeSignerError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Check a token from the signer without its key: well-formed (readUnverifiedGitScope, the
 * same rules the gateway applies) and made for exactly this request. Returns the problem, or
 * null when the token is acceptable. Never repeats a token value. The end time is claw-auth's
 * to set and the gateway's to enforce, so it is not compared with ours.
 */
export function checkGitScopeToken(token: unknown, expected: GitScopeSignRequest): string | null {
  const read = readUnverifiedGitScope(token);
  if (!read.ok) return read.problem;
  // the token must be for this exact claim: same claim name, namespace, template and profile
  const { payload } = read;
  if (payload.claim !== expected.claimName) return "token is for another claim";
  if (payload.ns !== expected.namespace) return "token is for another namespace";
  if (payload.tpl !== expected.template) return "token is for another template";
  if (payload.profile !== expected.profile) return "token is for another profile";
  return null;
}

/** How the runtime reaches claw-auth; the same pieces the SDLC repository access call uses. */
export interface GitScopeSignerTransport {
  authUrl: string | undefined;
  /** Signs the call as the runtime (never a key). */
  serviceAuth?: ((method: string, url: string) => Record<string, string>) | undefined;
  runSessionId: string | undefined;
  sessionToken: string | undefined;
}

export interface RequestGitScopeOptions {
  transport: GitScopeSignerTransport;
  request: GitScopeSignRequest;
  /** Told whether the run may push, when claw-auth said so next to the token. */
  onPushAnswer?: (answer: PushAnswer) => void;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

/** Whether a run may push from a sandbox; `reason` is the data plane's code for why not. */
export interface PushAnswer {
  mayPush: boolean;
  reason?: string;
}

function readPushAnswer(body: unknown): PushAnswer | undefined {
  if (!isRecord(body) || typeof body["mayPush"] !== "boolean") return undefined;
  return { mayPush: body["mayPush"], ...(typeof body["reason"] === "string" ? { reason: body["reason"] } : {}) };
}

/** One run's push answer. */
export interface RunPush {
  /** Asks claw-auth the first time; anything but a clear yes counts as no. */
  get(): Promise<PushAnswer>;
  /** The newer answer claw-auth gave with a signed list. */
  note(answer: PushAnswer): void;
}

export function runPush(transport: GitScopeSignerTransport): RunPush {
  let kept: Promise<PushAnswer> | undefined;
  return {
    get: () => (kept ??= askMayPush(transport)),
    note: (answer) => void (kept = Promise.resolve(answer)),
  };
}

async function askMayPush({ authUrl, serviceAuth, runSessionId, sessionToken }: GitScopeSignerTransport): Promise<PushAnswer> {
  if (!authUrl?.trim() || !serviceAuth || !runSessionId || !sessionToken) return { mayPush: false };
  const url = `${gitScopeSignerUrl(authUrl, runSessionId)}/may-push`;
  let why = "unreadable answer";
  try {
    const response = await configuredFetch(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...serviceAuth("POST", url), Authorization: `Bearer ${sessionToken}` },
        body: "{}",
        redirect: "manual",
        signal: AbortSignal.timeout(SIGNER_TIMEOUT_MS),
      },
      { origins: [authUrl], stream: true, maxRedirects: 0 },
    );
    const answer = response.ok ? readPushAnswer(await response.json()) : undefined;
    if (answer) return answer;
    if (!response.ok) why = `HTTP ${response.status}`;
  } catch (err) {
    why = err instanceof Error ? err.name : "error";
  }
  log.warn(`[git-scope] no push answer for session=${runSessionId} (${why}), so this run only fetches`);
  return { mayPush: false };
}

/** Why a run can't push, and who can change it. */
export function whyNoPush(answer: PushAnswer): string {
  switch (answer.reason) {
    case "not-listed":
      return "The person who started this run isn't on the organization's push list. An org admin can add their email or domain on the Organization page.";
    case "no-email":
      return "The person who started this run has no confirmed email, so the organization's push list can't match them. An org admin resets their passkeys on the Organization page and they set one up again.";
    case "not-signed":
      return "Scheduled and automated runs only fetch, as does any run its person didn't approve on their own device.";
    default:
      return "It couldn't be confirmed that the person who started this run may push. Org admins keep the push list on the Organization page; a new run asks again.";
  }
}

/** What the agent is told about a sandbox that is fetch only because of who started the run. */
export function fetchOnlyNote(answer: PushAnswer): string {
  return (
    `Fetch only: ${whyNoPush(answer)} Fetching, editing, building, testing and committing work as usual, but \`git push\` is refused. ` +
    "Don't push or open a PR; show the user the diff, and tell them this if they asked for a PR."
  );
}

/** Ask claw-auth for one claim's list and check it. Throws GitScopeSignerError on any failure. */
export async function requestGitScope(options: RequestGitScopeOptions): Promise<string> {
  // every failure becomes the same kind of error, naming claw-auth and the profile
  const { request, transport } = options;
  const fail = (why: string) =>
    new GitScopeSignerError(`The git-scope signer (claw-auth) ${why}; the sandbox for profile "${request.profile}" was not created.`);
  // all four pieces are needed to call claw-auth; if one is missing we stop here
  const authUrl = transport.authUrl?.trim();
  if (!authUrl || !transport.serviceAuth || !transport.runSessionId || !transport.sessionToken) {
    throw fail("cannot be asked from this run (no claw-auth URL, service signer or run session token)");
  }
  // the address for this run's session; tests may pass their own fetch, else the real one is used
  const url = gitScopeSignerUrl(authUrl, transport.runSessionId);
  const doFetch = options.fetchImpl ?? ((target, init) => configuredFetch(target, init, { origins: [authUrl], stream: true, maxRedirects: 0 }));

  // call claw-auth: the service proof says "this is the runtime", the bearer token says
  // "for this run". the body is the claim we want a list for. give up after the timeout.
  let response: Response;
  try {
    response = await doFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...transport.serviceAuth("POST", url),
        Authorization: `Bearer ${transport.sessionToken}`,
      },
      body: JSON.stringify(request),
      // never followed: a redirect would carry the service proof and the session token to whatever
      // address it names. the redirect answer itself comes back here and is refused below
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? SIGNER_TIMEOUT_MS),
    });
  } catch (err) {
    // The error name only: a raw network message (ECONNREFUSED, ...) would be
    // read as a dead sandbox by the setup fallback and hide this failure.
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw fail(`could not be reached (${timedOut ? "timed out" : "network error"})`);
  }

  // a redirect is never followed and never read (status 3xx, or the "opaqueredirect" some runtimes give)
  if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
    throw fail("answered with a redirect, which is not followed");
  }

  // read the body as json; a body that is not json is kept as undefined
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    // claw-auth's refusal says why (unknown or disabled profile, wrong template, ...); it never carries a token.
    // Dropped when it reads like a dead sandbox to the setup fallback (STALE_PATTERNS in tools.ts).
    const text = isRecord(body) && typeof body["error"] === "string" ? body["error"].slice(0, 200) : "";
    const reason = text && !LOOKS_STALE_RE.test(text) ? `: ${text}` : "";
    throw fail(`refused the request (HTTP ${response.status}${reason})`);
  }
  // a success must come with a json body
  if (body === undefined) throw fail("returned a response that is not JSON");
  // take the token out of the body and check it is made for this claim before we use it
  const token = isRecord(body) ? body["token"] : undefined;
  const problem = checkGitScopeToken(token, request);
  if (problem) throw fail(`returned an unusable list: ${problem}`);
  const push = readPushAnswer(body);
  if (push) options.onPushAnswer?.(push);
  // safe to return: the check above proved it is a non-empty string
  return token as string;
}

/** The kata-sdk createSession hook that requests the list for `profile`. */
export function gitScopeForProfile(
  profile: string,
  transport: GitScopeSignerTransport,
  extra: Omit<RequestGitScopeOptions, "transport" | "request"> = {},
): (claim: GitScopeClaim) => Promise<string> {
  // kata-sdk calls this once, with the claim's name, namespace, template and end time;
  // we add the profile and ask claw-auth
  return (claim) =>
    requestGitScope({
      ...extra,
      transport,
      request: {
        profile,
        claimName: claim.claimName,
        namespace: claim.namespace,
        template: claim.template,
        // claw-auth wants whole unix seconds, kata-sdk gives the claim's exact end time:
        // round up, so the list never ends before the sandbox does
        endTime: Math.ceil(claim.endTime.getTime() / 1000),
      },
    });
}
