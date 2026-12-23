import { afterEach, describe, expect, it, vi } from "vitest";
import type { providerFetch } from "../safe-fetch.js";
import { githubVisibility } from "./repo-visibility.js";

type Asked = { url: string; hosts: readonly string[]; headers: Record<string, string>; redirect: RequestInit["redirect"] };

/** GitHub as anybody sees it with no login: an answer for each path, and what it was asked. */
function standInGitHub(answers: Record<string, () => Response>): { fetchOf: typeof providerFetch; asked: Asked[] } {
  const asked: Asked[] = [];
  const fetchOf = (async (url: string, hosts: readonly string[], init?: RequestInit) => {
    asked.push({ url, hosts, headers: { ...(init?.headers as Record<string, string>) }, redirect: init?.redirect });
    const answer = answers[new URL(url).pathname];
    if (!answer) throw new Error("TEST-ONLY: no answer");
    return answer();
  }) as typeof providerFetch;
  return { fetchOf, asked };
}
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("whether GitHub shows a repository to somebody who is not signed in", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("public only for the same repository, not private; private for a 404, a redirect or another repository; unknown otherwise", async () => {
    const { fetchOf, asked } = standInGitHub({
      "/repos/acme/open": () => json(200, { full_name: "Acme/Open", private: false }),
      "/repos/acme/closed": () => json(404, { message: "Not Found" }),
      "/repos/acme/renamed": () => new Response(null, { status: 301, headers: { location: "https://api.github.com/repositories/1" } }),
      "/repos/acme/other": () => json(200, { full_name: "acme/someone-else", private: false }),
      "/repos/acme/flagged": () => json(200, { full_name: "acme/flagged", private: true }),
      "/repos/acme/limited": () => json(403, { message: "API rate limit exceeded" }),
      "/repos/acme/busy": () => json(429, { message: "Too Many Requests" }),
      "/repos/acme/odd": () => new Response("not json", { status: 200 }),
    });
    const repos = ["open", "closed", "renamed", "other", "flagged", "limited", "busy", "odd", "silent"].map((name) => `github.com/acme/${name}`);
    const seen = await githubVisibility([...repos, "git.example.net/acme/web", "github.com/acme/open"], fetchOf);
    expect(Object.fromEntries(seen)).toEqual({
      "github.com/acme/open": "public",
      "github.com/acme/closed": "private",
      "github.com/acme/renamed": "private",
      "github.com/acme/other": "private",
      "github.com/acme/flagged": "private",
      "github.com/acme/limited": "unknown",
      "github.com/acme/busy": "unknown",
      "github.com/acme/odd": "unknown",
      "github.com/acme/silent": "unknown",
    });
    // once per repository, github.com ones only, on api.github.com only, with no login, and no redirect followed
    expect(asked.map((call) => call.url)).toEqual(repos.map((repo) => `https://api.github.com/repos/${repo.slice("github.com/".length)}`));
    for (const call of asked) {
      expect(call.hosts).toEqual(["api.github.com"]);
      expect(Object.keys(call.headers).map((name) => name.toLowerCase()).sort()).toEqual(["accept", "user-agent"]);
      expect(call.redirect).toBe("manual");
    }
  });

  it("lets go of the body of every answer it does not read, so no connection is held for it", async () => {
    const cancelled: string[] = [];
    /** An answer whose body says when it is let go of. */
    const answer = (name: string, status: number, headers: Record<string, string> = {}) => () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(new TextEncoder().encode('{"message":"TEST-ONLY"}')),
          cancel: () => void cancelled.push(name),
        }),
        { status, headers },
      );
    const { fetchOf } = standInGitHub({
      "/repos/acme/closed": answer("closed", 404),
      "/repos/acme/renamed": answer("renamed", 301, { location: "https://api.github.com/repositories/1" }),
      "/repos/acme/limited": answer("limited", 403),
      "/repos/acme/busy": answer("busy", 429),
    });
    const seen = await githubVisibility(["closed", "renamed", "limited", "busy"].map((name) => `github.com/acme/${name}`), fetchOf);
    expect(Object.fromEntries(seen)).toEqual({ "github.com/acme/closed": "private", "github.com/acme/renamed": "private", "github.com/acme/limited": "unknown", "github.com/acme/busy": "unknown" });
    expect(cancelled.sort()).toEqual(["busy", "closed", "limited", "renamed"]);
  });

  it("asks nothing when no repository is on github.com", async () => {
    const { fetchOf, asked } = standInGitHub({});
    expect(await githubVisibility(["git.example.net/acme/web"], fetchOf)).toEqual(new Map());
    expect(asked).toEqual([]);
  });

  it("goes out through the global fetch, which the egress proxy carries: no connection of its own, no login, no redirect followed", async () => {
    // TEST ONLY: GitHub stands in here; nothing leaves this process
    const fetchMock = vi.fn(async (_url: URL | string, _init?: RequestInit) => json(200, { full_name: "acme/open", private: false }));
    vi.stubGlobal("fetch", fetchMock);
    expect(Object.fromEntries(await githubVisibility(["github.com/acme/open"]))).toEqual({ "github.com/acme/open": "public" });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.github.com/repos/acme/open");
    // a call that brings its own dispatcher (safeFetch's pinned connection) skips the proxy's global one
    expect(init && "dispatcher" in init).toBe(false);
    expect(init?.redirect).toBe("manual");
    expect(Object.keys(init?.headers ?? {}).map((name) => name.toLowerCase()).sort()).toEqual(["accept", "user-agent"]);
  });
});
