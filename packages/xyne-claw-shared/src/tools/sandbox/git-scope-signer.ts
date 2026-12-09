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
 */
/**
 * Runtime side of the git scope: ask claw-auth (the signer) for the signed list
 * of repositories one SandboxClaim may use, and check the answer before it goes
 * on the claim. The runtime has no public key, so it cannot check the
 * signature; it checks that the token is well-formed and was made for this
 * claim. The git-gateway does the real verification (verifyGitScope).
 *
 * The call is made like the SDLC repository access call (sdlc-repository-access.ts):
 * the runtime's service proof plus the run's session token. claw-auth decides
 * which profiles the run may have signed from its own records for the session.
 *
 *   POST <claw-auth>/claw/api/v1/sessions/<runSessionId>/git-scope
 *   headers   x-service-assertion (serviceAuth), Authorization: Bearer <sessionToken>
 *   request   { "profile": string, "claimName": string, "namespace": string,
 *               "template": string, "endTime": integer unix seconds }
 *   response  200 { "token": string }      anything else is a refusal
 */
import type { GitScopeClaim } from "@xyne/kata-sdk";
import { GIT_SCOPE_ALG, GIT_SCOPE_MAX_TOKEN_LENGTH, GIT_SCOPE_TYP, GIT_SCOPE_VERSION } from "../../git-scope/token.js";
import { isCanonicalGitScopeRepo } from "../../git-scope/repos.js";

/**
 * The profile whose list the shared read-only sandbox (sbx-git) is created with. Only a built-in
 * profile with this key is used (resolveSbxGit in tools.ts). It is kept here, not in
 * repo-configs.ts, because deployments ship their own copy of that file.
 */
export const SHARED_SANDBOX_PROFILE_KEY = "sbx-git";

/**
 * Every profile key that is the list of a shared read-only sandbox: the one above, and the one
 * for the public repositories' shared sandbox. These profiles are lists only. They are signed
 * fetch-only, are never a sandbox of their own on the normal path (sandbox-create, sandbox-run,
 * sandbox-repo-setup refuse them), and a workspace cannot save a profile under one of these keys.
 */
export const SHARED_SANDBOX_PROFILE_KEYS: readonly string[] = [SHARED_SANDBOX_PROFILE_KEY, "sbx-git-public"];

export function isSharedSandboxProfileKey(key: unknown): boolean {
  return typeof key === "string" && SHARED_SANDBOX_PROFILE_KEYS.includes(key);
}

/** The claw-auth route, for one run session. */

export function gitScopeSignerUrl(authUrl: string, runSessionId: string): string {
  // drop trailing slashes from the base url, and escape the session id so it is safe inside the path
  return `${authUrl.trim().replace(/\/+$/, "")}/claw/api/v1/sessions/${encodeURIComponent(runSessionId)}/git-scope`;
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

const PAYLOAD_KEYS = ["v", "claim", "ns", "tpl", "profile", "iat", "exp", "repos"];
const HEADER_KEYS = ["alg", "typ", "kid"];
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  // true only for a plain object (not null, not an array)
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  // same number of keys and every expected key present = nothing missing and nothing extra
  return Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function decodeSegment(segment: string | undefined): Buffer | null {
  // only url-safe base64 characters are allowed (no padding, no + or /)
  if (segment === undefined || !B64URL_RE.test(segment)) return null;
  // decode, then encode again: if the text does not come back the same, it was not
  // written the one standard way, so it is rejected
  const bytes = Buffer.from(segment, "base64url");
  return bytes.toString("base64url") === segment ? bytes : null;
}

function decodeJson(segment: string | undefined): Record<string, unknown> | null {
  // base64url text -> bytes first
  const bytes = decodeSegment(segment);
  if (!bytes) return null;
  try {
    // bytes -> json; text that is not json, or json that is not an object, is rejected
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Check a token from the signer without its key: the shape of the format in
 * ../../git-scope/index.ts, and that it names exactly this request. Returns the
 * problem, or null when the token is acceptable. Never repeats a token value.
 */
export function checkGitScopeToken(token: unknown, expected: GitScopeSignRequest): string | null {
  // it must be a non-empty string and not too long
  if (typeof token !== "string" || token.length === 0) return "no token";
  if (token.length > GIT_SCOPE_MAX_TOKEN_LENGTH) return `token is longer than ${GIT_SCOPE_MAX_TOKEN_LENGTH} characters`;
  // a token is three parts joined by dots: header.payload.signature
  const parts = token.split(".");
  if (parts.length !== 3) return "token is not three base64url parts";
  // header: exactly alg, typ and kid (the signing key's id), and it must say it is a git scope token
  const header = decodeJson(parts[0]);
  if (!header || !hasExactlyKeys(header, HEADER_KEYS)) return "token header is malformed";
  if (header["alg"] !== GIT_SCOPE_ALG || header["typ"] !== GIT_SCOPE_TYP) return "token is not a git scope (alg/typ)";
  if (typeof header["kid"] !== "string" || header["kid"].length === 0) return "token header has no kid";
  // signature: we have no public key here, so we only check its size (64 bytes), not that it is genuine
  const signature = decodeSegment(parts[2]);
  if (!signature || signature.length !== 64) return "token signature is not 64 bytes";
  // payload: exactly the expected fields, in a version we understand
  const payload = decodeJson(parts[1]);
  if (!payload || !hasExactlyKeys(payload, PAYLOAD_KEYS)) return "token payload is malformed";
  if (payload["v"] !== GIT_SCOPE_VERSION) return "token payload has an unsupported version";
  // the token must be for this exact claim: same claim name, namespace, template and profile
  if (payload["claim"] !== expected.claimName) return "token is for another claim";
  if (payload["ns"] !== expected.namespace) return "token is for another namespace";
  if (payload["tpl"] !== expected.template) return "token is for another template";
  if (payload["profile"] !== expected.profile) return "token is for another profile";
  // the two times only have to be well formed here: whole unix seconds, signed before it ends.
  // the end time is claw-auth's to set and the gateway's to enforce, so it is not compared with ours
  const exp = payload["exp"];
  if (typeof exp !== "number" || !Number.isSafeInteger(exp)) return "token exp is invalid";
  const iat = payload["iat"];
  if (typeof iat !== "number" || !Number.isSafeInteger(iat) || iat < 0 || iat >= exp) return "token iat is invalid";
  // repos: a list of { repo, access }; each repo written in its standard form,
  // access "rw" (read and write) or "r" (read only), and no repo listed twice
  const repos = payload["repos"];
  if (!Array.isArray(repos)) return "token repos is not an array";
  const seen = new Set<string>();
  for (const entry of repos as unknown[]) {
    if (!isRecord(entry) || !hasExactlyKeys(entry, ["repo", "access"])) return "token repos entry is malformed";
    if (!isCanonicalGitScopeRepo(entry["repo"])) return "token repos entry is not a canonical repository";
    if (entry["access"] !== "rw" && entry["access"] !== "r") return "token repos entry has an unknown access";
    if (seen.has(entry["repo"])) return "token lists a repository twice";
    seen.add(entry["repo"]);
  }
  // nothing wrong found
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
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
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
  const doFetch = options.fetchImpl ?? fetch;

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
