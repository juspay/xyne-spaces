import { GITHUB_HOST } from "xyne-claw-shared/sandbox-env/org-tokens";
import { providerFetch } from "../safe-fetch.js";
import type { RepoVisibility } from "./settings.js";

/**
 * Which github.com repositories anybody may read: GitHub is asked with no login, with the headers the skill import
 * uses (skill-import.ts). A builder clones those, and only those, with no login (generate.ts). Nothing here holds or
 * sends a key or a token, so the answer can only ever be what GitHub shows to everybody.
 *
 * The call goes through claw-auth's egress proxy like the WhatsApp calls (providerFetch, boot/egress-proxy.ts): where a
 * deployment lets claw-auth out only through that proxy, a call on a connection of its own (safeFetch) gets no answer.
 * https only, to api.github.com only.
 *
 *   200, the same repository, not private -> "public"
 *   404, a redirect, or another repository (renamed or moved) -> "private": GitHub shows nobody without a login a
 *        private repository, and says 404 for it as for one that is not there
 *   anything else (a limit reached, an answer that is not JSON, no answer) -> "unknown"
 */
const GITHUB_HEADERS = { Accept: "application/vnd.github+json", "User-Agent": "xyne-spaces" };
const GITHUB_API_HOSTS = ["api.github.com"];
/** How long GitHub has to answer before it counts as no answer: as long as safeFetch gave it before. */
const ANSWER_WITHIN_MS = 15_000;

/** Asks with no login, one call per repository. `repos`: places on the signed list (host/path); only github.com ones are asked about. */
export async function githubVisibility(repos: readonly string[], fetchOf: typeof providerFetch = providerFetch): Promise<RepoVisibility> {
  const asked = [...new Set(repos.filter((repo) => repo.startsWith(`${GITHUB_HOST}/`) && repo.split("/").length === 3))];
  const answers = await Promise.all(
    asked.map(async (repo): Promise<[string, "public" | "private" | "unknown"]> => {
      const path = repo.slice(GITHUB_HOST.length + 1);
      try {
        // a redirect is a renamed repository: not followed, so it is not taken for the one on the list
        const res = await fetchOf(`https://api.github.com/repos/${path}`, GITHUB_API_HOSTS, {
          headers: GITHUB_HEADERS,
          redirect: "manual",
          signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
        });
        if (res.status !== 200) {
          // its body is not read: let go of it, so the connection is not held for it
          await res.body?.cancel().catch(() => undefined);
          return [repo, res.status === 404 || (res.status >= 300 && res.status < 400) ? "private" : "unknown"];
        }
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
