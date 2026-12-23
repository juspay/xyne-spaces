/**
 *
 * Human explanation of this file :
 *
 * the admin passkey actions of sandbox environments, and the target each one names, in ONE place: the dashboard
 * asks the admin's passkey for exactly this action on exactly this target, and the data plane, which checks it in the
 * call that acts (plane/sandbox.rs), builds exactly the same. A passkey for anything else does not verify.
 *
 *   sandbox-env-approve   on <requestId>:<sha256 of the canonical approval>   approval = { settings, config, files,
 *                                                                           requestedBy } (sandbox_settings.rs)
 *   sandbox-env-download  on <requestId>
 *   sandbox-env-reject    on <requestId>          a request rejected, or withdrawn by the person who asked: what the data
 *                                                 plane keeps for it (what was asked for, its git org tokens) dropped
 *   sandbox-org-token-replace  on <requestId>:<org>:<box hash>   a replace request approved: the org's new token takes
 *                                                    the old one's place ("<org>" is "<host>/<org>", repo-orgs.ts)
 *   sandbox-org-token-copy     on <org>               "copy for gateway": the org's token, encrypted for the git gateway
 *   sandbox-org-tokens-list    on <claw org>          which git orgs the Claw org has a token for (names only), read once:
 *                                                    each read of the list takes its own passkey, sent in the
 *                                                    x-claw-org-tokens-passkey header (SANDBOX_ORG_TOKENS_PASSKEY_HEADER),
 *                                                    so that a request can carry it beside another action's
 *   sandbox-profile-edit  on <requestId>:<sha256 of the canonical edit>   edit = { key, baseHash, config, requestedBy,
 *                                                                        orgTokens } (profile_edit.rs): a change of
 *                                                                        an existing profile
 *   sandbox-profile-enable  on <key>                  a profile turned on
 *   sandbox-profile-disable on <key>                  a profile turned off
 *   sandbox-profile-reset   on <key>                  a built-in profile back to its version in code
 *
 * An org's token is named by the hash of its box (org-tokens.ts), so what an admin approves is the very token that the
 * vault keeps, though nobody but the git gateway can read it.
 *
 * Browser-safe: no Node imports (sha256Hex is Web Crypto). Not in git-scope/: the git gateway's image copies that
 * folder alone (with repo-url.ts and template-rotation.ts), and this file needs mcp/canonical-json.
 *
 * Rule used : canonical JSON (keys sorted, no spaces; mcp/canonical-json), SHA-256 as lower-case hex.
 */
import { canonicalJson, sha256Hex } from "../mcp/canonical-json.js";

export const SANDBOX_ENV_APPROVE_ACTION = "sandbox-env-approve";
export const SANDBOX_ENV_DOWNLOAD_ACTION = "sandbox-env-download";
export const SANDBOX_ENV_REJECT_ACTION = "sandbox-env-reject";
export const SANDBOX_ORG_TOKEN_REPLACE_ACTION = "sandbox-org-token-replace";
export const SANDBOX_ORG_TOKEN_COPY_ACTION = "sandbox-org-token-copy";
export const SANDBOX_ORG_TOKENS_LIST_ACTION = "sandbox-org-tokens-list";
/** The header a request carries the passkey for sandbox-org-tokens-list in; any other action's goes in x-claw-admin-passkey. */
export const SANDBOX_ORG_TOKENS_PASSKEY_HEADER = "x-claw-org-tokens-passkey";
export const SANDBOX_PROFILE_EDIT_ACTION = "sandbox-profile-edit";
export const SANDBOX_PROFILE_ENABLE_ACTION = "sandbox-profile-enable";
export const SANDBOX_PROFILE_DISABLE_ACTION = "sandbox-profile-disable";
export const SANDBOX_PROFILE_RESET_ACTION = "sandbox-profile-reset";

export type SandboxEnvPasskeyAction =
  | typeof SANDBOX_ENV_APPROVE_ACTION
  | typeof SANDBOX_ENV_DOWNLOAD_ACTION
  | typeof SANDBOX_ENV_REJECT_ACTION
  | typeof SANDBOX_ORG_TOKEN_REPLACE_ACTION
  | typeof SANDBOX_ORG_TOKEN_COPY_ACTION
  | typeof SANDBOX_ORG_TOKENS_LIST_ACTION
  | typeof SANDBOX_PROFILE_EDIT_ACTION
  | typeof SANDBOX_PROFILE_ENABLE_ACTION
  | typeof SANDBOX_PROFILE_DISABLE_ACTION
  | typeof SANDBOX_PROFILE_RESET_ACTION;

/** What a sandbox may do with a repository: fetch only ("r", read only) or fetch and push ("rw", read and write). */
export const SANDBOX_REPO_ACCESS = ["r", "rw"] as const;

/**
 * One repository of an environment's list: fetch only ("r") or fetch and push ("rw"). `push`, on an "rw" one only:
 * the branches its sandboxes may push there, as the request names them (git-scope/push-branches.ts pushListProblems);
 * left out when it names none, which means claw/*. The vault signs it on the repo's list entry.
 */
