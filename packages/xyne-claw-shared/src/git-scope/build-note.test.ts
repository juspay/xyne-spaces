import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS,
  GIT_BUILD_NOTE_MAX_REPOS,
  GIT_BUILD_NOTE_REJECTIONS,
  GIT_BUILD_NOTE_TYP,
  GIT_SCOPE_CLOCK_SKEW_SECONDS,
  GIT_SCOPE_MAX_TOKEN_LENGTH,
  GIT_SCOPE_TYP,
  GitScopeError,
  decideGitBuildRequest,
  parseGitGatewayRequest,
  readUnverifiedGitBuildNote,
  signGitBuildNote,
  signGitScope,
  verifyGitBuildNote,
  verifyGitScope,
  type GitBuildNotePayload,
  type GitBuildNoteRejection,
  type GitBuildNoteVerification,
  type GitGatewayRequest,
  type VerifiedGitBuildNote,
} from "./index.js";

// Every key here is made when the test runs and is gone when it ends (TEST ONLY).
const pem = (key: KeyObject, type: "pkcs8" | "spki"): string => key.export({ type, format: "pem" }).toString();
const p256 = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const signer = p256();
const stranger = p256();
const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" });

const PRIVATE = pem(signer.privateKey, "pkcs8");
const PUBLIC = pem(signer.publicKey, "spki");
const KID = "signer-1";
const KEYS = { [KID]: PUBLIC };
const NOW = 1_790_000_000;

const NOTE: GitBuildNotePayload = {
  v: 1,
  job: "acme-web-golden-builder",
  ns: "sandboxes",
  env: "acme-web",
  iat: NOW - 10,
  exp: NOW + 30 * 24 * 3600,
  repos: ["bitbucket.example.net/proj/service", "github.com/example-org/app"],
};
const EXPECTED = { job: NOTE.job, namespace: NOTE.ns };

