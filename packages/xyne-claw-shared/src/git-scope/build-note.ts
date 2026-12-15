/**
 *
 * Human explanation of this file :
 *
 * signGitBuildNote      -> the signer uses it: turns "this Job may fetch these repos" into a signed note (text)
 * verifyGitBuildNote    -> git-gateway uses it: checks a note and returns it, or the one reason it is refused
 * decideGitBuildRequest -> given a checked note, allow or refuse one git request (a build can only fetch)
 * readUnverifiedGitBuildNote -> reads a note WITHOUT its signature, for claw-auth's own file checks; never proof of anything
 * checkNote             -> the note's rules (fields, types, repos), shared by sign and verify
 *
 * Why this is required : a builder Job fills an environment's disk before any sandbox exists, so it
 * has no claim and no repo list. Without this it needs a git key of its own. With it, the Job
 * carries a signed note and fetches through git-gateway like a sandbox does, and holds no key.
 *
 * The note is NOT a secret. It is a permission slip that names one Job: the gateway finds the
 * calling pod in the cluster, finds the Job that owns it, and accepts the note only when it names
 * that Job in that namespace. Read by anyone else, it opens nothing.
 *
 * A note can only ever mean "fetch": its format has no place to write "push".
 */
import { createPrivateKey, sign, verify, type KeyObject } from "node:crypto";
import {
  MAX_KID_LENGTH,
  MAX_NAME_LENGTH,
  SIGNATURE_BYTES,
  b64url,
  decodeSegment,
  hasExactlyKeys,
  isKid,
  isName,
  isP256,
  isRecord,
  isTimestamp,
  lookupKey,
  parseJsonObject,
  type PublicKeySet,
} from "./jws.js";
import { GitScopeError, isCanonicalGitScopeRepo } from "./repos.js";
import type { GitGatewayRequest, GitRequestDecision } from "./request.js";
import { GIT_SCOPE_ALG, GIT_SCOPE_CLOCK_SKEW_SECONDS, GIT_SCOPE_MAX_TOKEN_LENGTH } from "./token.js";

/**
 * A different type from a sandbox's list ("xyne-git-scope+jwt") on purpose: the gateway asks for
 * one or the other, so a list can never be used as a note and a note never as a list, even though
 * the same key signs both.
 */
export const GIT_BUILD_NOTE_TYP = "xyne-git-build+jwt";
export const GIT_BUILD_NOTE_VERSION = 1;
/**
 * The longest a note may be valid (`exp` - `iat`): 366 days. A note sits in a deploy file that a
 * person applies by hand and that a nightly rebuild runs again, so it has to outlive one sandbox by
 * a long way; it still has to end, because its end time is the only way a note stops working.
 * A longer note is refused when signed and when verified.
 */
export const GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS = 366 * 24 * 60 * 60;
/** The most repositories one note may name. */
export const GIT_BUILD_NOTE_MAX_REPOS = 64;

export interface GitBuildNotePayload {
  readonly v: 1;
  /** The builder Job's metadata.name. */
  readonly job: string;
  /** The builder Job's namespace. */
  readonly ns: string;
  /** The environment the disk is built for. */
  readonly env: string;
  /** Unix seconds. */
  readonly iat: number;
  /** Unix seconds: when the note stops working. */
  readonly exp: number;
  /** Canonical `host/path` each, see isCanonicalGitScopeRepo. Fetch only. */
  readonly repos: readonly string[];
}

declare const verifiedGitBuildNote: unique symbol;
/** A payload that came out of verifyGitBuildNote. Only this type is accepted by decideGitBuildRequest. */
export type VerifiedGitBuildNote = GitBuildNotePayload & { readonly [verifiedGitBuildNote]: true };

export const GIT_BUILD_NOTE_REJECTIONS = [
  "malformed",
  "too-large",
  "wrong-alg",
  "wrong-type",
  "unknown-key",
  "bad-signature",
  "unsupported-version",
  "invalid-payload",
  "not-for-this-job",
  "wrong-namespace",
  "expired",
] as const;
export type GitBuildNoteRejection = (typeof GIT_BUILD_NOTE_REJECTIONS)[number];

/** What the caller found in the cluster for the pod that is asking. */
export interface GitBuildNoteExpected {
  /** The Job that owns the calling pod. */
  readonly job: string;
  readonly namespace: string;
}

