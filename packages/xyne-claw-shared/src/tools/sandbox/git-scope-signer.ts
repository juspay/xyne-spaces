/**
 *
 * Human explanation of this file :
 *
 * a sandbox has no git keys. all its git traffic goes through git-gateway, and
 * git-gateway only lets it fetch/push the repos on the sandbox's signed list.
 * this file gets that signed list for one sandbox, before the sandbox is created.
 * the vault makes and signs it from its own copy of the profile, so the runtime never names a
 * repository; the runtime asks the data plane for it, with the run's proof
 * (apps/xyne-claw/src/data-plane.ts).
 *
 * checkGitScopeToken -> looks inside the token that came back and makes sure it is
 *                       well-formed and made for this exact sandbox claim
 * requestGitScope -> asks, checks the answer, returns the token and whether the run may push
 * runPush -> whether this run may push, asked once per run and kept
 * whyNoPush, fetchOnlyNote -> what the agent is told when it may not
 * runRead -> whether this run may read its org's repositories from a sandbox, asked each time
 * whyNoRead -> what the agent is told when it may not
 *
 * Why this is required : the token is put on the SandboxClaim as the annotation
 * xyne.ai/git-scope in the same create call, and git-gateway reads the list from
 * there. without a good token requestGitScope throws and the sandbox for that
 * profile is not created at all.
 *
 * one list per sandbox: the runtime may only create and delete claims (rbac.yaml),
 * so the list on a claim cannot be swapped later.
 *
 * the shared read-only sandboxes' profile keys live in shared-profile-keys.ts.
 */

import { readUnverifiedGitScope } from "../../git-scope/token.js";
import { createLogger } from "../../logger.js";

const log = createLogger("git-scope-signer");

const LOOKS_STALE_RE = /not found|could not connect|HTTP request failed|ECONN|socket hang up/i;

/** The data plane's sandbox/seal-for-claim body. */
export interface SealForClaimRequest {
  profileKey: string;
  ns: string;
  claim: string;
  tpl: string;
  /** Unix seconds: the claim's shutdownTime, rounded up to a whole second. This becomes the list's end time. */
  exp: number;
}

/** Asks the data plane for the current run; resolves with its answer, rejects when it refuses or can't be reached. */
export type SealForClaim = (request: SealForClaimRequest) => Promise<unknown>;

/** Sandbox creation for a profile stops with this; the message always names who was asked. */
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
 * Check a token from the vault without its key: well-formed (readUnverifiedGitScope, the
 * same rules the gateway applies) and made for exactly this request. Returns the problem, or
 * null when the token is acceptable. Never repeats a token value. The end time is the vault's
 * to set and the gateway's to enforce, so it is not compared with ours.
 */
export function checkGitScopeToken(token: unknown, expected: SealForClaimRequest): string | null {
  const read = readUnverifiedGitScope(token);
  if (!read.ok) return read.problem;
  // the token must be for this exact claim: same claim name, namespace, template and profile
  const { payload } = read;
  if (payload.claim !== expected.claim) return "token is for another claim";
  if (payload.ns !== expected.ns) return "token is for another namespace";
  if (payload.tpl !== expected.tpl) return "token is for another template";
  if (payload.profile !== expected.profileKey) return "token is for another profile";
  return null;
}

/** Whether a run may push from a sandbox; `reason` is the data plane's or the vault's code for why not. */
export interface PushAnswer {
  mayPush: boolean;
  reason?: string;
}

/** What the agent is told about a custom profile its org's admins haven't added (getsSandbox). */
export const CUSTOM_PROFILE_NOTE =
  "This agent uses a custom sandbox profile that isn't on its organization's list, so it gets no sandbox. An org admin has to add the profile on the Organization page, or set the agent to another one; tell the user this if the task needs a sandbox.";

function readPushAnswer(body: unknown): PushAnswer | undefined {
  if (!isRecord(body) || typeof body["mayPush"] !== "boolean") return undefined;
  return { mayPush: body["mayPush"], ...(typeof body["reason"] === "string" ? { reason: body["reason"] } : {}) };
}

/** One run's push answer. */
export interface RunPush {
  /** The data plane's answer, asked for once. Anything but a clear yes counts as no; a failure is asked again next time. */
  get(): Promise<PushAnswer>;
  /** The newer answer that came with a signed list. */
  note(answer: PushAnswer): void;
}

/** `ask` is the data plane's sandbox/may-push for the run. */
export function runPush(sessionId: string, ask: () => Promise<unknown>): RunPush {
  let kept: Promise<PushAnswer> | undefined;
  const asked = async (): Promise<PushAnswer | undefined> => {
    let why = "unreadable answer";
    try {
      const answer = readPushAnswer(await ask());
      if (answer) return answer;
    } catch (err) {
      why = err instanceof Error ? err.message : "error";
    }
    log.warn(`[git-scope] no push answer for session=${sessionId} (${why}): fetch only until it is asked again`);
    return undefined;
  };
  return {
    get: () => {
      if (kept) return kept;
      const current: Promise<PushAnswer> = asked().then((answer) => {
        // no answer isn't kept: the next look asks again
        if (!answer && kept === current) kept = undefined;
        return answer ?? { mayPush: false };
      });
      return (kept = current);
    },
    note: (answer) => void (kept = Promise.resolve(answer)),
  };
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
      return "It couldn't be confirmed that the person who started this run may push. Org admins keep the push list on the Organization page. If it should be allowed, try again in a moment.";
  }
}