const b64 = (value: unknown): string => Buffer.from(typeof value === "string" ? value : JSON.stringify(value), "utf8").toString("base64url");
/** A token with any header and payload, signed with `key`: for the cases signGitBuildNote itself refuses to produce. */
function forge(header: unknown, payload: unknown, key: KeyObject = signer.privateKey): string {
  const input = `${b64(header)}.${b64(payload)}`;
  return `${input}.${sign("sha256", Buffer.from(input, "ascii"), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
const HEADER = { alg: "ES256", typ: GIT_BUILD_NOTE_TYP, kid: KID };

const check = (token: unknown, expected = EXPECTED, now = NOW): GitBuildNoteVerification => verifyGitBuildNote(token, { keys: KEYS, expected, now });
const reasonOf = (result: GitBuildNoteVerification): GitBuildNoteRejection | "ok" => (result.ok ? "ok" : result.reason);
function verified(payload: GitBuildNotePayload = NOTE): VerifiedGitBuildNote {
  const result = check(signGitBuildNote(payload, PRIVATE, KID), { job: payload.job, namespace: payload.ns });
  if (!result.ok) throw new Error(`test note did not verify: ${result.reason}`);
  return result.note;
}

describe("a build note that was signed for this Job", () => {
  it("verifies and comes back unchanged and read-only", () => {
    const result = check(signGitBuildNote(NOTE, PRIVATE, KID));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.note).toEqual(NOTE);
    expect(Object.isFrozen(result.note)).toBe(true);
    expect(Object.isFrozen(result.note.repos)).toBe(true);
  });

  it("accepts the key set as a Map too", () => {
    const token = signGitBuildNote(NOTE, PRIVATE, KID);
    expect(verifyGitBuildNote(token, { keys: new Map([[KID, PUBLIC]]), expected: EXPECTED, now: NOW }).ok).toBe(true);
  });

  it("lists every refusal reason it can give", () => {
    expect(new Set(GIT_BUILD_NOTE_REJECTIONS).size).toBe(GIT_BUILD_NOTE_REJECTIONS.length);
    expect(GIT_BUILD_NOTE_REJECTIONS).toContain("not-for-this-job");
  });
});

describe("a note is tied to one Job in one namespace", () => {
  const token = signGitBuildNote(NOTE, PRIVATE, KID);

  it("is refused for a Job with another name", () => {
    expect(reasonOf(check(token, { job: "other-builder", namespace: NOTE.ns }))).toBe("not-for-this-job");
  });

  it("is refused for a Job whose name only differs in case or by a suffix", () => {
    for (const job of [NOTE.job.toUpperCase(), `${NOTE.job}-2`, NOTE.job.slice(0, -1), ` ${NOTE.job}`]) {
      expect(reasonOf(check(token, { job, namespace: NOTE.ns }))).toBe("not-for-this-job");
    }
  });

  it("is refused for the same Job name in another namespace", () => {
    expect(reasonOf(check(token, { job: NOTE.job, namespace: "elsewhere" }))).toBe("wrong-namespace");
  });

  it("throws when the caller does not say which Job it found, so a mistake cannot skip the check", () => {
    for (const expected of [undefined, {}, { job: NOTE.job }, { namespace: NOTE.ns }, { job: "", namespace: NOTE.ns }, { job: NOTE.job, namespace: 7 }]) {
      expect(() => verifyGitBuildNote(token, { keys: KEYS, expected: expected as never, now: NOW })).toThrow(TypeError);
    }
    expect(() => verifyGitBuildNote(token, { keys: KEYS, expected: EXPECTED, now: Number.NaN })).toThrow(TypeError);
  });
});

describe("a sandbox's repo list and a build note cannot stand in for each other", () => {
  const list = signGitScope(
    { v: 1, claim: NOTE.job, ns: NOTE.ns, tpl: "any-template", profile: "p", iat: NOW - 10, exp: NOW + 3600, repos: [{ repo: NOTE.repos[0]!, access: "rw" }] },
    PRIVATE,
    KID,
  );
  const note = signGitBuildNote(NOTE, PRIVATE, KID);

  it("a list signed by the same key is not a build note, even with the Job's name as its claim", () => {
    expect(reasonOf(check(list))).toBe("wrong-type");
  });

  it("a build note is not a list", () => {
    const result = verifyGitScope(note, { keys: KEYS, expected: { claim: NOTE.job, namespace: NOTE.ns, template: "any-template" }, now: NOW });
    expect(result.ok ? "ok" : result.reason).toBe("wrong-type");
  });

  it("a note's payload under the list's type is refused, and a list's payload under the note's type too", () => {
    expect(reasonOf(check(forge({ ...HEADER, typ: GIT_SCOPE_TYP }, NOTE)))).toBe("wrong-type");
    const listPayload = { v: 1, claim: NOTE.job, ns: NOTE.ns, tpl: "t", profile: "p", iat: NOW - 10, exp: NOW + 3600, repos: [{ repo: NOTE.repos[0], access: "rw" }] };
    expect(reasonOf(check(forge(HEADER, listPayload)))).toBe("invalid-payload");
  });
});

describe("time", () => {
  const sign_ = (iat: number, exp: number): string => signGitBuildNote({ ...NOTE, iat, exp }, PRIVATE, KID);

  it("is refused at and after its end time, and accepted one second before", () => {
    const token = sign_(NOW - 100, NOW + 100);
    expect(reasonOf(check(token, EXPECTED, NOW + 99))).toBe("ok");
    expect(reasonOf(check(token, EXPECTED, NOW + 100))).toBe("expired");
    expect(reasonOf(check(token, EXPECTED, NOW + 10_000))).toBe("expired");
  });

  it("is refused when issued further in the future than the clock allowance", () => {
    expect(reasonOf(check(sign_(NOW + GIT_SCOPE_CLOCK_SKEW_SECONDS, NOW + 3600)))).toBe("ok");
    expect(reasonOf(check(sign_(NOW + GIT_SCOPE_CLOCK_SKEW_SECONDS + 1, NOW + 3600)))).toBe("expired");
  });

  it("cannot be signed for longer than the limit, and a forged longer one is refused", () => {
    expect(() => sign_(NOW, NOW + GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS)).not.toThrow();
    expect(() => sign_(NOW, NOW + GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS + 1)).toThrow(GitScopeError);
    const forged = forge(HEADER, { ...NOTE, iat: NOW, exp: NOW + GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS + 1 });
    expect(reasonOf(check(forged))).toBe("invalid-payload");
  });

  it("cannot end before it starts", () => {
    expect(() => sign_(NOW, NOW)).toThrow(GitScopeError);
    expect(() => sign_(NOW, NOW - 1)).toThrow(GitScopeError);
  });
});

describe("the signature", () => {
  const token = signGitBuildNote(NOTE, PRIVATE, KID);
  const [h, p, s] = token.split(".") as [string, string, string];

  it("refuses a note signed by a key the gateway does not hold", () => {
    expect(reasonOf(check(forge(HEADER, NOTE, stranger.privateKey)))).toBe("bad-signature");
    expect(reasonOf(check(forge({ ...HEADER, kid: "someone-else" }, NOTE, stranger.privateKey)))).toBe("unknown-key");
  });

  it("refuses any change to the payload after signing", () => {
    for (const changed of [
      { ...NOTE, job: "other-builder" },
      { ...NOTE, ns: "elsewhere" },
      { ...NOTE, exp: NOTE.exp + 1 },
      { ...NOTE, repos: [...NOTE.repos, "github.com/example-org/secret"] },
      { ...NOTE, repos: ["github.com/example-org/secret"] },
    ]) {
      expect(reasonOf(check(`${h}.${b64(changed)}.${s}`, { job: changed.job, namespace: changed.ns }))).toBe("bad-signature");
    }
  });

  it("refuses every single-character change to the signed text", () => {
    let tried = 0;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    for (const [index, part] of [h, p].entries()) {
      for (let i = 0; i < part.length; i += 3) {
        const swap = alphabet[(alphabet.indexOf(part[i]!) + 1) % alphabet.length]!;
        const altered = part.slice(0, i) + swap + part.slice(i + 1);
        const result = check(index === 0 ? `${altered}.${p}.${s}` : `${h}.${altered}.${s}`);
        expect(result.ok).toBe(false);
        tried++;
      }
    }
    expect(tried).toBeGreaterThan(50);
  });

  it("refuses a missing, empty, short or DER-encoded signature", () => {
    expect(reasonOf(check(`${h}.${p}`))).toBe("malformed");
    expect(reasonOf(check(`${h}.${p}.`))).toBe("malformed");
    // cut mid-byte: refused as text before any key is looked at. 85 characters can never be
    // base64url (no encoder writes a length of 4n+1)...
    expect(reasonOf(check(`${h}.${p}.${s.slice(0, -1)}`))).toBe("malformed");
    // ...and 82 whose last character carries set leftover bits ("B" = 000001) is another
    // spelling of 61 bytes. Both are fixed, not random: a plain cut of a random signature
    // leaves zero bits one time in 16, and that spelling is canonical.
    expect(reasonOf(check(`${h}.${p}.${s.slice(0, -5)}B`))).toBe("malformed");
    // a clean 63 bytes instead of 64: well formed, but not a signature
    const short = Buffer.from(s, "base64url").subarray(0, 63).toString("base64url");
    expect(reasonOf(check(`${h}.${p}.${short}`))).toBe("bad-signature");
    // 64 bytes of zeros
    expect(reasonOf(check(`${h}.${p}.${Buffer.alloc(64).toString("base64url")}`))).toBe("bad-signature");
    const der = sign("sha256", Buffer.from(`${h}.${p}`, "ascii"), signer.privateKey).toString("base64url");
    expect(reasonOf(check(`${h}.${p}.${der}`))).toBe("bad-signature");
  });

  it("refuses 'alg: none', HS256 and any algorithm that is not ES256", () => {
    for (const alg of ["none", "None", "HS256", "ES384", "RS256", "es256", ""]) {
      expect(reasonOf(check(forge({ ...HEADER, alg }, NOTE)))).toBe("wrong-alg");
    }
    // the classic unsigned token: "alg: none" with an empty signature
    expect(reasonOf(check(`${b64({ ...HEADER, alg: "none" })}.${p}.`))).toBe("wrong-alg");
  });

  it("refuses a header with an extra member (jwk, jku, x5u, crit) and one with no kid", () => {
    for (const extra of [{ jwk: { kty: "EC" } }, { jku: "https://example.net/keys" }, { x5u: "https://example.net/c" }, { crit: ["exp"] }]) {
      expect(reasonOf(check(forge({ ...HEADER, ...extra }, NOTE)))).toBe("malformed");
    }
    expect(reasonOf(check(forge({ alg: "ES256", typ: GIT_BUILD_NOTE_TYP }, NOTE)))).toBe("malformed");
  });

  it("refuses a key set that holds a private key or a key on another curve under the kid", () => {
    const sloppy = { [KID]: PRIVATE };
    expect(verifyGitBuildNote(token, { keys: sloppy, expected: EXPECTED, now: NOW })).toEqual({ ok: false, reason: "unknown-key" });
    const other = { [KID]: pem(p384.publicKey, "spki") };
    expect(verifyGitBuildNote(token, { keys: other, expected: EXPECTED, now: NOW })).toEqual({ ok: false, reason: "unknown-key" });
    expect(verifyGitBuildNote(token, { keys: {}, expected: EXPECTED, now: NOW })).toEqual({ ok: false, reason: "unknown-key" });
  });

  it("does not look a kid up on the object's prototype", () => {
    for (const kid of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(reasonOf(check(forge({ ...HEADER, kid }, NOTE)))).toBe("unknown-key");
    }
  });

  it("will not sign with a key that is not a P-256 private key", () => {
    expect(() => signGitBuildNote(NOTE, pem(p384.privateKey, "pkcs8"), KID)).toThrow(GitScopeError);
    expect(() => signGitBuildNote(NOTE, PUBLIC, KID)).toThrow(GitScopeError);
    expect(() => signGitBuildNote(NOTE, "not a key", KID)).toThrow(GitScopeError);
    expect(() => signGitBuildNote(NOTE, PRIVATE, "")).toThrow(GitScopeError);
  });
});

describe("the shape of a token", () => {
  it("refuses anything that is not three strict base64url parts", () => {
    const token = signGitBuildNote(NOTE, PRIVATE, KID);
    const [h, p, s] = token.split(".") as [string, string, string];
    for (const bad of [undefined, null, 7, {}, [], "", "a.b", "a.b.c.d", `${h}.${p}.${s}=`, `${h}=.${p}.${s}`, ` ${token}`, `${token}\n`, `${h}.${p} .${s}`, `${h}.${p.replace(/-|_/g, "+")}+.${s}`]) {
      expect(reasonOf(check(bad))).toBe("malformed");
    }
  });

  it("refuses a token longer than the size limit before reading it", () => {
    expect(reasonOf(check("a".repeat(GIT_SCOPE_MAX_TOKEN_LENGTH + 1)))).toBe("too-large");
  });

  it("refuses a payload that is not a JSON object, or is not valid UTF-8", () => {
    for (const payload of ["[]", "null", "7", "\"text\"", "{", ""]) {
      const result = check(forge(HEADER, payload));
      expect(["invalid-payload", "malformed"]).toContain(reasonOf(result));
    }
    const input = `${b64(HEADER)}.${Buffer.from([0x7b, 0xff, 0x7d]).toString("base64url")}`;
    const broken = `${input}.${sign("sha256", Buffer.from(input, "ascii"), { key: signer.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    expect(reasonOf(check(broken))).toBe("invalid-payload");
  });
});