export interface VerifyGitBuildNoteOptions {
  readonly keys: PublicKeySet;
  readonly expected: GitBuildNoteExpected;
  /** Unix seconds; the current time when omitted. */
  readonly now?: number | undefined;
}

/** `detail` says which rule an "invalid-payload" broke. It is for logs; it never repeats a value from the note. */
export type GitBuildNoteVerification =
  | { readonly ok: true; readonly note: VerifiedGitBuildNote }
  | { readonly ok: false; readonly reason: GitBuildNoteRejection; readonly detail?: string };

const PAYLOAD_KEYS = ["v", "job", "ns", "env", "iat", "exp", "repos"] as const;
const NAME_KEYS = ["job", "ns", "env"] as const;
const HEADER_KEYS = ["alg", "typ", "kid"] as const;

type NoteCheck = { ok: true; payload: GitBuildNotePayload } | { ok: false; problem: string };

/** One schema for both directions: what signGitBuildNote refuses to sign is what verifyGitBuildNote refuses to accept. */
function checkNote(value: unknown): NoteCheck {
  const bad = (problem: string): NoteCheck => ({ ok: false, problem });
  // the note must be an object
  if (!isRecord(value)) return bad("payload is not an object");
  // format version 1 only
  if (value["v"] !== GIT_BUILD_NOTE_VERSION) return bad(`v is not ${GIT_BUILD_NOTE_VERSION}`);
  // exactly the seven known fields, nothing extra: there is no field that could widen a note
  if (!hasExactlyKeys(value, PAYLOAD_KEYS)) return bad(`payload must have exactly the members ${PAYLOAD_KEYS.join(", ")}`);
  // job, namespace and environment: short strings with no control characters
  for (const key of NAME_KEYS) {
    if (!isName(value[key])) return bad(`${key} must be a string of 1 to ${MAX_NAME_LENGTH} characters without control characters`);
  }
  const { iat, exp, repos } = value;
  // issue time and end time: whole seconds, the end after the issue time, and not too far after it
  if (!isTimestamp(iat)) return bad("iat must be a whole number of unix seconds");
  if (!isTimestamp(exp)) return bad("exp must be a whole number of unix seconds");
  if (exp <= iat) return bad("exp must be later than iat");
  if (exp - iat > GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS) return bad(`exp must be at most ${GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS} seconds after iat`);
  // the repos: a list of plain repo names; a build with nothing to fetch needs no note
  if (!Array.isArray(repos)) return bad("repos must be an array");
  if (repos.length === 0) return bad("repos must name at least one repository");
  if (repos.length > GIT_BUILD_NOTE_MAX_REPOS) return bad(`repos must name at most ${GIT_BUILD_NOTE_MAX_REPOS} repositories`);

  const entries: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < repos.length; i++) {
    const repo: unknown = repos[i];
    // each entry is text in the standard form (see repos.ts); it is not an object, so it cannot carry an access level
    if (!isCanonicalGitScopeRepo(repo)) return bad(`repos[${i}] is not a canonical host/path`);
    // no repo twice
    if (seen.has(repo)) return bad(`repos[${i}] is listed twice`);
    seen.add(repo);
    entries.push(repo);
  }

  return {
    ok: true,
    payload: {
      v: GIT_BUILD_NOTE_VERSION,
      job: value["job"] as string,
      ns: value["ns"] as string,
      env: value["env"] as string,
      iat,
      exp,
      repos: entries,
    },
  };
}

/**
 * Sign a note for one builder Job. Throws GitScopeError when the payload does
 * not fit the format, the key is not a P-256 private key, or the result would
 * exceed GIT_SCOPE_MAX_TOKEN_LENGTH.
 */
