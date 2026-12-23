/**
 *
 * Human explanation of this file :
 *
 * parseGitScopeRequest    -> checks the runtime's request body: profile, claim name, namespace, template, end time
 * gitScopeSigningKey      -> claw-auth's git-scope private key from its settings (null if not set)
 * resolveGitScopeRunScope -> which org and workspace the run belongs to, from claw-auth's own records
 * decideGitScope          -> may this run have this profile? if yes, sign the profile's repos for that claim
 *
 * Why this is required : claw-auth is the one place that knows which profiles a run may use and holds
 * the signing key. The runtime only says "profile X, for claim Y"; claw-auth decides and signs.
 *
 * Rule used : built-ins as the run's org has them, plus its own workspace's profiles.
 */
/**
 * claw-auth as the git-scope signer: one signed repo list per sandbox claim
 * (format: xyne-claw-shared/git-scope). The runtime asks once, when it creates a
 * claim for a profile; the git-gateway verifies with this key's public half.
 *
 * Which profiles a run may have signed: built-ins as the run's org has them (its
 * edits and switched-off ones) plus the run's workspace's own (loadEffectiveRepoConfigs).
 * The org and the workspace come from claw-auth's own records for the session token's
 * run and user, never from the request body.
 *
 * No memory: claw-auth keeps no record of what it signed, so it signs again for
 * any request that passes these rules (the same claim twice, or a claim the
 * runtime never creates). Every list it signs is still one the run could use.
 */
import { createPrivateKey, type KeyObject } from "node:crypto";
import { z } from "zod";
import {
  branchPrefix,
  GIT_SCOPE_MAX_LIFETIME_SECONDS,
  GitScopeError,
  isSharedSandboxProfileKey,
  gitScopePushEntriesForProfile,
  isSameTemplateFamily,
  signGitScope,
  templateRuleProblem,
  type GitScopeRepo,
  type RepoConfigMap,
} from "xyne-claw-shared";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { storedRunPrincipal } from "../acl/identity.js";
import { currentPrincipal } from "../acl/principal.js";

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
  /** The run's org, whose sandbox profiles apply; null = the code's built-ins only. */
  orgId: string | null;
}

export interface GitScopeSession {
  userId: string;
  sessionId?: string | undefined;
  agentSlug?: string | undefined;
  spacesAppId?: string | undefined;
}

/**
 * The run's org, and the workspace recorded when it started: the one start-run set as
 * agentConfig.workspaceId, so the signer and the runtime see the same profiles.
 */
export async function resolveGitScopeRunScope(session: GitScopeSession): Promise<GitScopeRunScope> {
  return { workspaceId: await runWorkspaceId(session), orgId: await resolveGitScopeRunOrgId(session) };
}

/** From the run's token, else (an agent the run called) from the run's row; null = built-ins only. */
async function runWorkspaceId(session: GitScopeSession): Promise<string | null> {
  const p = currentPrincipal();
  if (p?.kind === "run" && p.workspaceId) return p.workspaceId;
  const started = session.sessionId ? await storedRunPrincipal(session.sessionId, { userId: session.userId }) : undefined;
  return (started?.kind === "run" && started.workspaceId) || null;
}

/**
 * The run's org: the org its run row was started in (the agent's), else the Spaces app agent's org,
 * else the session user's org, the order routes/mcp.ts resolves a session's agent org in.
 */
async function resolveGitScopeRunOrgId(session: GitScopeSession): Promise<string | null> {
  if (session.sessionId) {
    const run = await prisma.agentRun.findUnique({ where: { sessionId: session.sessionId }, select: { orgId: true } });
    if (run) return run.orgId;
  }
  if (session.spacesAppId) {
    const agent = await prisma.agent.findUnique({ where: { spacesAppId: session.spacesAppId }, select: { orgId: true } });
    return agent?.orgId ?? null;
  }
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { orgId: true } });
  return user?.orgId ?? null;
}

/**
 * What the run's branch prefix is made from (branchPrefix): its conversation, from claw-auth's run record,
 * else its session. The runtime tells the agent the prefix of the run's conversation the same way.
 */
export async function resolveGitScopeBranchKey(session: GitScopeSession): Promise<string> {
  if (!session.sessionId) return session.userId;
  const run = await prisma.agentRun.findUnique({ where: { sessionId: session.sessionId }, select: { conversationId: true } });
  return run?.conversationId || session.sessionId;
}

export type GitScopeDecision =
  | { ok: true; token: string; repoCount: number; mayPush: boolean }
  | { ok: false; status: 400 | 403 | 404 | 500; error: string };

/**
 * Sign or refuse. `configs` must be the run's effective profiles
 * (loadEffectiveRepoConfigs(orgId, workspaceId)): its org's built-ins plus that workspace's own,
 * without disabled ones. A key missing there is refused, "sbx-git" included.
 */
export function decideGitScope(input: {
  request: GitScopeSignRequest;
  run: GitScopeRunScope;
  configs: RepoConfigMap;
  key: GitScopeSigningKey;
  now: number;
  /** What each template's disk holds: templateDiskRecord(orgId), loaded by the caller once for the request. */
  diskRecord: RepoConfigMap;
  /** resolveGitScopeBranchKey: a repo the profile names no branches for may be pushed under branchPrefix(it) only. */
  branchKey: string;
  /** The profile the run may push with, from its token (git-write-permission.ts); any other profile's list only fetches. */
  pushProfile: string | undefined;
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
  let repos: GitScopeRepo[];
  let templateProblem: string | null;
  try {
    // the list is the profile's repos and nothing else
    repos = gitScopePushEntriesForProfile({ ...config, slug: request.profile }, [`${branchPrefix(input.branchKey)}*`]);
    // the template rule, the same function the save check uses: the template's contents are on
    // record, and every repo on its disk is on the profile's own list
    templateProblem = templateRuleProblem(input.diskRecord, { ...config, slug: request.profile }, request.profile);
  } catch (err) {
    if (err instanceof GitScopeError) return { ok: false, status: 500, error: err.message };
    throw err;
  }
  if (templateProblem) return { ok: false, status: 403, error: templateProblem };
  const mayPush = request.profile === input.pushProfile && !isSharedSandboxProfileKey(request.profile);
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
      // The run's push profile is fetch-and-push, the push only to the branches the profile names (none named:
      // this conversation's claw/<tag>/* only). Any other list, a shared read-only sandbox's included, only fetches.
      repos: mayPush ? repos : repos.map(({ repo }) => ({ repo, access: "r" as const })),
    },
    key.privateKeyPem,
    key.kid,
  );
  return { ok: true, token, repoCount: repos.length, mayPush };
}