describe("the payload's rules, the same for signing and for checking", () => {
  const cases: Array<[string, unknown]> = [
    ["an extra member", { ...NOTE, access: "rw" }],
    ["a push list smuggled in", { ...NOTE, push: ["github.com/example-org/app"] }],
    ["a missing member", (({ env: _env, ...rest }) => rest)(NOTE)],
    ["a claim name instead of a job", (({ job, ...rest }) => ({ ...rest, claim: job }))(NOTE)],
    ["an empty job", { ...NOTE, job: "" }],
    ["a job with a control character", { ...NOTE, job: "builder\nother" }],
    ["a job that is too long", { ...NOTE, job: "j".repeat(254) }],
    ["a job that is not text", { ...NOTE, job: 7 }],
    ["an empty namespace", { ...NOTE, ns: "" }],
    ["an end time that is not a whole number", { ...NOTE, exp: NOW + 0.5 }],
    ["an end time written as text", { ...NOTE, exp: String(NOW + 3600) }],
    ["a negative issue time", { ...NOTE, iat: -1 }],
    ["repos that is not a list", { ...NOTE, repos: "github.com/example-org/app" }],
    ["an empty repo list", { ...NOTE, repos: [] }],
    ["too many repos", { ...NOTE, repos: Array.from({ length: GIT_BUILD_NOTE_MAX_REPOS + 1 }, (_, i) => `github.com/example-org/r${i}`) }],
    ["a repo twice", { ...NOTE, repos: ["github.com/example-org/app", "github.com/example-org/app"] }],
    ["a repo written as an object with an access level", { ...NOTE, repos: [{ repo: "github.com/example-org/app", access: "rw" }] }],
    ["a repo with upper case", { ...NOTE, repos: ["github.com/Example-Org/app"] }],
    ["a repo with a .git ending", { ...NOTE, repos: ["github.com/example-org/app.git"] }],
    ["a repo address with a scheme", { ...NOTE, repos: ["https://github.com/example-org/app"] }],
    ["a repo with a dot-dot segment", { ...NOTE, repos: ["github.com/example-org/../other"] }],
    ["a wildcard repo", { ...NOTE, repos: ["github.com/example-org/*"] }],
    ["a whole owner", { ...NOTE, repos: ["github.com/example-org"] }],
    ["version 2", { ...NOTE, v: 2 }],
  ];

  it.each(cases)("will not sign %s", (_name, payload) => {
    expect(() => signGitBuildNote(payload as GitBuildNotePayload, PRIVATE, KID)).toThrow(GitScopeError);
  });

  it.each(cases)("refuses a forged note with %s", (name, payload) => {
    const result = check(forge(HEADER, payload), { job: NOTE.job, namespace: NOTE.ns });
    expect(reasonOf(result)).toBe(name === "version 2" ? "unsupported-version" : "invalid-payload");
  });

  it("allows the largest note the rules permit", () => {
    const repos = Array.from({ length: GIT_BUILD_NOTE_MAX_REPOS }, (_, i) => `bitbucket.example.net/project-${i}/repository-with-a-long-name-${i}`);
    expect(reasonOf(check(signGitBuildNote({ ...NOTE, repos }, PRIVATE, KID)))).toBe("ok");
  });
});

