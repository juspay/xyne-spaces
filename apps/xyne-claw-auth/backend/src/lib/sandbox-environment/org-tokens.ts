/**
 *
 * Human explanation of this file :
 *
 * which git orgs a sandbox environment's repositories belong to, and whether the git gateway has a token for each. One
 * token per org: a GitHub owner, or a Bitbucket project ("<host>/<org>"). The gateway fetches with the org's token, so
 * a request with a repository of an org that has none must bring one, whether the repository is public or private.
 *
 *   orgsOf              -> the orgs of a request's repositories
 *   orgStates           -> each org's state for the approver, and for the form
 *   orgTokenProblems    -> why a request can't be approved as it stands: a token missing, or brought for an org that
 *                          got one meanwhile
 *   neededOrgTokens     -> the orgs a new request must bring a token for
 *   savedRequest        -> a saved request's settings, and the orgs whose token came with it, apart
 *   replacement         -> the org of a request that only replaces an org's token, and the new box's hash, or null
 *   sentHashes          -> the orgs whose token came with a new request, each with its box's hash
 *
 * A token is one Claw org's, for one git org. The gateway gives a sandbox only the tokens of the Claw org its signed list
 * names, so the same git org needs a token of its own in each Claw org that uses it: one Claw org's token never says
 * another has it, and nothing here tells one org about another's.
 *
 * A git org has a token here when the vault holds the Claw org's (the data plane's list for it), or when an operator set
 * it up on the gateway by hand for this Claw org (platform.ts orgsSetUpByHand). claw-auth never sees a token: the browser encrypts it for
 * the git gateway, the only place that can open it, and its device signs the box (data-plane.ts keepPendingOrgToken);
 * the data plane keeps the box until the request is approved or rejected.
 *
 * Saved with a request: only the orgs whose token came with it and the hash of each box, as `orgTokens` beside the
 * settings; never a box. The form can't set it (the settings refuse the field). The approval names the same orgs and
 * hashes, so the admin's passkey covers them, and the data plane and the vault take no other box.
 */
import { createHash } from "node:crypto";
import { isOrgTokenBoxHash } from "xyne-claw-shared/sandbox-env/org-tokens";
import type { OrgTokenHashes } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { gatewayOrgsOf, isGatewayOrg } from "xyne-claw-shared/sandbox-env/repo-orgs";
import type { EnvironmentSettings } from "./settings.js";

/** has-token: the vault's or set up by hand · new-token: comes with this request · taken: came with this request, but
 *  another request's was approved first · missing: none, and not in this request · unknown: could not be checked */
export type OrgState = "has-token" | "new-token" | "taken" | "missing" | "unknown";

export interface OrgTokenState {
  org: string;
  state: OrgState;
}

/** The git orgs this Claw org has a token for: the vault's, and those set up by hand. Null when either can't be read. */
export type OrgsWithToken = ReadonlySet<string> | null;

/** The orgs of a request's repositories, each once, sorted. Every repository has one: settings.ts refuses one without. */
export function orgsOf(settings: { readonly repos: ReadonlyArray<Pick<EnvironmentSettings["repos"][number], "url">> }): string[] {
  return gatewayOrgsOf(settings.repos.map((repo) => repo.url));
}

export function orgStates(orgs: readonly string[], brought: readonly string[], withToken: OrgsWithToken): OrgTokenState[] {
  return orgs.map((org) => {
    if (!withToken) return { org, state: "unknown" };
    const has = withToken.has(org);
    if (brought.includes(org)) return { org, state: has ? "taken" : "new-token" };
    return { org, state: has ? "has-token" : "missing" };
  });
}

/** Why a request with these orgs can't be approved as it stands, one line per org. */
export function orgTokenProblems(states: readonly OrgTokenState[]): string[] {
  return states.flatMap(({ org, state }) => {
    if (state === "taken") return [`${org}: another request of your organization already added this org's git token. Reject this request and ask again: the new one needs no token for it`];
    if (state === "missing") return [`${org}: your organization has no git token for this org, and none came with this request. Reject it and ask again with one`];
    return [];
  });
}

/** The orgs a new request must bring a token for. */
export function neededOrgTokens(orgs: readonly string[], withToken: ReadonlySet<string>): string[] {
  return orgs.filter((org) => !withToken.has(org));
}

const asRecord = (fields: unknown): Record<string, unknown> => (fields && typeof fields === "object" && !Array.isArray(fields) ? (fields as Record<string, unknown>) : {});

/** What an approval names of a box: the SHA-256 of its text. */
export const orgTokenBoxHash = (box: string): string => createHash("sha256").update(box, "utf8").digest("hex");

/** The orgs whose token came with a new request, sorted, each with its box's hash. */
export const sentHashes = (tokens: ReadonlyArray<{ org: string; box: string }>): OrgTokenHashes =>
  Object.fromEntries(tokens.map(({ org, box }) => [org, orgTokenBoxHash(box)] as const).sort(([a], [b]) => (a < b ? -1 : 1)));

const isHashes = (value: unknown): value is OrgTokenHashes => {
  const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
  return entries.length > 0 && entries.every(([org, hash]) => isGatewayOrg(org) && isOrgTokenBoxHash(hash));
};

/** A saved request's settings as the form sent them, and the orgs whose token came with it. */
export function savedRequest(fields: unknown): { settings: unknown; orgTokens: OrgTokenHashes } {
  if (!fields || typeof fields !== "object" || Array.isArray(fields) || !Object.hasOwn(fields, "orgTokens")) return { settings: fields, orgTokens: {} };
  const { orgTokens, ...settings } = fields as Record<string, unknown>;
  // written by claw-auth only; anything else in its place stays with the settings, which refuse it by name
  if (!isHashes(orgTokens)) return { settings: fields, orgTokens: {} };
  return { settings, orgTokens };
}

/** What a request that only replaces an org's token saves. */
export const replacementFields = (org: string, boxHash: string): { replaceOrgToken: string; boxHash: string } => ({ replaceOrgToken: org, boxHash });

/** The org whose token a request replaces and the new box's hash, or null for any other request. Such a request has the org as its key. */
export function replacement(row: { key: string; fields: unknown }): { org: string; boxHash: string } | null {
  const { replaceOrgToken: org, boxHash } = asRecord(row.fields);
  return isGatewayOrg(org) && org === row.key && isOrgTokenBoxHash(boxHash) ? { org, boxHash } : null;
}
