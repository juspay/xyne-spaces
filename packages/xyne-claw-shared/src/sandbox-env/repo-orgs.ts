/**
 *
 * Human explanation of this file :
 *
 * the git org a repository belongs to, as the git gateway's org tokens name it: one token per GitHub owner or
 * Bitbucket project. An org is written `<host>/<org>`, the first two parts of a repository's canonical address:
 *
 *   github.com/acme-corp/web     -> github.com/acme-corp       (a GitHub owner)
 *   git.example.net/proj/web     -> git.example.net/proj       (a Bitbucket project key)
 *   git.example.net/~someone/web -> none: a personal space has no project, so no token can be made for it
 *
 * isGatewayOrg     -> is this string an org written that way?
 * gatewayOrgOfRepo -> the org of a canonical repository address, or null when it has none
 * gatewayOrgsOf    -> the orgs of some clone addresses, each once, sorted: claw-auth asks a token for them, and the
 *                     approval screen shows them, both from here
 *
 * Rule used : the same as the vault's (claw-encryption org_tokens.rs parse and of_repo), so an org accepted here is
 * one it accepts. Which hosts the gateway serves is the caller's check.
 */
import { gitScopeReposForProfile, isCanonicalGitScopeHost } from "../git-scope/repos.js";
import { GITHUB_HOST } from "./org-tokens.js";

/** A GitHub owner, lower case: letters and digits, single hyphens inside, at most 39. */
const GITHUB_OWNER_RE = /^(?=.{1,39}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A Bitbucket project key, lower case: a letter, then letters, digits and underscores, at most 128. */
const BITBUCKET_PROJECT_RE = /^[a-z][a-z0-9_]{0,127}$/;

/** `<host>/<org>`: a canonical host and, for github.com, a GitHub owner; for any other host, a Bitbucket project key. */
export function isGatewayOrg(org: unknown): org is string {
  if (typeof org !== "string") return false;
  const slash = org.indexOf("/");
  if (slash < 0) return false;
  const host = org.slice(0, slash);
  if (!isCanonicalGitScopeHost(host)) return false;
  return (host === GITHUB_HOST ? GITHUB_OWNER_RE : BITBUCKET_PROJECT_RE).test(org.slice(slash + 1));
}

/** The org of a canonical repository address (`host/org/repo`), or null when it has none. */
export function gatewayOrgOfRepo(repo: string): string | null {
  const parts = repo.split("/");
  if (parts.length < 3) return null;
  const org = `${parts[0]}/${parts[1]}`;
  return isGatewayOrg(org) ? org : null;
}

/** Throws GitScopeError for an address that is no repository's; one whose repository has no org is left out. */
export function gatewayOrgsOf(urls: readonly string[]): string[] {
  return [...new Set(urls.flatMap((url) => gitScopeReposForProfile({ repoUrl: url }).flatMap((repo) => gatewayOrgOfRepo(repo) ?? [])))].sort();
}
