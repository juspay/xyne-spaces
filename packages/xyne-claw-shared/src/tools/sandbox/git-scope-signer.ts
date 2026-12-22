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
 * For an environment the answer also has `setup`: what the sandbox clones and runs once its claim is made (repo,
 * branch, folders, steps, ports, extra repos), from the vault's own row as approved. It is not signed and never goes on
 * the claim. The runtime runs that, never claw-auth's copy. A built-in's answer has none: its setup is the runtime's
 * own code (repo-configs.ts).
 *
 * checkSealedBundle      -> checks the data plane's answer: non-empty base64, at most 64 KiB
 * requestSealedBundle    -> the call; returns the signed bundle and keeps the setup, or throws
 * sealedBundleForProfile -> requestSealedBundle in the shape kata-sdk's createSession
 *                           expects (its `sealedBundle` option), for one profile
 *
 * Why this is required : if the call fails, or answers anything unexpected (an environment with no good setup, a
 * built-in with one), requestSealedBundle throws and kata-sdk creates no claim. A claim is created once, with its
 * bundle on it, and the runtime can't change it after that (its role has no update or patch). Nothing the sandbox
 * cluster answers is ever sent back to be signed: every value in the request is the runtime's own.
 *
 * the shared read-only sandboxes' profile keys live in shared-profile-keys.ts.
 */

import type { GitScopeClaim } from "@xyne/kata-sdk";
import { z } from "zod";
import { isPushBranchPattern } from "../../git-scope/push-branches.js";
import type { GitScopeRepo } from "../../git-scope/token.js";
import type { RepoSetupConfig } from "./tools.js";

/** A folder name under /workspace: a letter or digit first, then letters, digits, dot, dash or underscore, 64 at most. */
const FOLDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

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

/** The members of a profile that an environment's sandbox takes from the vault's `setup`, never from claw-auth's copy. */
export const VAULT_SETUP_MEMBERS = [
  "repoUrl",
  "defaultBranch",
  "cloneDepth",
  "cloneTimeoutMs",
  "workDir",
  "steps",
  "ports",
  "auxRepos",
  "skipBakedCloneWait",
] as const satisfies ReadonlyArray<keyof RepoSetupConfig>;

/** An environment's setup as the vault keeps it. It always has a repository. */
export type VaultSetup = Pick<RepoSetupConfig, (typeof VAULT_SETUP_MEMBERS)[number]> & { repoUrl: string };

/**
 * A branch name the runtime may put in a git command: letters, digits, '.', '_', '/' and '-', starting with a letter or
 * a digit, no "..", no "//", not ending in '.' or '/'. A branch the model names and a setup's default branch both pass it.
 */
export function isSafeGitRef(value: string): boolean {
  return value.length > 0 && value.length <= 255 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
    !value.includes("..") && !value.includes("//") && !value.endsWith(".") && !value.endsWith("/");
}

const positiveMs = z.number().int().positive();
const safeRef = z.string().refine(isSafeGitRef, "must be a branch name");
// a repository's folder, as an approved environment has it: /workspace/<folder> (environment-approval.ts)
const folder = z.string().refine((dir) => dir.startsWith("/workspace/") && FOLDER_PATTERN.test(dir.slice("/workspace/".length)), "must be /workspace/<folder>");

/** `value` with every member that is null left out, in objects at any depth: the vault copies a stored null as it is. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, member]) => member !== null).map(([key, member]) => [key, withoutNulls(member)]));
}

// Every member the runtime reads is typed as RepoSetupConfig and SetupStep have it (tools.ts), with claw-auth's rules
// for a profile, and checked. Any other member is dropped, unread: an extra repo's access among them, which only the
// signed list gives.
const HealthCheckSchema = z.object({
  cmd: z.string().min(1),
  successCondition: z.enum(["all-healthy", "all-up"]),
  intervalMs: positiveMs,
  timeoutMs: positiveMs,
});

const SetupStepSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("install"), packages: z.array(z.string()), cmd: z.string().optional() }),
  z.object({ type: z.literal("services"), cmd: z.string().min(1), healthCheck: HealthCheckSchema.optional(), markerPath: z.string().optional() }),
  z.object({ type: z.literal("devserver"), name: z.string().min(1), cmd: z.string().min(1), cwd: z.string().min(1), markerPath: z.string().optional() }),
  z.object({
    type: z.literal("run"),
    label: z.string().min(1),
    cmd: z.string().min(1),
    cwd: z.string().optional(),
    timeoutMs: positiveMs.optional(),
    runOnReuse: z.boolean().optional(),
  }),
]);

const VaultSetupSchema = z.preprocess(
  withoutNulls,
  z.object({
    repoUrl: z.string().min(1),
    defaultBranch: safeRef,
    cloneDepth: z.number().int().nonnegative().optional(),
    cloneTimeoutMs: positiveMs.optional(),
    workDir: folder,
    steps: z.array(SetupStepSchema),
    ports: z.record(z.string(), z.number().int().positive()).optional(),
    auxRepos: z.array(z.object({ name: z.string().min(1), url: z.string().min(1), defaultBranch: safeRef, workDir: folder })).optional(),
    skipBakedCloneWait: z.boolean().optional(),
  }),
);

/**
 * What the answer must carry beside the list. An environment: its setup, given to `keep` before the claim is made.
 * A built-in or a shared read-only sandbox: none (a built-in's setup is the runtime's own code).
 */
