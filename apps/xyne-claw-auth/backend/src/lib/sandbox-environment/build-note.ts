/**
 *
 * Human explanation of this file :
 *
 * signEnvironmentBuildNote -> signs the note a generated environment's builder Job carries: this Job may fetch these repos
 * previewBuildNoteKey      -> a throwaway key for the note in a PREVIEW of a request's files; no gateway trusts it
 * buildNoteOf              -> reads the note out of a builder file's text (no signature check), or says why it cannot
 * BUILD_NOTE_ANNOTATION    -> where the note sits on the Job; git-gateway reads it from there
 *
 * Why this is required : a builder fills an environment's disk before any sandbox exists, so it has
 * no claim and no signed repo list. Before this note it held a git key. Now it fetches through
 * git-gateway like a sandbox does: the gateway finds the Job that owns the calling pod and accepts
 * the note on it only when it names that Job. A note can only ever mean "fetch these repos".
 *
 * The key is the one claw-auth signs the sandboxes' lists with (gitScopeSigningKey in
 * ../git-scope-signing.ts), so notes and lists move to the vault together. The note's format and
 * its checks are in xyne-claw-shared (git-scope/build-note.ts).
 */
import { generateKeyPairSync } from "node:crypto";
import { parse } from "yaml";
import { readUnverifiedGitBuildNote, signGitBuildNote, type GitBuildNotePayload } from "xyne-claw-shared";
import type { GitScopeSigningKey } from "../git-scope-signing.js";

/** The annotation on a generated builder Job that holds its signed build note (git-gateway: GIT_BUILD_NOTE_ANNOTATION). */
export const BUILD_NOTE_ANNOTATION = "xyne.ai/git-build-note";

/** The key id of a preview note. No gateway holds a key under this id, so such a note opens nothing. */
export const PREVIEW_BUILD_NOTE_KID = "preview-not-signed";

/**
 * The build note for a generated environment's builder Job: that Job, in that namespace, may fetch
 * these repositories through the git gateway for `days` days, and do nothing else.
 *
 * Called only by the request code (requests.ts), which takes the job, the namespace and the repos
 * from a saved request, never from a caller.
 */
export function signEnvironmentBuildNote(input: {
  environment: string;
  job: string;
  namespace: string;
  repos: readonly string[];
  /** Unix seconds. */
  now: number;
  days: number;
  key: GitScopeSigningKey;
}): string {
  return signGitBuildNote(
    {
      v: 1,
      job: input.job,
      ns: input.namespace,
      env: input.environment,
      iat: input.now,
      exp: input.now + input.days * 86_400,
      repos: [...input.repos],
    },
    input.key.privateKeyPem,
    input.key.kid,
  );
}

let previewKey: GitScopeSigningKey | null = null;

/**
 * A key made in memory when first asked for and never stored or published. The note in a preview of
 * a request that is not approved is signed with it, so the preview shows the file as it will be,
 * while every gateway refuses the note in it ("unknown-key"). The real key signs only at approval
 * (and renewal of an approved one), so nothing is ever signed for settings no one has approved.
 */
export function previewBuildNoteKey(): GitScopeSigningKey {
  if (!previewKey) {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    previewKey = { privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), kid: PREVIEW_BUILD_NOTE_KID };
  }
  return previewKey;
}

export type BuildNoteRead =
  | { ok: true; token: string; kid: string; payload: GitBuildNotePayload }
  | { ok: false; problem: string };

/**
 * The note in a builder file's text, read WITHOUT checking its signature (only a gateway with the
 * public key can do that). For claw-auth's own checks on a file it wrote: which Job, which repos,
 * until when.
 */
export function buildNoteOf(builderFileText: string): BuildNoteRead {
  let job: unknown;
  try {
    job = parse(builderFileText);
  } catch {
    return { ok: false, problem: "the builder file is not YAML" };
  }
  const metadata = job && typeof job === "object" ? (job as { metadata?: { annotations?: Record<string, unknown> } }).metadata : undefined;
  const token = metadata?.annotations?.[BUILD_NOTE_ANNOTATION];
  if (typeof token !== "string") return { ok: false, problem: "the builder Job carries no build note" };
  const read = readUnverifiedGitBuildNote(token);
  return read.ok ? { ok: true, token, kid: read.kid, payload: read.payload } : { ok: false, problem: read.problem };
}
