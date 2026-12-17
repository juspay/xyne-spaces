/**
 *
 * Human explanation of this file :
 *
 * a sandbox has no git keys. all its git traffic goes through git-gateway, and
 * git-gateway only lets it fetch/push the repos in the claim's signed bundle.
 * this file gets that bundle for one sandbox, right after its claim is created.
 *
 * kata-sdk creates the claim without the bundle and gives us its name and uid. Then two calls, in this order:
 *   1. claw-auth (gitScopeSignerUrl): may this run have a sandbox of this profile, for
 *      this template? It answers yes ({ allowed: true }) or refuses. It sends no list and
 *      signs nothing.
 *   2. the data plane (sealForClaim, with the run's proof): the vault reads the profile's
 *      repos itself (a built-in's from its own copy, any other from the profile's row)
 *      and signs the list for this one claim, by name and uid. The runtime sends no list.
 *      It gets base64 of the signed list, and kata-sdk adds it to the claim as it is, as
 *      the annotation xyne.ai/sealed-credentials. There are no keys in it: only the repo
 *      list. It is signed, not encrypted ("sealed" in the names is from before): who reads
 *      it learns repository names, and who changes or copies it gets a refusal.
 *
 * gitScopeSignerUrl      -> the claw-auth address to ask
 * checkGitScopeAnswer    -> checks claw-auth's answer: exactly { allowed: true }
 * checkSealedBundle      -> checks the data plane's answer: non-empty base64, at most 64 KiB
 * requestSealedBundle    -> both calls; returns the signed bundle, or throws
 * sealedBundleForProfile -> requestSealedBundle in the shape kata-sdk's createSession
 *                           expects (its `sealedBundle` option), for one profile
 *
 * Why this is required : if either call fails, or answers anything unexpected, requestSealedBundle
 * throws, kata-sdk deletes the claim and no sandbox is used. The gateway takes a bundle only from
 * the claim with that uid, so a deleted claim's bundle does nothing on a new claim of the same name. The
 * runtime may change a claim only by adding that one annotation (the deployment's admission rule).
 *
 * the shared read-only sandboxes' profile keys live in shared-profile-keys.ts.
 */

import type { GitScopeClaim } from "@xyne/kata-sdk";

/** The claw-auth route, for one run session. */

export function gitScopeSignerUrl(authUrl: string, runSessionId: string): string {
  // drop trailing slashes from the base url, and escape the session id so it is safe inside the path
  return `${authUrl.trim().replace(/\/+$/, "")}/claw/api/v1/sessions/${encodeURIComponent(runSessionId)}/git-scope`;
}
const CALL_TIMEOUT_MS = 10_000;
const LOOKS_STALE_RE = /not found|could not connect|HTTP request failed|ECONN|socket hang up/i;

export interface GitScopeSignRequest {
  profile: string;
  claimName: string;
  namespace: string;
  template: string;
  /** Unix seconds: the claim's shutdownTime, rounded up to a whole second. This becomes the list's end time. */
  endTime: number;
}

/** The data plane's sandbox/seal-for-claim body (contract v9): no list for any profile; the vault reads the repos. */
export interface SealForClaimBody {
  profileKey: string;
  ns: string;
  claim: string;
  /** The claim's metadata.uid: the gateway takes the bundle from this claim only. */
  claimUid: string;
  tpl: string;
  exp: number;
}

/** Base64 and small: the vault's bundle is at most 32 KiB before base64; the gateway refuses more than 64 KiB. */
const SEALED_RE = /^[A-Za-z0-9+/]+={0,2}$/;
export const SEALED_BUNDLE_MAX_LENGTH = 64 * 1024;

/** Sandbox creation for a profile stops with this; the message always names who failed. */
export class GitScopeSignerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitScopeSignerError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** claw-auth's yes, exactly `{ allowed: true }`. Returns the problem, or null when it is acceptable. Never repeats a value. */
export function checkGitScopeAnswer(body: unknown): string | null {
  if (!isRecord(body) || body["allowed"] !== true) return "no yes (allowed: true)";
  if (Object.keys(body).length !== 1) return "members other than allowed";
  return null;
}

/** The data plane's answer, `{ sealed }`. Returns the problem, or null when it is acceptable. Never repeats the value. */
export function checkSealedBundle(body: unknown): string | null {
  if (!isRecord(body)) return "no answer";
  const sealed = body["sealed"];
  if (typeof sealed !== "string" || sealed.length === 0) return "no sealed bundle";
  if (sealed.length > SEALED_BUNDLE_MAX_LENGTH) return "the sealed bundle is too large";
  if (!SEALED_RE.test(sealed)) return "the sealed bundle is not base64";
  return null;
}

