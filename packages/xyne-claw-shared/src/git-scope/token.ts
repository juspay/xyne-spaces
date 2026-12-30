/**
 *
 * Human explanation of this file :
 *
 * signGitScope   -> turns a list into a signed token (text), the format the vault signs
 * verifyGitScope -> git-gateway uses it: checks a token and returns the list, or the one reason it is refused
 * checkPayload   -> the list's rules (fields, types, repos), shared by sign and verify
 * decodeSegment  -> base64url text to bytes, refusing any odd spelling
 * lookupKey      -> finds the public key for the token's key id
 *
 * Why this is required : the runtime carries the list on the sandbox's claim, and anyone who can
 * write a claim could change it. A signature from the vault's private key means git-gateway can
 * tell a real list from an altered or forged one, holding only the public key.
 *
 * Signing method : ES256 (ECDSA on curve P-256 with SHA-256), the standard JWS format, same as the
 * service-to-service proofs (apps/xyne-claw-auth/backend/src/lib/service-assertion.ts).
 * A token is three base64url parts: header.payload.signature
 */
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { TextDecoder } from "node:util";
import { isPushBranchPattern } from "./push-branches.js";
import { GitScopeError, isCanonicalGitScopeRepo } from "./repos.js";

export const GIT_SCOPE_TYP = "xyne-git-scope+jwt";
export const GIT_SCOPE_ALG = "ES256";
/** 2: the list names the org it is for. */
export const GIT_SCOPE_VERSION = 2;
/** Hard cap on the whole token, in characters (a token is ASCII, so also bytes). */
export const GIT_SCOPE_MAX_TOKEN_LENGTH = 16 * 1024;
/** How far in the future `iat` may be before the token is refused. `exp` gets no allowance. */
export const GIT_SCOPE_CLOCK_SKEW_SECONDS = 60;
/**
 * The longest a list may be valid (`exp` - `iat`): the longest sandbox lifetime (the shared sbx-git
 * sandbox, 24h) plus an hour. A longer list is refused when signed and when verified, so not even
 * the signer can issue one that outlives every sandbox.
 */
export const GIT_SCOPE_MAX_LIFETIME_SECONDS = 25 * 60 * 60;

const MAX_NAME_LENGTH = 253;
const MAX_KID_LENGTH = 256;
const SIGNATURE_BYTES = 64;

export type GitScopeAccess = "rw" | "r";

export interface GitScopeRepo {
  /** Canonical `host/path`, see isCanonicalGitScopeRepo. */
  readonly repo: string;
  /** "rw" = fetch and push, "r" = fetch only. */
  readonly access: GitScopeAccess;
  /** "rw" only: the branches a push may touch. Absent = DEFAULT_PUSH_BRANCHES. See push-branches.ts. */
  readonly push?: readonly string[];
}

export interface GitScopePayload {
  readonly v: 2;
  /** The Claw org the list is for: git-gateway uses only that org's git logins. */
  readonly org: string;
  /** SandboxClaim name. */
  readonly claim: string;
  /** SandboxClaim namespace. */
  readonly ns: string;
  /** Template the claim uses. */
  readonly tpl: string;
  /** Profile key the list was built from. */
  readonly profile: string;
  /** Unix seconds. */
  readonly iat: number;
  /** Unix seconds: the claim's end time. */
  readonly exp: number;
  readonly repos: readonly GitScopeRepo[];
}

declare const verifiedGitScope: unique symbol;
/** A payload that came out of verifyGitScope. Only this type is accepted by decideGitRequest. */
export type VerifiedGitScope = GitScopePayload & { readonly [verifiedGitScope]: true };

export const GIT_SCOPE_REJECTIONS = [
  "malformed",
  "too-large",
  "wrong-alg",
  "wrong-type",
  "unknown-key",
  "bad-signature",
  "unsupported-version",
  "invalid-payload",
  "not-for-this-claim",
  "wrong-namespace",
  "wrong-template",
  "expired",
] as const;
export type GitScopeRejection = (typeof GIT_SCOPE_REJECTIONS)[number];

