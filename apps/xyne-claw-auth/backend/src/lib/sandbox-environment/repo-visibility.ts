import { GITHUB_HOST } from "xyne-claw-shared/sandbox-env/org-tokens";
import { safeFetch } from "../safe-fetch.js";
import type { RepoVisibility } from "./settings.js";

/**
 * Which github.com repositories anybody may read: GitHub is asked with no login, as the skill import asks it
 * (skill-import.ts). A builder clones those, and only those, with no login (generate.ts). Nothing here holds or sends a
 * key or a token, so the answer can only ever be what GitHub shows to everybody.
 *
 *   200, the same repository, not private -> "public"
 *   404, or another repository (renamed or moved) -> "private": GitHub shows nobody without a login a private
 *        repository, and says 404 for it as for one that is not there
 *   anything else (a limit reached, no answer) -> "unknown"
 */
const GITHUB_HEADERS = { Accept: "application/vnd.github+json", "User-Agent": "xyne-spaces" };

/** Asks with no login, one call per repository. `repos`: places on the signed list (host/path); only github.com ones are asked about. */
export async function githubVisibility(repos: readonly string[], fetchOf: typeof safeFetch = safeFetch): Promise<RepoVisibility> {
  const asked = [...new Set(repos.filter((repo) => repo.startsWith(`${GITHUB_HOST}/`) && repo.split("/").length === 3))];
  const answers = await Promise.all(
    asked.map(async (repo): Promise<[string, "public" | "private" | "unknown"]> => {
      const path = repo.slice(GITHUB_HOST.length + 1);
      try {
        // a redirect is a renamed repository: not followed, so it is not taken for the one on the list
        const res = await fetchOf(`https://api.github.com/repos/${path}`, { headers: GITHUB_HEADERS }, { maxRedirects: 0 });
        if (res.status === 404 || (res.status >= 300 && res.status < 400)) return [repo, "private"];
        if (res.status !== 200) return [repo, "unknown"];
        const body = (await res.json()) as { full_name?: unknown; private?: unknown };
        const same = typeof body.full_name === "string" && body.full_name.toLowerCase() === path;
        return [repo, same && body.private === false ? "public" : "private"];
      } catch {
        return [repo, "unknown"];
      }
    }),
  );
  return new Map(answers);
}