export function signGitBuildNote(payload: GitBuildNotePayload, privateKeyPem: string, kid: string): string {
  // refuse to sign a note the verifier would refuse anyway
  const checked = checkNote(payload);
  if (!checked.ok) throw new GitScopeError(`git build note payload is invalid: ${checked.problem}`);
  // the key id, so the gateway knows which public key to check with
  if (!isKid(kid)) throw new GitScopeError(`git build note kid must be a string of 1 to ${MAX_KID_LENGTH} characters`);

  let key: KeyObject;
  try {
    // read the private key from its PEM text
    key = createPrivateKey(privateKeyPem);
  } catch {
    throw new GitScopeError("git build note signing key could not be parsed");
  }
  // must be an EC P-256 key, the curve ES256 uses
  if (!isP256(key)) throw new GitScopeError("git build note signing key must be an EC P-256 private key");

  // header says: algorithm ES256, type build note, which key
  const header = { alg: GIT_SCOPE_ALG, typ: GIT_BUILD_NOTE_TYP, kid };
  // the signed text is base64url(header) + "." + base64url(note)
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(checked.payload))}`;
  // sign it: SHA-256 + ECDSA, as the 64 raw bytes (r then s) that ES256 requires
  const signature = sign("sha256", Buffer.from(input, "ascii"), { key, dsaEncoding: "ieee-p1363" });
  const token = `${input}.${signature.toString("base64url")}`;
  // keep it well below Kubernetes' size limit for annotations
  if (token.length > GIT_SCOPE_MAX_TOKEN_LENGTH) {
    throw new GitScopeError(`git build note would be ${token.length} characters; the limit is ${GIT_SCOPE_MAX_TOKEN_LENGTH}`);
  }
  return token;
}

function freezeNote(payload: GitBuildNotePayload): VerifiedGitBuildNote {
  return Object.freeze({ ...payload, repos: Object.freeze([...payload.repos]) }) as VerifiedGitBuildNote;
}

/**
 * Verify a note and that it was made for the Job the caller found in the
 * cluster. Returns the payload or exactly one reason; a bad note never throws.
 * A TypeError is thrown only for a caller mistake (no job or namespace to check
 * against, a `now` that is not a number), so that a mistake cannot turn a check off.
 *
 * Order: size, shape, header (alg, typ), key, signature, then the payload
 * (version, schema, job, namespace, time). Nothing from the payload is acted on
 * before the signature is known to be good.
 */
export function verifyGitBuildNote(token: unknown, options: VerifyGitBuildNoteOptions): GitBuildNoteVerification {
  // the caller must say which Job and namespace it found in the cluster; a mistake here throws, so it can never switch a check off
  const { keys, expected } = options;
  if (!isRecord(expected) || !isName(expected.job) || !isName(expected.namespace)) {
    throw new TypeError("verifyGitBuildNote: expected.job and expected.namespace are required");
  }
  // current time in unix seconds (tests can pass their own)
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("verifyGitBuildNote: now must be a number of unix seconds");
  }
  const reject = (reason: GitBuildNoteRejection, detail?: string): GitBuildNoteVerification =>
    detail === undefined ? { ok: false, reason } : { ok: false, reason, detail };

  // must be text, not too long, and exactly three parts
  if (typeof token !== "string") return reject("malformed");
  if (token.length > GIT_SCOPE_MAX_TOKEN_LENGTH) return reject("too-large");
  const parts = token.split(".");
  if (parts.length !== 3) return reject("malformed");
  const [headerPart, payloadPart, signaturePart] = parts;

  // read the header: algorithm must be ES256, type must be a build note, and nothing else in it
  const headerBytes = decodeSegment(headerPart);
  const header = headerBytes ? parseJsonObject(headerBytes) : null;
  if (!header) return reject("malformed");
  if (header["alg"] !== GIT_SCOPE_ALG) return reject("wrong-alg");
  // a sandbox's repo list stops here: it is signed by the same key, but it is not a build note
  if (header["typ"] !== GIT_BUILD_NOTE_TYP) return reject("wrong-type");
  if (!hasExactlyKeys(header, HEADER_KEYS)) return reject("malformed");

  // decode the note and the signature (not read yet)
  const payloadBytes = decodeSegment(payloadPart);
  const signature = decodeSegment(signaturePart);
  if (!payloadBytes || !signature) return reject("malformed");

  // find the public key for this key id; unknown key = refuse
  const kid = header["kid"];
  const key = isKid(kid) ? lookupKey(keys, kid) : null;
  if (!key) return reject("unknown-key");

  // check the signature over header.note; nothing in the note is trusted before this passes
  let signed = false;
  if (signature.length === SIGNATURE_BYTES) {
    try {
      signed = verify("sha256", Buffer.from(`${headerPart}.${payloadPart}`, "ascii"), { key, dsaEncoding: "ieee-p1363" }, signature);
    } catch {
      signed = false;
    }
  }
  if (!signed) return reject("bad-signature");

  // signature is good: now read the note and check its rules
  const payload = parseJsonObject(payloadBytes);
  if (!payload) return reject("invalid-payload", "payload is not a JSON object");
  if (payload["v"] !== GIT_BUILD_NOTE_VERSION) return reject("unsupported-version");
  const checked = checkNote(payload);
  if (!checked.ok) return reject("invalid-payload", checked.problem);
  const note = checked.payload;

  // the note must be for THIS Job: same name, same namespace
  if (note.job !== expected.job) return reject("not-for-this-job");
  if (note.ns !== expected.namespace) return reject("wrong-namespace");
  // past its end time = refuse; issued more than 60s in the future = refuse
  if (now >= note.exp || note.iat > now + GIT_SCOPE_CLOCK_SKEW_SECONDS) return reject("expired");

  // all good: hand back a frozen (read-only) copy of the note
  return { ok: true, note: freezeNote(note) };
}

/**
 * May this build make this request? Only a fetch, and only of a repository the
 * note names. A push is always refused: a build fills a disk, it never writes
 * to a git host.
 *
 * `note` must be the payload verifyGitBuildNote returned. This function does
 * not look at the clock: verify again (or compare `exp`) before reusing a note.
 */
export function decideGitBuildRequest(note: VerifiedGitBuildNote, request: GitGatewayRequest): GitRequestDecision {
  if (request.op !== "fetch" && request.op !== "push") {
    throw new TypeError("decideGitBuildRequest: request.op must be \"fetch\" or \"push\"");
  }
  // is this repo on the note? not on it = refuse, whatever the request is
  if (!note.repos.includes(request.repo)) return { allowed: false, reason: "repo-not-on-list" };
  // on the note: fetch is allowed, push never is
  if (request.op === "fetch") return { allowed: true, access: "r" };
  return { allowed: false, reason: "fetch-only" };
}

export type UnverifiedGitBuildNote =
  | { readonly ok: true; readonly kid: string; readonly payload: GitBuildNotePayload }
  | { readonly ok: false; readonly problem: string };

/**
 * Read a note WITHOUT checking its signature: the same shape rules as
 * verifyGitBuildNote (size, three parts, header, a 64-byte signature, the
 * payload schema). For claw-auth's checks on a deploy file it made, which must
 * look the same whether the note in it is signed or a preview. The result is
 * never proof that anyone signed it; only verifyGitBuildNote is.
 */
export function readUnverifiedGitBuildNote(token: unknown): UnverifiedGitBuildNote {
  const bad = (problem: string): UnverifiedGitBuildNote => ({ ok: false, problem });
  // must be non-empty text, not too long, and exactly three parts
  if (typeof token !== "string" || token.length === 0) return bad("no note");
  if (token.length > GIT_SCOPE_MAX_TOKEN_LENGTH) return bad(`note is longer than ${GIT_SCOPE_MAX_TOKEN_LENGTH} characters`);
  const parts = token.split(".");
  if (parts.length !== 3) return bad("note is not three base64url parts");
  const [headerPart, payloadPart, signaturePart] = parts;

  // header: exactly alg, typ and kid, saying it is a build note
  const headerBytes = decodeSegment(headerPart);
  const header = headerBytes ? parseJsonObject(headerBytes) : null;
  if (!header || !hasExactlyKeys(header, HEADER_KEYS)) return bad("note header is malformed");
  if (header["alg"] !== GIT_SCOPE_ALG || header["typ"] !== GIT_BUILD_NOTE_TYP) return bad("not a build note (alg/typ)");
  const kid = header["kid"];
  if (!isKid(kid)) return bad("note header has no kid");

  // signature: only its size can be checked without the key
  const signature = decodeSegment(signaturePart);
  if (!signature || signature.length !== SIGNATURE_BYTES) return bad(`note signature is not ${SIGNATURE_BYTES} bytes`);

  // payload: the same schema signGitBuildNote and verifyGitBuildNote use
  const payloadBytes = decodeSegment(payloadPart);
  const checked = checkNote(payloadBytes ? parseJsonObject(payloadBytes) : null);
  if (!checked.ok) return bad(`note payload is malformed: ${checked.problem}`);
  return { ok: true, kid, payload: checked.payload };
}