/** kid → public key PEM ("-----BEGIN PUBLIC KEY-----", P-256). */
export type GitScopeKeys = Readonly<Record<string, string>> | ReadonlyMap<string, string>;

/** What the caller found in the cluster for the sandbox that is asking. */
export interface GitScopeExpected {
  readonly claim: string;
  readonly namespace: string;
  /** The template the claim really uses. Required: a caller that left it out would skip the check without noticing. */
  readonly template: string;
}

export interface VerifyGitScopeOptions {
  readonly keys: GitScopeKeys;
  readonly expected: GitScopeExpected;
  /** Unix seconds; the current time when omitted. */
  readonly now?: number | undefined;
}

/** `detail` says which rule an "invalid-payload" broke. It is for logs; it never repeats a value from the token. */
export type GitScopeVerification =
  | { readonly ok: true; readonly scope: VerifiedGitScope }
  | { readonly ok: false; readonly reason: GitScopeRejection; readonly detail?: string };

const PAYLOAD_KEYS = ["v", "org", "claim", "ns", "tpl", "profile", "iat", "exp", "repos"] as const;
const NAME_KEYS = ["org", "claim", "ns", "tpl", "profile"] as const;
const HEADER_KEYS = ["alg", "typ", "kid"] as const;
const REPO_KEYS = ["repo", "access"] as const;
const REPO_KEYS_WITH_PUSH = ["repo", "access", "push"] as const;

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const b64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

function isP256(key: KeyObject): boolean {
  return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function isName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_LENGTH && !CONTROL_RE.test(value);
}

