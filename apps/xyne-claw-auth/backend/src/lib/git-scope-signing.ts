/**
 *
 * Human explanation of this file :
 *
 * parseGitScopeRequest    -> checks the runtime's request body: profile, claim name, namespace, template, end time
 * resolveGitScopeRunScope -> which workspace the run belongs to, from claw-auth's own records
 * decideGitScope          -> may this run have this profile? if yes, the profile's repos for that claim (not
 *                            signed here: the vault signs the claim's list, see below)
 *
 * Why this is required : claw-auth is the one place that knows which profiles a run may use. The runtime only
 * says "profile X, for claim Y"; claw-auth decides. It no longer signs a claim's list: the vault signs it for that
 * one claim (the data plane's sandbox/seal-for-claim), and the gateway reads it from the claim. claw-auth holds no
 * signing key for git.
 *
 * Rule used : the same profiles the runtime offers a run today: built-ins plus its own workspace's.
 */
/**
 * claw-auth decides one repo list per sandbox claim (format: xyne-claw-shared/git-scope,
 * checked as a signed one was). The runtime asks once, when it creates a claim for a
 * profile, and has the vault sign the claim's list (through the data plane).
 *
 * Which profiles a run may have a list for is the same set the runtime offers it today:
 * built-ins plus the run's workspace's own (loadEffectiveRepoConfigs). The workspace
 * comes from claw-auth's own records for the session token's user, never from the
 * request body.
 *
 * No memory: claw-auth keeps no record of what it answered, so it answers again for
 * any request that passes these rules (the same claim twice, or a claim the
 * runtime never creates). Every list it gives is still one the run could use.
 */
import { z } from "zod";
import {
  GIT_SCOPE_MAX_LIFETIME_SECONDS,
  GitScopeError,
  isSharedSandboxProfileKey,
  gitScopePayloadProblem,
  gitScopeReposForProfile,
  isSameTemplateFamily,
  templateRuleProblem,
  type GitScopeRepo,
  type RepoConfigMap,
} from "xyne-claw-shared";
import { getWorkspaceIdForUser } from "./spaces-db.js";

// Kubernetes object names: DNS-1123 subdomain (claims, templates) and label (namespaces).
const DNS_LABEL = "[a-z0-9](?:[-a-z0-9]*[a-z0-9])?";
const DNS_SUBDOMAIN_RE = new RegExp(`^${DNS_LABEL}(?:\\.${DNS_LABEL})*$`);
const DNS_LABEL_RE = new RegExp(`^${DNS_LABEL}$`);

/**
 * A profile key as one can exist: a stored row's key (lower case only, see sandbox-repo-configs.ts)
 * or a built-in profile's key from code, which may hold capitals (paymentPage). This only keeps odd
 * input out; whether the key IS a profile the run may use is decided by the lookup (404 if not).
 */
const PROFILE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// exactly the five members (strict: an extra one such as workspaceId is refused), each strictly typed
const gitScopeRequestSchema = z.strictObject({
  profile: z.string().regex(PROFILE_KEY_RE, "profile is not a profile key"),
  claimName: z.string().max(253).regex(DNS_SUBDOMAIN_RE, "claimName is not a Kubernetes object name"),
  namespace: z.string().max(63).regex(DNS_LABEL_RE, "namespace is not a Kubernetes namespace name"),
  template: z.string().max(253).regex(DNS_SUBDOMAIN_RE, "template is not a Kubernetes object name"),
  /** Unix seconds: the claim's shutdownTime. */
  endTime: z.number().int().refine(Number.isSafeInteger, "endTime must be whole unix seconds"),
});

export type GitScopeSignRequest = z.infer<typeof gitScopeRequestSchema>;

export type GitScopeParse = { ok: true; request: GitScopeSignRequest } | { ok: false; error: string };

/** The runtime's request body. `now` in unix seconds: the end time must be in the future. */
export function parseGitScopeRequest(body: unknown, now: number): GitScopeParse {
  const parsed = gitScopeRequestSchema.safeParse(body);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "invalid request body" };
  if (parsed.data.endTime <= now) return { ok: false, error: "endTime must be in the future" };
  // no list outlives the longest sandbox (token.ts refuses it too; this gives the runtime a clear 400)
  if (parsed.data.endTime - now > GIT_SCOPE_MAX_LIFETIME_SECONDS) {
    return { ok: false, error: `endTime must be at most ${GIT_SCOPE_MAX_LIFETIME_SECONDS / 3600} hours away` };
  }
  return { ok: true, request: parsed.data };
}

