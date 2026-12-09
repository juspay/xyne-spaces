/**
 *
 * Human explanation of this file :
 *
 * parseGitScopeRequest    -> checks the runtime's request body: profile, claim name, namespace, template, end time
 * gitScopeSigningKey      -> claw-auth's git-scope private key from its settings (null if not set)
 * resolveGitScopeRunScope -> which workspace the run belongs to, from claw-auth's own records
 * decideGitScope          -> may this run have this profile? if yes, sign the profile's repos for that claim
 *
 * Why this is required : claw-auth is the one place that knows which profiles a run may use and holds
 * the signing key. The runtime only says "profile X, for claim Y"; claw-auth decides and signs.
 *
 * Rule used : the same profiles the runtime offers a run today: built-ins plus its own workspace's.
 */
/**
 * claw-auth as the git-scope signer: one signed repo list per sandbox claim
 * (format: xyne-claw-shared/git-scope). The runtime asks once, when it creates a
 * claim for a profile; the git-gateway verifies with this key's public half.
 *
 * Which profiles a run may have signed is the same set the runtime offers it today:
 * built-ins plus the run's workspace's own (loadEffectiveRepoConfigs). The workspace
 * comes from claw-auth's own records for the session token's user, never from the
 * request body.
 *
 * No memory: claw-auth keeps no record of what it signed, so it signs again for
 * any request that passes these rules (the same claim twice, or a claim the
 * runtime never creates). Every list it signs is still one the run could use.
 */
import { createPrivateKey, type KeyObject } from "node:crypto";
import {
  GitScopeError,
  isSharedSandboxProfileKey,
  gitScopeReposForProfile,
  isSameTemplateFamily,
  signGitScope,
  templateRuleProblem,
  type RepoConfigMap,
} from "xyne-claw-shared";
import { CONFIG } from "../config.js";
import { getWorkspaceIdForUser } from "./spaces-db.js";


export interface GitScopeSignRequest {
  profile: string;
  claimName: string;
  namespace: string;
  template: string;
  /** Unix seconds: the claim's shutdownTime. */
  endTime: number;
}

const BODY_KEYS = ["profile", "claimName", "namespace", "template", "endTime"] as const;
// Kubernetes object names: DNS-1123 subdomain (claims, templates) and label (namespaces).
const DNS_LABEL = "[a-z0-9](?:[-a-z0-9]*[a-z0-9])?";
const DNS_SUBDOMAIN_RE = new RegExp(`^${DNS_LABEL}(?:\\.${DNS_LABEL})*$`);
const DNS_LABEL_RE = new RegExp(`^${DNS_LABEL}$`);

const isSubdomain = (v: unknown): v is string => typeof v === "string" && v.length <= 253 && DNS_SUBDOMAIN_RE.test(v);
const isLabel = (v: unknown): v is string => typeof v === "string" && v.length <= 63 && DNS_LABEL_RE.test(v);

/**
 * A profile key as one can exist: a stored row's key (lower case only, see sandbox-repo-configs.ts)
 * or a built-in profile's key from code, which may hold capitals (paymentPage). This only keeps odd
 * input out; whether the key IS a profile the run may use is decided by the lookup (404 if not).
 */
const PROFILE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type GitScopeParse = { ok: true; request: GitScopeSignRequest } | { ok: false; error: string };

/** Exactly the five members, each strictly typed. `now` in unix seconds. */
export function parseGitScopeRequest(body: unknown, now: number): GitScopeParse {
  const bad = (error: string): GitScopeParse => ({ ok: false, error });
  // must be a JSON object with exactly the five fields
  if (body === null || typeof body !== "object" || Array.isArray(body)) return bad("body must be a JSON object");
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== BODY_KEYS.length || !BODY_KEYS.every((k) => Object.hasOwn(record, k))) {
    return bad(`body must have exactly the members ${BODY_KEYS.join(", ")}`);
  }
  const { profile, claimName, namespace, template, endTime } = record;
  // each field valid: a profile key, Kubernetes names for claim / namespace / template
  if (typeof profile !== "string" || !PROFILE_KEY_RE.test(profile)) return bad("profile is not a profile key");
  if (!isSubdomain(claimName)) return bad("claimName is not a Kubernetes object name");
  if (!isLabel(namespace)) return bad("namespace is not a Kubernetes namespace name");
  if (!isSubdomain(template)) return bad("template is not a Kubernetes object name");
  // end time = the claim's shutdown time, in whole seconds, and in the future
  if (typeof endTime !== "number" || !Number.isSafeInteger(endTime)) return bad("endTime must be whole unix seconds");
  if (endTime <= now) return bad("endTime must be in the future");
  return { ok: true, request: { profile, claimName, namespace, template, endTime } };
}

export interface GitScopeSigningKey {
  privateKeyPem: string;
  kid: string;
}

let keyCache: { pem: string; key: KeyObject | null } | null = null;

/** The configured key when both it and its kid are set and it is an EC P-256 private key; else null. */
export function gitScopeSigningKey(): GitScopeSigningKey | null {
  const pem = CONFIG.clawGitScopePrivateKey ?? "";
  const kid = CONFIG.clawGitScopeKeyId ?? "";
  // both settings must be set (CLAW_GIT_SCOPE_PRIVATE_KEY, CLAW_GIT_SCOPE_KEY_ID)
  if (!pem || !kid || kid.length > 256) return null;
  // read the key once and keep it; it must be an EC P-256 private key
  if (!keyCache || keyCache.pem !== pem) {
    let key: KeyObject | null = null;
    try {
      const parsed = createPrivateKey(pem);
      if (parsed.asymmetricKeyType === "ec" && parsed.asymmetricKeyDetails?.namedCurve === "prime256v1") key = parsed;
    } catch {
      key = null;
    }
    keyCache = { pem, key };
  }
  return keyCache.key ? { privateKeyPem: pem, kid } : null;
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
  | { ok: true; token: string; repoCount: number }
  | { ok: false; status: 400 | 403 | 404 | 500; error: string };

/**
 * Sign or refuse. `configs` must be the run workspace's effective profiles
 * (loadEffectiveRepoConfigs(workspaceId)): built-ins plus that workspace's own,
 * without disabled ones. A key missing there is refused, "sbx-git" included.
 */
export function decideGitScope(input: {
  request: GitScopeSignRequest;
  run: GitScopeRunScope;
  configs: RepoConfigMap;
  key: GitScopeSigningKey;
  now: number;
  /** What each template's disk holds: templateDiskRecord(), loaded by the caller once for the request. */
  diskRecord: RepoConfigMap;
}): GitScopeDecision {
  const { request, configs, key, now } = input;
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
  // sign: this claim, namespace, template, profile, now, end time, and every repo with that access
  const token = signGitScope(
    {
      v: 1,
      claim: request.claimName,
      ns: request.namespace,
      tpl: request.template,
      profile: request.profile,
      iat: now,
      exp: request.endTime,
      // A shared read-only sandbox may only fetch; every other profile's repos are fetch-and-push.
      repos: repos.map((repo) => ({ repo, access })),
    },
    key.privateKeyPem,
    key.kid,
  );
  return { ok: true, token, repoCount: repos.length };
}
