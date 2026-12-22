import { describe, expect, it } from "vitest";
import type { safeFetch } from "../safe-fetch.js";
import { githubVisibility } from "./repo-visibility.js";

type Asked = { url: string; headers: Record<string, string>; maxRedirects: number | undefined };

/** GitHub as anybody sees it with no login: an answer for each path, and what it was asked. */
function standInGitHub(answers: Record<string, () => Response>): { fetchOf: typeof safeFetch; asked: Asked[] } {
  const asked: Asked[] = [];
  const fetchOf = (async (url: string, init?: RequestInit, options?: { maxRedirects?: number }) => {
    asked.push({ url, headers: { ...(init?.headers as Record<string, string>) }, maxRedirects: options?.maxRedirects });
    const answer = answers[new URL(url).pathname];
    if (!answer) throw new Error("TEST-ONLY: no answer");
    return answer();
  }) as unknown as typeof safeFetch;
  return { fetchOf, asked };
}
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("whether GitHub shows a repository to somebody who is not signed in", () => {
  it("public only for the same repository, not private; private for a 404, a redirect or another repository; unknown otherwise", async () => {
    const { fetchOf, asked } = standInGitHub({
      "/repos/acme/open": () => json(200, { full_name: "Acme/Open", private: false }),
      "/repos/acme/closed": () => json(404, { message: "Not Found" }),
      "/repos/acme/renamed": () => new Response(null, { status: 301, headers: { location: "https://api.github.com/repositories/1" } }),
      "/repos/acme/other": () => json(200, { full_name: "acme/someone-else", private: false }),
      "/repos/acme/flagged": () => json(200, { full_name: "acme/flagged", private: true }),
      "/repos/acme/limited": () => json(403, { message: "API rate limit exceeded" }),
      "/repos/acme/odd": () => new Response("not json", { status: 200 }),
    });
    const repos = ["open", "closed", "renamed", "other", "flagged", "limited", "odd", "silent"].map((name) => `github.com/acme/${name}`);
    const seen = await githubVisibility([...repos, "git.example.net/acme/web", "github.com/acme/open"], fetchOf);
    expect(Object.fromEntries(seen)).toEqual({
      "github.com/acme/open": "public",
      "github.com/acme/closed": "private",
      "github.com/acme/renamed": "private",
      "github.com/acme/other": "private",
      "github.com/acme/flagged": "private",
      "github.com/acme/limited": "unknown",
      "github.com/acme/odd": "unknown",
      "github.com/acme/silent": "unknown",
    });
    // once per repository, github.com ones only, with no login, and no redirect followed
    expect(asked.map((call) => call.url)).toEqual(repos.map((repo) => `https://api.github.com/repos/${repo.slice("github.com/".length)}`));
    for (const call of asked) {
      expect(Object.keys(call.headers).map((name) => name.toLowerCase()).sort()).toEqual(["accept", "user-agent"]);
      expect(call.maxRedirects).toBe(0);
    }
  });

  it("asks nothing when no repository is on github.com", async () => {
    const { fetchOf, asked } = standInGitHub({});
    expect(await githubVisibility(["git.example.net/acme/web"], fetchOf)).toEqual(new Map());
    expect(asked).toEqual([]);
  });
});