export type SetupUse = { setup: "none" } | { setup: "required"; keep: (setup: VaultSetup) => void };

/**
 * The vault's setup for an environment, or the problem with it. Names the member that is wrong, never its value. A bad
 * member anywhere makes the whole setup unusable: no part of it is used.
 */
export function checkVaultSetup(setup: unknown): { ok: true; setup: VaultSetup } | { ok: false; problem: string } {
  if (setup === undefined || setup === null) return { ok: false, problem: "no setup for this environment" };
  const parsed = VaultSetupSchema.safeParse(setup);
  if (parsed.success) return { ok: true, setup: parsed.data as VaultSetup };
  const where = parsed.error.issues[0]?.path.join(".");
  return { ok: false, problem: `an unusable setup for this environment${where ? ` (at ${where})` : ""}` };
}

/** The data plane's answer, `{ sealed, setup? }`. Returns the problem with `sealed`, or null when it is acceptable. Never repeats the value. */
export function checkSealedBundle(body: unknown): string | null {
  if (!isRecord(body)) return "no answer";
  const sealed = body["sealed"];
  if (typeof sealed !== "string" || sealed.length === 0) return "no sealed bundle";
  if (sealed.length > SEALED_BUNDLE_MAX_LENGTH) return "the sealed bundle is too large";
  if (!SEALED_RE.test(sealed)) return "the sealed bundle is not base64";
  return null;
}

/**
 * One entry of a signed bundle as the git gateway reads it: `{ repo, access }`, or on "rw" `{ repo, access, push }` with
 * one or more branch patterns, none twice (git-gateway sealed-bundle.ts). Null for anything else: the gateway refuses
 * such a bundle whole.
 */
function signedEntry(entry: unknown): GitScopeRepo | null {
  if (!isRecord(entry) || typeof entry["repo"] !== "string" || (entry["access"] !== "r" && entry["access"] !== "rw")) return null;
  const members = Object.keys(entry).sort().join();
  if (members === "access,repo") return { repo: entry["repo"], access: entry["access"] };
  const push = entry["push"];
  if (members !== "access,push,repo" || entry["access"] !== "rw" || !Array.isArray(push) || push.length === 0 || !push.every(isPushBranchPattern) || new Set(push).size !== push.length) return null;
  return { repo: entry["repo"], access: "rw", push: [...push] };
}

/**
 * The entries of a signed bundle, `{ repo, access }` each and `push` on an "rw" one whose branches the vault signed, read
 * without its signature: for what the agent is told it can push, never for a decision (git-gateway checks the signature
 * and decides). The bundle is signed, not encrypted. Undefined when it can't be read, or has an entry the gateway would
 * not take.
 */
export function signedEntriesOf(sealed: string): GitScopeRepo[] | undefined {
  try {
    const repos: unknown = (JSON.parse(Buffer.from(sealed, "base64").toString("utf8")) as Record<string, unknown>)["repos"];
    if (!Array.isArray(repos)) return undefined;
    const entries = repos.flatMap((entry: unknown): GitScopeRepo[] => {
      const read = signedEntry(entry);
      return read ? [read] : [];
    });
    return entries.length === repos.length ? entries : undefined;
  } catch {
    return undefined;
  }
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
 * The claim's signed bundle: the vault's signature (through the data plane) for this one claim. An environment's setup
 * goes to `use.keep`. Throws GitScopeSignerError on any failure; kata-sdk then creates no claim.
 */
export async function requestSealedBundle(seal: SealForClaim | undefined, body: SealForClaimBody, use: SetupUse): Promise<string> {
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
  const { sealed, setup } = reply as { sealed: string; setup?: unknown };
  if (use.setup === "none") {
    // the runtime's and the vault's lists of built-ins disagree: neither copy is run
    if (setup !== undefined && setup !== null) throw fail("returned a setup for a profile that takes none from the vault");
  } else {
    const checked = checkVaultSetup(setup);
    if (!checked.ok) throw fail(`returned ${checked.problem}`);
    use.keep(checked.setup);
  }
  return sealed;
}

/** The kata-sdk createSession hook that gets the signed bundle for `profile`. */
export function sealedBundleForProfile(profile: string, seal: SealForClaim | undefined, use: SetupUse): (claim: GitScopeClaim) => Promise<string> {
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
    }, use);
}