describe("what a build may do with a verified note", () => {
  const note = verified();
  const request = (repo: string, op: "fetch" | "push"): GitGatewayRequest => ({ host: repo.split("/")[0]!, repo, op });

  it("may fetch a repo the note names", () => {
    for (const repo of NOTE.repos) expect(decideGitBuildRequest(note, request(repo, "fetch"))).toEqual({ allowed: true, access: "r" });
  });

  it("may never push, not even to a repo the note names", () => {
    for (const repo of NOTE.repos) expect(decideGitBuildRequest(note, request(repo, "push"))).toEqual({ allowed: false, reason: "fetch-only" });
  });

  it("may not fetch or push a repo the note does not name", () => {
    for (const repo of ["github.com/example-org/other", "github.com/example-org/app2", "github.com/example-org", "bitbucket.example.net/proj/service2"]) {
      expect(decideGitBuildRequest(note, request(repo, "fetch"))).toEqual({ allowed: false, reason: "repo-not-on-list" });
      expect(decideGitBuildRequest(note, request(repo, "push"))).toEqual({ allowed: false, reason: "repo-not-on-list" });
    }
  });

  it("decides on the address the gateway parsed, so another spelling of a listed repo is the same repo and a look-alike is not", () => {
    const parse = (method: string, target: string) => {
      const parsed = parseGitGatewayRequest(method, target);
      if (!parsed.ok) throw new Error(`did not parse: ${parsed.reason}`);
      return parsed.request;
    };
    expect(decideGitBuildRequest(note, parse("GET", "/GitHub.com/Example-Org/App.git/info/refs?service=git-upload-pack")).allowed).toBe(true);
    expect(decideGitBuildRequest(note, parse("POST", "/github.com/example-org/app/git-upload-pack")).allowed).toBe(true);
    expect(decideGitBuildRequest(note, parse("POST", "/github.com/example-org/app.git/git-receive-pack"))).toEqual({ allowed: false, reason: "fetch-only" });
    expect(decideGitBuildRequest(note, parse("GET", "/github.com/example-org/app-private/info/refs?service=git-upload-pack")).allowed).toBe(false);
    expect(decideGitBuildRequest(note, parse("GET", "/github.com.example.net/example-org/app/info/refs?service=git-upload-pack")).allowed).toBe(false);
  });

  it("throws on a request that is neither fetch nor push", () => {
    expect(() => decideGitBuildRequest(note, { host: "github.com", repo: NOTE.repos[1]!, op: "delete" as never })).toThrow(TypeError);
  });
});

