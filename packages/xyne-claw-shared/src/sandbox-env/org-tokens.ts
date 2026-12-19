/**
 *
 * Human explanation of this file :
 *
 * what the browser and claw-auth must agree on about a git org's token (one per Claw org and GitHub owner or Bitbucket
 * project; only the git gateway can decrypt it):
 *
 *   SANDBOX_ORG_TOKEN_OP   -> what the box's device signature is for (its op): this, and nothing else
 *   sandboxOrgTokenPath    -> the path it names: this request and this org, nothing else
 *                             (`-` stands for the environment when the request only replaces an org's token)
 *   orgTokenValueProblem   -> why a typed value is not a token of the org's host, or null
 *   isOrgTokenBox          -> is this text a box made for the git gateway, by its shape?
 *   isOrgTokenBoxHash      -> is this a box's hash (SHA-256 of its text, lower-case hex)? It is what an admin approves
 *
 * The browser encrypts the token for the git gateway (org-token-box.ts) and this browser's device signs the box's
 * hash. claw-auth, the data plane and the vault hand the box on and none of them can open it, so only the browser and
 * the gateway can see whether a value is a token. The data plane builds the same path and checks the same shape
 * (plane/sandbox.rs, org_tokens.rs box_ok).
 *
 *   box   v2.<kid>.<wrapped>.<iv>.<ct>: the gateway's key version (digits), then in base64url with no padding the AES
 *         key encrypted for the gateway (384 bytes), the iv (12 bytes) and the token encrypted (with its tag, at most
 *         1024 bytes)
 *
 * Browser-safe: no imports.
 */

/** The only host whose orgs are GitHub owners; an org on any other host is a Bitbucket project. */
export const GITHUB_HOST = "github.com";

export const SANDBOX_ORG_TOKEN_OP = "sandbox-org-token";

export function sandboxOrgTokenPath(environment: string | null, requestId: string, org: string): string {
  return `sandbox-org-token/${environment ?? "-"}/${requestId}/${org}`;
}

const GITHUB_TOKEN_RE = /^github_pat_[A-Za-z0-9_]{22,255}$/;
const BITBUCKET_TOKEN_RE = /^[A-Za-z0-9+/=_.-]{16,512}$/;

/** Why `value` can't be `org`'s token, or null. Names the rule, never the value. */
export function orgTokenValueProblem(org: string, value: string): string | null {
  if (org.startsWith(`${GITHUB_HOST}/`)) {
    return GITHUB_TOKEN_RE.test(value) ? null : "must be a fine-grained GitHub token (github_pat_…); a classic token (ghp_…) is refused";
  }
  return BITBUCKET_TOKEN_RE.test(value) ? null : "must be a Bitbucket access token: 16 to 512 letters, digits and + / = _ . -";
}

const BOX_RE = /^v2\.[0-9]{1,20}\.[A-Za-z0-9_-]{512}\.[A-Za-z0-9_-]{16}\.([A-Za-z0-9_-]+)$/;
const TAG_BYTES = 16;
const MAX_CT_BYTES = 1024;

/** A box has one spelling: the bits of the last character that stand for no byte must be zero. */
export function isOrgTokenBox(value: unknown): value is string {
  const ct = typeof value === "string" ? BOX_RE.exec(value)?.[1] : undefined;
  if (ct === undefined) return false;
  const bytes = Math.floor((ct.length * 3) / 4);
  if (bytes <= TAG_BYTES || bytes > MAX_CT_BYTES) return false;
  const left = ct.length % 4;
  return left === 0 || (left === 2 && /[AQgw]$/.test(ct)) || (left === 3 && /[AEIMQUYcgkosw048]$/.test(ct));
}

export const isOrgTokenBoxHash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