/** What claw-auth's records say about the run. */
export interface GitScopeRunScope {
  workspaceId: string | null;
}

export interface GitScopeSession {
  userId: string;
  agentSlug?: string | undefined;
  spacesAppId?: string | undefined;
}

/**
 * The run's workspace, from the session token's user, looked up the way start-run sets
 * agentConfig.workspaceId, so the signer and the runtime see the same profiles.
 */
export async function resolveGitScopeRunScope(session: GitScopeSession): Promise<GitScopeRunScope> {
  // the user comes from the session token claw-auth issued at run start, never from the request body.
  // same lookup start-run uses; if Spaces cannot answer, null = built-ins only
  const workspaceId = await getWorkspaceIdForUser(session.userId, "git-scope").catch(() => null);
  return { workspaceId };
}

export type GitScopeDecision =
  | { ok: true; repos: GitScopeRepo[] }
  | { ok: false; status: 400 | 403 | 404 | 500; error: string };

/**
 * The claim's list, or a refusal. `configs` must be the run workspace's effective profiles
 * (loadEffectiveRepoConfigs(workspaceId)): built-ins plus that workspace's own,
 * without disabled ones. A key missing there is refused, "sbx-git" included. The list passes
 * the same checks a signed one did (gitScopePayloadProblem); it is not signed.
 */
export function decideGitScope(input: {
  request: GitScopeSignRequest;
  run: GitScopeRunScope;
  configs: RepoConfigMap;
  now: number;
  /** What each template's disk holds: templateDiskRecord(), loaded by the caller once for the request. */
  diskRecord: RepoConfigMap;
}): GitScopeDecision {
  const { request, configs, now } = input;
  // is the profile in this run's list (built-ins + its workspace's own, without switched-off ones)?
  const config = Object.hasOwn(configs, request.profile) ? configs[request.profile] : undefined;
  if (!config) return { ok: false, status: 404, error: `sandbox profile "${request.profile}" is unknown or disabled` };
  // a shared read-only sandbox's list is only ever a profile with no workspace owner, never a workspace's own
  if (isSharedSandboxProfileKey(request.profile) && config.workspaceId) {
    return { ok: false, status: 404, error: `sandbox profile "${request.profile}" is unknown or disabled` };
  }
  // the claim's template must be the profile's template or one of its rotation copies (-a ... -f)
  if (!isSameTemplateFamily(request.template, config.template)) {
    return { ok: false, status: 400, error: `template is not the template of profile "${request.profile}"` };
  }
  // the profile's repos in standard form; a repo that cannot be read fails the profile
  let repos: string[];
  let templateProblem: string | null;
  try {
    // the list is the profile's repos and nothing else
    repos = gitScopeReposForProfile({ ...config, slug: request.profile });
    // the template rule, the same function the save check uses: the template's contents are on
    // record, and every repo on its disk is on the profile's own list
    templateProblem = templateRuleProblem(input.diskRecord, { ...config, slug: request.profile }, request.profile);
  } catch (err) {
    if (err instanceof GitScopeError) return { ok: false, status: 500, error: err.message };
    throw err;
  }
  if (templateProblem) return { ok: false, status: 403, error: templateProblem };
  const access = isSharedSandboxProfileKey(request.profile) ? ("r" as const) : ("rw" as const);
  // A shared read-only sandbox may only fetch; every other profile's repos are fetch-and-push.
  const list = repos.map((repo) => ({ repo, access }));
  // the checks a signed list had to pass: this claim, namespace, template, profile, now, end time and every repo
  const problem = gitScopePayloadProblem({ v: 1, claim: request.claimName, ns: request.namespace, tpl: request.template, profile: request.profile, iat: now, exp: request.endTime, repos: list });
  if (problem) return { ok: false, status: 500, error: `the list of profile "${request.profile}" is not valid: ${problem}` };
  return { ok: true, repos: list };
}
