/**
 *
 * Human explanation of this file :
 *
 * This folder is the "git scope": the list of repos ONE sandbox may use through git-gateway.
 *
 * repos.ts      -> profile to repo list (each address written one standard way)
 * token.ts      -> sign a list (claw-auth) and check a signed list (git-gateway)
 * request.ts    -> read a git request that reaches git-gateway, and allow or refuse it
 * build-note.ts -> the same idea for a builder Job, which has no claim: a signed note that
 *                  lets that one Job fetch its environment's repos, and nothing else
 *
 * Why this is required : claw-auth signs the list and git-gateway checks it. Both must agree
 * byte for byte on the format, so both use this one shared code.
 *
 * Flow : runtime asks claw-auth -> claw-auth signs the profile's repos for that sandbox ->
 * runtime puts the list on the sandbox's claim -> git-gateway reads the claim, checks the
 * signature, and allows fetch/push only for repos on the list.
 *
 * The long block below is the exact format, for anyone who needs to produce or read a token.
 */
/**
 * Git scope: the signed list of repositories ONE sandbox may fetch from or push
 * to through the git-gateway.
 *
 *   signer   builds the list for one SandboxClaim and signs it (private key).
 *   runtime  puts the token on the claim as an annotation. It only carries it.
 *   gateway  finds the caller's claim in its cluster, then
 *              verifyGitScope(token, { keys, expected: { claim, namespace, template } })
 *              parseGitGatewayRequest(method, pathAndQuery)
 *              decideGitRequest(scope, request)
 *            and builds the upstream address from the `host` and `repo` that
 *            were checked, never from the request path it received.
 *
 * TOKEN FORMAT.
 *
 *   token = B64(header) "." B64(payload) "." B64(signature)     a compact JWS, RFC 7515
 *
 *   B64        base64url (RFC 4648 section 5): A-Z a-z 0-9 - _ only, no "="
 *              padding, no whitespace, unused trailing bits zero.
 *   header     UTF-8 JSON object with exactly these three members, in any order:
 *                { "alg": "ES256", "typ": "xyne-git-scope+jwt", "kid": "<key id>" }
 *   payload    UTF-8 JSON object with exactly these eight members, in any order:
 *                v        1
 *                claim    string   SandboxClaim metadata.name
 *                ns       string   SandboxClaim metadata.namespace
 *                tpl      string   name of the template the claim uses
 *                profile  string   key of the profile the list was built from
 *                iat      integer  unix seconds, when the list was signed
 *                exp      integer  unix seconds, the claim's end time; exp > iat
 *                repos    array, may be empty, of { "repo": string, "access": "rw" | "r" }
 *                         with exactly those two members; no repo twice
 *              claim, ns, tpl, profile: 1 to 253 characters, no control characters.
 *              kid: 1 to 256 characters. iat, exp: 0 to 2^53 - 1.
 *   signature  ECDSA, curve P-256, SHA-256 (ES256, RFC 7518 section 3.4) over
 *              the ASCII bytes of  B64(header) "." B64(payload).  It is the 64
 *              bytes r || s (32 bytes each, big-endian), NOT the ASN.1/DER form
 *              many libraries return by default.
 *   size       the whole token is at most 16384 characters.
 *
 *   access     "rw" = fetch and push, "r" = fetch only.
 *   repo       the repository as "host/segment/segment[/segment...]": what
 *              normalizeRepoUrl (../tools/sandbox/repo-url.ts) returns for the
 *              repository's address. Its steps, in order:
 *                1. trim, lower-case, drop a leading "git+"
 *                2. "user@host:path" becomes "host/path"
 *                3. drop "scheme://", then "userinfo@", then anything from "?" or "#"
 *                4. host = the text before the first "/", without ":port" and
 *                   without one leading "ssh." or "www."
 *                5. path: drop trailing "/", then one trailing ".git";
 *                   "projects/P/repos/R[/...]" becomes "P/R"; drop a leading "scm/";
 *                   "A/B/(tree|blob|src|browse|pull|pulls|-)[/...]" becomes "A/B";
 *                   drop empty segments; fewer than two segments is not a repository
 *              A list entry must also be a value those steps leave unchanged,
 *              with a host of dot-separated labels (a-z 0-9 "-", not at a
 *              label's edge), segments of a-z 0-9 . _ ~ - that are not "." or
 *              "..", and at most 512 characters in all.
 *
 * VERIFICATION returns the payload or exactly one reason:
 *   malformed            not a string, not three parts, a part that is not
 *                        strict B64, a header that is not a JSON object or has a
 *                        member other than alg, typ, kid (or lacks kid)
 *   too-large            longer than 16384 characters
 *   wrong-alg            alg is not exactly "ES256"
 *   wrong-type           typ is not exactly "xyne-git-scope+jwt"
 *   unknown-key          kid is not in the verifier's key set, or the key there
 *                        is not a P-256 public key in a "PUBLIC KEY" PEM
 *   bad-signature        the signature is not 64 bytes or does not verify
 *   unsupported-version  v is not 1
 *   invalid-payload      anything else in the payload that breaks the rules above
 *   not-for-this-claim   claim is not the claim the verifier is asking about
 *   wrong-namespace      ns is not that claim's namespace
 *   wrong-template       tpl is not that claim's template
 *   expired              now >= exp, or iat is more than 60 seconds in the future
 * When several apply, the first check to fail decides. The checks run in this
 * order: size, three parts, header JSON, alg, typ, header members, strict B64
 * of the other two parts, key, signature, payload JSON, version, the rest of
 * the payload, claim, namespace, template, time.
 *
 * Not rejected: the second valid form of an ECDSA signature (s replaced by
 * n - s). A token is a list, not an identifier; do not key anything on its bytes.
 *
 * BUILD NOTE FORMAT (build-note.ts). The same compact JWS, signed by the same key, with:
 *   header     { "alg": "ES256", "typ": "xyne-git-build+jwt", "kid": "<key id>" }
 *   payload    exactly these seven members, in any order:
 *                v      1
 *                job    string   the builder Job's metadata.name
 *                ns     string   the builder Job's namespace
 *                env    string   the environment the disk is built for
 *                iat    integer  unix seconds, when the note was signed
 *                exp    integer  unix seconds, when it stops working; exp > iat,
 *                                and at most 366 days after iat
 *                repos  array of 1 to 64 repository strings (the `repo` form above),
 *                       no repo twice. Plain strings: a note has no access level,
 *                       it always means fetch only.
 * A list is refused where a note is asked for and a note where a list is asked
 * for ("wrong-type"). Verification returns the payload or one reason, in the
 * same order as above, with "not-for-this-job" in place of the claim and
 * template checks.
 */
export * from "./repos.js";
export * from "./template-rule.js";
export * from "./token.js";
export * from "./request.js";
export * from "./build-note.js";
