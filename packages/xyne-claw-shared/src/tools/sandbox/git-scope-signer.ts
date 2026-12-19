/**
 *
 * Human explanation of this file :
 *
 * a sandbox has no git keys. all its git traffic goes through git-gateway, and
 * git-gateway only lets it fetch/push the repos in the claim's signed bundle.
 * this file gets that bundle for one sandbox, before its claim is created.
 *
 * kata-sdk fixes the claim's name, namespace, template and end time and gives them to us. Then one call,
 * to the data plane (sealForClaim, with the run's proof): the vault checks that this run may have a sandbox of
 * this profile, for this template, reads the profile's repos itself (a built-in's from its own copy, any other
 * from the profile's row) and signs the list for this one claim, by name. The runtime sends no list.
 * It gets base64 of the signed list, and kata-sdk creates the claim with it, as it is, as the annotation
 * xyne.ai/sealed-credentials. There are no keys in it: only the repo list. It is signed, not encrypted, whatever
 * "sealed" in the names suggests: who reads it learns repository names, and who changes or copies it gets a refusal.
 *
 * checkSealedBundle      -> checks the data plane's answer: non-empty base64, at most 64 KiB
 * requestSealedBundle    -> the call; returns the signed bundle, or throws
 * sealedBundleForProfile -> requestSealedBundle in the shape kata-sdk's createSession
 *                           expects (its `sealedBundle` option), for one profile
 *
 * Why this is required : if the call fails, or answers anything unexpected, requestSealedBundle
 * throws and kata-sdk creates no claim. A claim is created once, with its bundle on it, and the
 * runtime can't change it after that (its role has no update or patch). Nothing the sandbox cluster
 * answers is ever sent back to be signed: every value in the request is the runtime's own.
 *
 * the shared read-only sandboxes' profile keys live in shared-profile-keys.ts.
 */

import type { GitScopeClaim } from "@xyne/kata-sdk";

const LOOKS_STALE_RE = /not found|could not connect|HTTP request failed|ECONN|socket hang up/i;

/** The data plane's sandbox/seal-for-claim body (contract v9): no list for any profile; the vault reads the repos. */
export interface SealForClaimBody {
  profileKey: string;
  ns: string;
  claim: string;
  tpl: string;
  /** Unix seconds: the claim's shutdownTime, rounded up to a whole second. This becomes the list's end time. */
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

/** The data plane's answer, `{ sealed }`. Returns the problem, or null when it is acceptable. Never repeats the value. */
export function checkSealedBundle(body: unknown): string | null {
  if (!isRecord(body)) return "no answer";
  const sealed = body["sealed"];
  if (typeof sealed !== "string" || sealed.length === 0) return "no sealed bundle";
  if (sealed.length > SEALED_BUNDLE_MAX_LENGTH) return "the sealed bundle is too large";
  if (!SEALED_RE.test(sealed)) return "the sealed bundle is not base64";
  return null;
}

/**
 * The data plane's sandbox/seal-for-claim for this run, with its proof: resolves with the reply's JSON, rejects when
 * the data plane refuses or can't be reached. The runtime provides it; tools never see a key.
 */
export type SealForClaim = (body: SealForClaimBody) => Promise<unknown>;

/** The first 200 characters of a refusal, dropped when it reads like a dead sandbox to the setup fallback. */
function reasonText(text: string): string {
  const cut = text.slice(0, 200);
  return cut && !LOOKS_STALE_RE.test(cut) ? `: ${cut}` : "";
}

/**
 * The claim's signed bundle: the vault's signature (through the data plane) for this one claim. Throws
 * GitScopeSignerError on any failure; kata-sdk then creates no claim.
 */
export async function requestSealedBundle(seal: SealForClaim | undefined, body: SealForClaimBody): Promise<string> {
  const fail = (why: string) =>
    new GitScopeSignerError(`The git bundle seal (data plane) ${why}; the sandbox for profile "${body.profileKey}" was not created.`);
  // without the data plane there is no bundle: nothing is asked, nothing is created
  if (!seal) throw fail("cannot be asked from this run (no data plane run)");

  let reply: unknown;
  try {
    reply = await seal(body);
  } catch (err) {
    throw fail(`refused or could not be reached${reasonText(err instanceof Error ? err.message : "")}`);
  }
  const problem = checkSealedBundle(reply);
  if (problem) throw fail(`returned an unusable answer: ${problem}`);
  return (reply as { sealed: string }).sealed;
}

/** The kata-sdk createSession hook that gets the signed bundle for `profile`. */
export function sealedBundleForProfile(profile: string, seal: SealForClaim | undefined): (claim: GitScopeClaim) => Promise<string> {
  // kata-sdk calls this once, right before the create, with the claim's name, namespace,
  // template and end time; we add the profile and ask
  return (claim) =>
    requestSealedBundle(seal, {
      profileKey: profile,
      ns: claim.namespace,
      claim: claim.claimName,
      tpl: claim.template,
      // whole unix seconds; kata-sdk gives the claim's exact end time: round up, so the list never ends before
      // the sandbox does
      exp: Math.ceil(claim.endTime.getTime() / 1000),
    });
}