/** Whether a run may read its org's repositories from a sandbox; `reason` is the data plane's code for why not. */
export interface ReadAnswer {
  mayRead: boolean;
  reason?: string;
}

/**
 * Asks for one run about a sandbox whose list is for `org`, each time: a person taken off the list
 * stops at their next step. Anything but a clear yes counts as no.
 */
export type RunRead = (org: string) => Promise<ReadAnswer>;

/** `ask` is the data plane's sandbox/may-read for the run, about the sandbox's `org`. */
export function runRead(sessionId: string, ask: (org: string) => Promise<unknown>): RunRead {
  return async (org) => {
    let why = "unreadable answer";
    try {
      const body = await ask(org);
      if (isRecord(body) && typeof body["mayRead"] === "boolean") {
        return { mayRead: body["mayRead"], ...(typeof body["reason"] === "string" ? { reason: body["reason"] } : {}) };
      }
    } catch (err) {
      why = err instanceof Error ? err.message : "error";
    }
    log.warn(`[git-scope] no read answer for session=${sessionId} (${why}): no sandbox with repositories for now`);
    return { mayRead: false };
  };
}

/** Why a run can't use a sandbox with repositories, and who can change it. */
export function whyNoRead(answer: ReadAnswer): string {
  switch (answer.reason) {
    case "not-listed":
      return "The person who started this run isn't on the organization's list of who can read its repositories. An org admin can add their email or domain on the Organization page.";
    case "no-email":
      return "The person who started this run has no confirmed email, so the organization's list of who can read its repositories can't match them. An org admin resets their passkeys on the Organization page and they set one up again.";
    case "no-person":
      return "No person started this run, so it gets no sandbox with repositories. A person on the organization's list can start one.";
    case "other-org":
      return "Its repositories aren't known to be this run's organization's. A new conversation gets its own sandbox.";
    default:
      return "It couldn't be confirmed that the person who started this run may read the organization's repositories. Org admins keep that list on the Organization page. If it should be allowed, try again in a moment.";
  }
}

/** The data plane's refusal to have a list signed for a run that may not read (sandbox/seal-for-claim). */
export function readRefusal(refusal: string): string | undefined {
  const reason = /\bread-not-allowed: ([a-z-]+)/.exec(refusal)?.[1];
  return reason && whyNoRead({ mayRead: false, reason });
}

/** What the agent is told about a sandbox that is fetch only because of who started the run. */
export function fetchOnlyNote(answer: PushAnswer): string {
  return (
    `Fetch only: ${whyNoPush(answer)} Fetching, editing, building, testing and committing work as usual, but \`git push\` is refused. ` +
    "Don't push or open a PR; show the user the diff, and tell them this if they asked for a PR."
  );
}

/**
 * Ask for one claim's list and check it. Throws GitScopeSignerError on any failure; what
 * `hint` says about a refusal's text is added to it.
 */
export async function requestGitScope(
  seal: SealForClaim | undefined,
  request: SealForClaimRequest,
  hint: (refusal: string) => string = () => "",
): Promise<{ token: string; push: PushAnswer }> {
  // every failure becomes the same kind of error, naming who was asked and the profile
  const fail = (why: string) =>
    new GitScopeSignerError(`The sandbox's git list (signed by the vault, asked for through the data plane) ${why}; the sandbox for profile "${request.profileKey}" was not created.`);
  if (!seal) throw fail("cannot be asked for here (no data plane run)");
  let body: unknown;
  try {
    body = await seal(request);
  } catch (err) {
    // The refusal says why (unknown profile, wrong template, ...) and never carries a token.
    // Dropped when it reads like a dead sandbox to the setup fallback (STALE_PATTERNS in tools.ts).
    const text = err instanceof Error ? err.message.slice(0, 300) : "";
    const failed = fail(`was refused or could not be asked for${text && !LOOKS_STALE_RE.test(text) ? ` (${text})` : ""}`);
    failed.message = `${failed.message} ${hint(text)}`.trim();
    throw failed;
  }
  // take the token out of the body and check it is made for this claim before we use it
  const token = isRecord(body) ? body["token"] : undefined;
  const problem = checkGitScopeToken(token, request);
  if (problem) throw fail(`is unusable: ${problem}`);
  const push = readPushAnswer(body);
  if (!push) throw fail("came without saying whether this run may push");
  // the check above proved it is a non-empty string
  return { token: token as string, push };
}