function isKid(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_KID_LENGTH;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Strict base64url: the alphabet only, no padding, and no other spelling of the same bytes. */
function decodeSegment(segment: string | undefined): Buffer | null {
  // only the base64url alphabet, no padding
  if (segment === undefined || !B64URL_RE.test(segment)) return null;
  const bytes = Buffer.from(segment, "base64url");
  // re-encode and compare: refuses a second spelling of the same bytes
  return bytes.toString("base64url") === segment ? bytes : null;
}

function parseJsonObject(bytes: Buffer): Record<string, unknown> | null {
  try {
    // strict UTF-8 (refuses broken bytes), then JSON; only an object counts
    const value: unknown = JSON.parse(utf8.decode(bytes));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

type PayloadCheck = { ok: true; payload: GitScopePayload } | { ok: false; problem: string };

/** One schema for both directions: what signGitScope refuses to sign is what verifyGitScope refuses to accept. */
function checkPayload(value: unknown): PayloadCheck {
  const bad = (problem: string): PayloadCheck => ({ ok: false, problem });
  // the list must be an object
  if (!isRecord(value)) return bad("payload is not an object");
  // format version 2 only: a list that names no org is refused
  if (value["v"] !== GIT_SCOPE_VERSION) return bad(`v is not ${GIT_SCOPE_VERSION}`);
  // exactly the nine known fields, nothing extra
  if (!hasExactlyKeys(value, PAYLOAD_KEYS)) return bad(`payload must have exactly the members ${PAYLOAD_KEYS.join(", ")}`);
  // org, claim, namespace, template and profile: short strings with no control characters
  for (const key of NAME_KEYS) {
    if (!isName(value[key])) return bad(`${key} must be a string of 1 to ${MAX_NAME_LENGTH} characters without control characters`);
  }
  const { iat, exp, repos } = value;
  // issue time and end time: whole seconds, and the end after the issue time
  if (!isTimestamp(iat)) return bad("iat must be a whole number of unix seconds");
  if (!isTimestamp(exp)) return bad("exp must be a whole number of unix seconds");
  if (exp <= iat) return bad("exp must be later than iat");
  if (exp - iat > GIT_SCOPE_MAX_LIFETIME_SECONDS) return bad(`exp must be at most ${GIT_SCOPE_MAX_LIFETIME_SECONDS} seconds after iat`);
  // the repos: a list
  if (!Array.isArray(repos)) return bad("repos must be an array");

  const entries: GitScopeRepo[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < repos.length; i++) {
    const entry: unknown = repos[i];
    // each entry is exactly { repo, access }, or { repo, access, push }
    if (!isRecord(entry) || !(hasExactlyKeys(entry, REPO_KEYS) || hasExactlyKeys(entry, REPO_KEYS_WITH_PUSH))) {
      return bad(`repos[${i}] must have exactly the members repo, access, and optionally push`);
    }
    const { repo, access, push } = entry;
    // repo in the standard form (see repos.ts)
    if (!isCanonicalGitScopeRepo(repo)) return bad(`repos[${i}].repo is not a canonical host/path`);
    // rw = fetch and push, r = fetch only
    if (access !== "rw" && access !== "r") return bad(`repos[${i}].access must be "rw" or "r"`);
    // no repo twice
    if (seen.has(repo)) return bad(`repos[${i}].repo is listed twice`);
    seen.add(repo);
    if (!Object.hasOwn(entry, "push")) {
      entries.push({ repo, access });
      continue;
    }
    // push: which branches, so only where pushing is allowed at all
    if (access !== "rw") return bad(`repos[${i}].push is only for access "rw"`);
    if (!Array.isArray(push) || push.length === 0 || !push.every(isPushBranchPattern) || new Set(push).size !== push.length) {
      return bad(`repos[${i}].push must be one or more branch patterns, none twice`);
    }
    entries.push({ repo, access, push: [...push] });
  }

  return {
    ok: true,
    payload: {
      v: GIT_SCOPE_VERSION,
      org: value["org"] as string,
      claim: value["claim"] as string,
      ns: value["ns"] as string,
      tpl: value["tpl"] as string,
      profile: value["profile"] as string,
      iat,
      exp,
      repos: entries,
    },
  };
}

/**
 * Sign a list for one SandboxClaim. Throws GitScopeError when the payload does
 * not fit the format, the key is not a P-256 private key, or the result would
 * exceed GIT_SCOPE_MAX_TOKEN_LENGTH.
 */
export function signGitScope(payload: GitScopePayload, privateKeyPem: string, kid: string): string {
  // refuse to sign a list the verifier would refuse anyway
  const checked = checkPayload(payload);
  if (!checked.ok) throw new GitScopeError(`git scope payload is invalid: ${checked.problem}`);
  // the key id, so the gateway knows which public key to check with
  if (!isKid(kid)) throw new GitScopeError(`git scope kid must be a string of 1 to ${MAX_KID_LENGTH} characters`);

  let key: KeyObject;
  try {
    // read the private key from its PEM text
    key = createPrivateKey(privateKeyPem);
  } catch {
    throw new GitScopeError("git scope signing key could not be parsed");
  }
  // must be an EC P-256 key, the curve ES256 uses
  if (!isP256(key)) throw new GitScopeError("git scope signing key must be an EC P-256 private key");

  // header says: algorithm ES256, type git scope, which key
  const header = { alg: GIT_SCOPE_ALG, typ: GIT_SCOPE_TYP, kid };
  // the signed text is base64url(header) + "." + base64url(list)
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(checked.payload))}`;
  // sign it: SHA-256 + ECDSA, as the 64 raw bytes (r then s) that ES256 requires
  const signature = sign("sha256", Buffer.from(input, "ascii"), { key, dsaEncoding: "ieee-p1363" });
  // token = header.list.signature
  const token = `${input}.${signature.toString("base64url")}`;
  // keep it well below Kubernetes' size limit for annotations
  if (token.length > GIT_SCOPE_MAX_TOKEN_LENGTH) {
    throw new GitScopeError(`git scope token would be ${token.length} characters; the limit is ${GIT_SCOPE_MAX_TOKEN_LENGTH}`);
  }
  return token;
}

export type UnverifiedGitScope =
  | { readonly ok: true; readonly kid: string; readonly payload: GitScopePayload }
  | { readonly ok: false; readonly problem: string };

/**
 * Read a token WITHOUT checking its signature: the same shape rules as verifyGitScope
 * (size, three parts, header, a 64-byte signature, the payload schema). For a holder with
 * no public key, such as the runtime before it puts the token on a claim. The result is
 * never proof that the vault signed it; only verifyGitScope is.
 */
export function readUnverifiedGitScope(token: unknown): UnverifiedGitScope {
  const bad = (problem: string): UnverifiedGitScope => ({ ok: false, problem });
  // must be non-empty text, not too long, and exactly three parts
  if (typeof token !== "string" || token.length === 0) return bad("no token");
  if (token.length > GIT_SCOPE_MAX_TOKEN_LENGTH) return bad(`token is longer than ${GIT_SCOPE_MAX_TOKEN_LENGTH} characters`);
  const parts = token.split(".");
  if (parts.length !== 3) return bad("token is not three base64url parts");
  const [headerPart, payloadPart, signaturePart] = parts;

  // header: exactly alg, typ and kid, saying it is a git scope token
  const headerBytes = decodeSegment(headerPart);
  const header = headerBytes ? parseJsonObject(headerBytes) : null;
  if (!header || !hasExactlyKeys(header, HEADER_KEYS)) return bad("token header is malformed");
  if (header["alg"] !== GIT_SCOPE_ALG || header["typ"] !== GIT_SCOPE_TYP) return bad("token is not a git scope (alg/typ)");
  const kid = header["kid"];
  if (!isKid(kid)) return bad("token header has no kid");

  // signature: only its size can be checked without the key
  const signature = decodeSegment(signaturePart);
  if (!signature || signature.length !== SIGNATURE_BYTES) return bad(`token signature is not ${SIGNATURE_BYTES} bytes`);

  // payload: the same schema signGitScope and verifyGitScope use
  const payloadBytes = decodeSegment(payloadPart);
  const checked = checkPayload(payloadBytes ? parseJsonObject(payloadBytes) : null);
  if (!checked.ok) return bad(`token payload is malformed: ${checked.problem}`);
  return { ok: true, kid, payload: checked.payload };
}

const publicKeyCache = new Map<string, KeyObject | null>();

/** Only a P-256 public key in a "PUBLIC KEY" PEM. A private key PEM is refused: a verifier must not hold one. */
function p256PublicKey(pem: string): KeyObject | null {
  const cached = publicKeyCache.get(pem);
  if (cached !== undefined) return cached;
  let key: KeyObject | null = null;
  // only a public key: a verifier must never hold a private key
  if (/^\s*-----BEGIN PUBLIC KEY-----/.test(pem)) {
    try {
      const parsed = createPublicKey(pem);
      if (parsed.type === "public" && isP256(parsed)) key = parsed;
    } catch {
      key = null;
    }
  }
  if (publicKeyCache.size >= 64) publicKeyCache.clear();
  publicKeyCache.set(pem, key);
  return key;
}

function lookupKey(keys: GitScopeKeys, kid: string): KeyObject | null {
  let pem: unknown;
  // the key set may be a Map or a plain object of key id -> public key PEM
  if (keys instanceof Map) {
    pem = (keys as ReadonlyMap<string, unknown>).get(kid);
  } else if (isRecord(keys) && Object.prototype.hasOwnProperty.call(keys, kid)) {
    pem = keys[kid];
  }
  return typeof pem === "string" ? p256PublicKey(pem) : null;
}

function freezeScope(payload: GitScopePayload): VerifiedGitScope {
  const repos = Object.freeze(payload.repos.map((entry) => Object.freeze(entry.push ? { ...entry, push: Object.freeze([...entry.push]) } : { ...entry })));
  return Object.freeze({ ...payload, repos }) as VerifiedGitScope;
}

/**
 * Verify a list and that it was made for the claim the caller found in the
 * cluster. Returns the payload or exactly one reason; a bad token never throws.
 * A TypeError is thrown only for a caller mistake (no claim, namespace or
 * template to check against, a `now` that is not a number), so that a mistake
 * cannot turn a check off.
 *
 * Order: size, shape, header (alg, typ), key, signature, then the payload
 * (version, schema, claim, namespace, template, time). Nothing from the payload
 * is acted on before the signature is known to be good.
 */
export function verifyGitScope(token: unknown, options: VerifyGitScopeOptions): GitScopeVerification {
  // the caller must say which claim, namespace and template it found in the cluster; a mistake here throws, so it can never switch a check off
  const { keys, expected } = options;
  if (!isRecord(expected) || !isName(expected.claim) || !isName(expected.namespace) || !isName(expected.template)) {
    throw new TypeError("verifyGitScope: expected.claim, expected.namespace and expected.template are required");
  }
  // current time in unix seconds (tests can pass their own)
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("verifyGitScope: now must be a number of unix seconds");
  }
  const reject = (reason: GitScopeRejection, detail?: string): GitScopeVerification =>
    detail === undefined ? { ok: false, reason } : { ok: false, reason, detail };

  // must be text, not too long, and exactly three parts
  if (typeof token !== "string") return reject("malformed");
  if (token.length > GIT_SCOPE_MAX_TOKEN_LENGTH) return reject("too-large");
  const parts = token.split(".");
  if (parts.length !== 3) return reject("malformed");
  const [headerPart, payloadPart, signaturePart] = parts;

  // read the header: algorithm must be ES256, type must be ours, and nothing else in it
  const headerBytes = decodeSegment(headerPart);
  const header = headerBytes ? parseJsonObject(headerBytes) : null;
  if (!header) return reject("malformed");
  if (header["alg"] !== GIT_SCOPE_ALG) return reject("wrong-alg");
  if (header["typ"] !== GIT_SCOPE_TYP) return reject("wrong-type");
  if (!hasExactlyKeys(header, HEADER_KEYS)) return reject("malformed");

  // decode the list and the signature (not read yet)
  const payloadBytes = decodeSegment(payloadPart);
  const signature = decodeSegment(signaturePart);
  if (!payloadBytes || !signature) return reject("malformed");

  // find the public key for this key id; unknown key = refuse
  const kid = header["kid"];
  const key = isKid(kid) ? lookupKey(keys, kid) : null;
  if (!key) return reject("unknown-key");

  // check the signature over header.list; nothing in the list is trusted before this passes
  let signed = false;
  if (signature.length === SIGNATURE_BYTES) {
    try {
      signed = verify("sha256", Buffer.from(`${headerPart}.${payloadPart}`, "ascii"), { key, dsaEncoding: "ieee-p1363" }, signature);
    } catch {
      signed = false;
    }
  }
  if (!signed) return reject("bad-signature");

  // signature is good: now read the list and check its rules
  const payload = parseJsonObject(payloadBytes);
  if (!payload) return reject("invalid-payload", "payload is not a JSON object");
  if (payload["v"] !== GIT_SCOPE_VERSION) return reject("unsupported-version");
  const checked = checkPayload(payload);
  if (!checked.ok) return reject("invalid-payload", checked.problem);
  const scope = checked.payload;

  // the list must be for THIS sandbox: same claim, same namespace, same template
  if (scope.claim !== expected.claim) return reject("not-for-this-claim");
  if (scope.ns !== expected.namespace) return reject("wrong-namespace");
  if (scope.tpl !== expected.template) return reject("wrong-template");
  // past its end time = refuse; issued more than 60s in the future = refuse
  if (now >= scope.exp || scope.iat > now + GIT_SCOPE_CLOCK_SKEW_SECONDS) return reject("expired");

  // all good: hand back a frozen (read-only) copy of the list
  return { ok: true, scope: freezeScope(scope) };
}