export interface SandboxEnvApprovalRepo {
  repo: string;
  access: (typeof SANDBOX_REPO_ACCESS)[number];
  push?: string[];
}

/** What an environment's sandboxes reach besides git: the package sites the cluster lets a workspace reach, or no site. */
export const SANDBOX_NETWORKS = ["package-sites", "none"] as const;

/** Git org tokens as an approval names them: each org ("<host>/<org>") and the hash of its token's box. */
export type OrgTokenHashes = Record<string, string>;

/** The settings of an approval, exactly the data plane's `Settings` (any other member is refused there). */
export interface SandboxEnvApprovalSettings {
  environment: string;
  workspaceId: string;
  requestId: string;
  repos: SandboxEnvApprovalRepo[];
  network: (typeof SANDBOX_NETWORKS)[number];
  /** The orgs whose first git token comes with this request; left out when none. */
  orgTokens?: OrgTokenHashes;
}

/** What an admin's passkey approves, exactly the data plane's `Approval`. */
export interface SandboxEnvApproval {
  settings: SandboxEnvApprovalSettings;
  /** The profile its runs read. */
  config: Record<string, unknown>;
  /** The generated files, path → text. */
  files: Record<string, string>;
  /** Who asked for it (never the approver). */
  requestedBy: string;
}

const someTokens = (orgTokens: OrgTokenHashes | undefined): { orgTokens?: OrgTokenHashes } => (orgTokens && Object.keys(orgTokens).length > 0 ? { orgTokens } : {});

/** sandbox-env-approve's target from the request's id and the approval's digest. */
export function sandboxEnvApproveTargetOf(requestId: string, approvalSha256Hex: string): string {
  return `${requestId}:${approvalSha256Hex}`;
}

/**
 * The approval as the data plane hashes it: an empty `orgTokens` is left out there (serde skip_serializing_if), so it
 * is left out here too; everything else as given.
 */
export function canonicalApproval(approval: SandboxEnvApproval): string {
  const { orgTokens, ...settings } = approval.settings;
  return canonicalJson({ ...approval, settings: { ...settings, ...someTokens(orgTokens) } });
}

/** sandbox-env-approve's target for an approval (its settings name their request's id). */
export async function sandboxEnvApproveTarget(approval: SandboxEnvApproval): Promise<string> {
  return sandboxEnvApproveTargetOf(approval.settings.requestId, await sha256Hex(canonicalApproval(approval)));
}

/** sandbox-env-download's target: the approved request's id. */
export function sandboxEnvDownloadTarget(requestId: string): string {
  return requestId;
}

/** sandbox-env-reject's target: the id of the request rejected or withdrawn. */
export function sandboxEnvRejectTarget(requestId: string): string {
  return requestId;
}

/** sandbox-org-token-replace's target: the replace request, the org it names, and the hash of the new token's box. */
export function sandboxOrgTokenReplaceTarget(requestId: string, org: string, boxHash: string): string {
  return `${requestId}:${org}:${boxHash}`;
}

/** sandbox-org-token-copy's target: the org. */
export function sandboxOrgTokenCopyTarget(org: string): string {
  return org;
}

/** sandbox-org-tokens-list's target: the Claw org whose list is read (the signed-in admin's). */
export function sandboxOrgTokensListTarget(clawOrg: string): string {
  return clawOrg;
}

/** What an admin's passkey approves for a change of an existing profile, exactly the data plane's `ProfileEdit`. */
export interface SandboxProfileEdit {
  key: string;
  /** SHA-256 of the canonical JSON of the stored config the change was made from (sandboxProfileConfigHash). */
  baseHash: string;
  /** The whole config as it is to be. */
  config: Record<string, unknown>;
  /** Who asked for it (never the approver). */
  requestedBy: string;
  /** The orgs of added repositories whose first git token comes with this change. */
  orgTokens?: OrgTokenHashes;
}

/** What a change of a profile is, without who asks for it: an empty `orgTokens` is left out; everything else as given. */
export function profileEditMembers({ key, baseHash, config, orgTokens }: Omit<SandboxProfileEdit, "requestedBy">): Omit<SandboxProfileEdit, "requestedBy"> {
  return { key, baseHash, config, ...someTokens(orgTokens) };
}

/** The edit as the data plane hashes it. */
export function canonicalProfileEdit(edit: SandboxProfileEdit): string {
  return canonicalJson({ ...profileEditMembers(edit), requestedBy: edit.requestedBy });
}

/** sandbox-profile-edit's target: the request's id and the digest of the whole edit. */
export async function sandboxProfileEditTarget(requestId: string, edit: SandboxProfileEdit): Promise<string> {
  return `${requestId}:${await sha256Hex(canonicalProfileEdit(edit))}`;
}

/** What `baseHash` is of a stored config. */
export function sandboxProfileConfigHash(config: unknown): Promise<string> {
  return sha256Hex(canonicalJson(config));
}