describe("reading a note without its key (claw-auth's own file checks)", () => {
  it("reads the payload and key id of a note, signed by any key", () => {
    expect(readUnverifiedGitBuildNote(signGitBuildNote(NOTE, PRIVATE, KID))).toEqual({ ok: true, kid: KID, payload: NOTE });
    const other = pem(stranger.privateKey, "pkcs8");
    expect(readUnverifiedGitBuildNote(signGitBuildNote(NOTE, other, "preview-not-signed"))).toMatchObject({ ok: true, kid: "preview-not-signed" });
  });

  it("refuses what is not a well-formed note: a list, a bad payload, a bad shape", () => {
    const list = signGitScope({ v: 1, claim: "c", ns: "n", tpl: "t", profile: "p", iat: NOW, exp: NOW + 60, repos: [{ repo: NOTE.repos[0]!, access: "r" }] }, PRIVATE, KID);
    for (const bad of [list, forge(HEADER, { ...NOTE, extra: 1 }), forge(HEADER, { ...NOTE, repos: [] }), "", "a.b.c", undefined, 7]) {
      expect(readUnverifiedGitBuildNote(bad).ok).toBe(false);
    }
    const token = signGitBuildNote(NOTE, PRIVATE, KID);
    expect(readUnverifiedGitBuildNote(`${token.slice(0, token.lastIndexOf("."))}.`).ok).toBe(false);
  });
});