/** How the runtime reaches claw-auth (the SDLC repository access call's pieces) and the data plane (the run's proof). */
export interface GitScopeSignerTransport {
  authUrl: string | undefined;
  /** Signs the call as the runtime (never a key). */
  serviceAuth?: ((method: string, url: string) => Record<string, string>) | undefined;
  runSessionId: string | undefined;
  sessionToken: string | undefined;
  /**
   * The data plane's sandbox/seal-for-claim for this run, with its proof: resolves with the reply's JSON, rejects when
   * the data plane refuses or can't be reached. The runtime provides it; tools never see a key.
   */
  sealForClaim?: ((body: SealForClaimBody) => Promise<unknown>) | undefined;
}

export interface RequestSealedBundleOptions {
  transport: GitScopeSignerTransport;
  /** What claw-auth is asked about. */
  request: GitScopeSignRequest;
  /** The claim's metadata.uid, as the create returned it: sent to the data plane only. */
  claimUid: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The first 200 characters of a refusal, dropped when it reads like a dead sandbox to the setup fallback. */
function reasonText(text: string): string {
  const cut = text.slice(0, 200);
  return cut && !LOOKS_STALE_RE.test(cut) ? `: ${cut}` : "";
}

/** Ask claw-auth whether this run may have the claim. Resolves on its yes, throws otherwise. */
async function requestGitScopeCheck(options: RequestSealedBundleOptions, fail: (why: string) => GitScopeSignerError): Promise<void> {
  const { request, transport } = options;
  // all four pieces are needed to call claw-auth; if one is missing we stop here
  const authUrl = transport.authUrl?.trim();
  if (!authUrl || !transport.serviceAuth || !transport.runSessionId || !transport.sessionToken) {
    throw fail("cannot be asked from this run (no claw-auth URL, service signer or run session token)");
  }
  // the address for this run's session; tests may pass their own fetch, else the real one is used
  const url = gitScopeSignerUrl(authUrl, transport.runSessionId);
  const doFetch = options.fetchImpl ?? fetch;

  // the service proof says "this is the runtime", the bearer token says "for this run". give up after the timeout.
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
      signal: AbortSignal.timeout(options.timeoutMs ?? CALL_TIMEOUT_MS),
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
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    // claw-auth's refusal says why (unknown or disabled profile, wrong template, ...)
    throw fail(`refused the request (HTTP ${response.status}${reasonText(isRecord(body) && typeof body["error"] === "string" ? body["error"] : "")})`);
  }
  if (body === undefined) throw fail("returned a response that is not JSON");
  const problem = checkGitScopeAnswer(body);
  if (problem) throw fail(`returned an unusable answer: ${problem}`);
}

/**
 * The claim's signed bundle: claw-auth's yes, then the vault's signature (through the data plane) for this claim's name and uid. Throws
 * GitScopeSignerError on any failure; kata-sdk then deletes the claim.
 */
export async function requestSealedBundle(options: RequestSealedBundleOptions): Promise<string> {
  const { request, transport } = options;
  const failAuth = (why: string) =>
    new GitScopeSignerError(`The git-scope check (claw-auth) ${why}; the sandbox for profile "${request.profile}" was not created.`);
  const failSeal = (why: string) =>
    new GitScopeSignerError(`The git bundle seal (data plane) ${why}; the sandbox for profile "${request.profile}" was not created.`);
  // without the data plane there is no bundle: nothing is asked, nothing is created
  const seal = transport.sealForClaim;
  if (!seal) throw failSeal("cannot be asked from this run (no data plane run)");

  await requestGitScopeCheck(options, failAuth);
  const body: SealForClaimBody = {
    profileKey: request.profile,
    ns: request.namespace,
    claim: request.claimName,
    claimUid: options.claimUid,
    tpl: request.template,
    exp: request.endTime,
  };
  let reply: unknown;
  try {
    reply = await seal(body);
  } catch (err) {
    throw failSeal(`refused or could not be reached${reasonText(err instanceof Error ? err.message : "")}`);
  }
  const problem = checkSealedBundle(reply);
  if (problem) throw failSeal(`returned an unusable answer: ${problem}`);
  return (reply as { sealed: string }).sealed;
}

/** The kata-sdk createSession hook that gets the signed bundle for `profile`. */
export function sealedBundleForProfile(
  profile: string,
  transport: GitScopeSignerTransport,
  extra: Omit<RequestSealedBundleOptions, "transport" | "request" | "claimUid"> = {},
): (claim: GitScopeClaim) => Promise<string> {
  // kata-sdk calls this once, right after the create, with the claim's name, uid, namespace,
  // template and end time; we add the profile and ask
  return (claim) =>
    requestSealedBundle({
      ...extra,
      transport,
      claimUid: claim.claimUid,
      request: {
        profile,
        claimName: claim.claimName,
        namespace: claim.namespace,
        template: claim.template,
        // whole unix seconds; kata-sdk gives the claim's exact end time: round up, so the list never ends before
        // the sandbox does
        endTime: Math.ceil(claim.endTime.getTime() / 1000),
      },
    });
}
