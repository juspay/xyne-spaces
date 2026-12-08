import { describe, expect, it } from "vitest";
import { cleanRepoAddress, findSandboxKeys, normalizeRepoUrl, repoAddressProblem, repoAddressShapeProblem, resolveSandboxProfile } from "./repo-url.js";

describe("normalizeRepoUrl", () => {
  it("reduces every common form of the same GitHub repo to one value", () => {
    const forms = [
      "https://github.com/example-org/xyne-spaces",
      "https://github.com/example-org/xyne-spaces.git",
      "https://github.com/Example-Org/Xyne-Spaces/",
      "git@github.com:example-org/xyne-spaces.git",
      "ssh://git@github.com/example-org/xyne-spaces.git",
      "https://token@github.com/example-org/xyne-spaces.git",
      "https://github.com/example-org/xyne-spaces/tree/main/apps",
      "github.com/example-org/xyne-spaces",
    ];
    for (const form of forms) expect(normalizeRepoUrl(form)).toBe("github.com/example-org/xyne-spaces");
  });

  it("matches Bitbucket Server ssh, https clone and browse URLs", () => {
    const forms = [
      "ssh://git@ssh.bitbucket.example.net/lp/torana.git",
      "ssh://git@ssh.bitbucket.example.net:7999/lp/torana.git",
      "https://bitbucket.example.net/scm/lp/torana.git",
      "https://bitbucket.example.net/projects/LP/repos/torana/browse",
    ];
    for (const form of forms) expect(normalizeRepoUrl(form)).toBe("bitbucket.example.net/lp/torana");
  });

  it("rejects values that are not a repo URL", () => {
    expect(normalizeRepoUrl("")).toBeNull();
    expect(normalizeRepoUrl("torana")).toBeNull();
    expect(normalizeRepoUrl("https://github.com/example-org")).toBeNull();
  });
});

describe("findSandboxKeys", () => {
  const configs = {
    "xyne-spaces": { repoUrl: "ssh://git@github.com/example-org/xyne-spaces.git" },
    "xyne-spaces-light": { repoUrl: "https://github.com/example-org/xyne-spaces" },
    torana: { repoUrl: "ssh://git@ssh.bitbucket.example.net/lp/torana.git" },
    "no-url": {},
  };

  it("returns every config key for the repo, sorted", () => {
    expect(findSandboxKeys(configs, "https://github.com/example-org/xyne-spaces.git")).toEqual(["xyne-spaces", "xyne-spaces-light"]);
    expect(findSandboxKeys(configs, "https://bitbucket.example.net/scm/lp/torana.git")).toEqual(["torana"]);
  });

  it("returns nothing for an unknown or malformed URL", () => {
    expect(findSandboxKeys(configs, "https://github.com/example-org/other")).toEqual([]);
    expect(findSandboxKeys(configs, "not a url")).toEqual([]);
  });
});

describe("resolveSandboxProfile", () => {
  const configs = {
    "xyne-spaces": { repoUrl: "https://github.com/example-org/xyne-spaces" },
    "xyne-spaces-light": { repoUrl: "git@github.com:example-org/xyne-spaces.git" },
    torana: { repoUrl: "https://bitbucket.example.net/scm/lp/torana.git" },
  };
  const spaces = "https://github.com/example-org/xyne-spaces";

  it("uses the only profile for the repo and ignores profile", () => {
    expect(resolveSandboxProfile(configs, "ssh://git@ssh.bitbucket.example.net/lp/torana.git", "xyne-spaces")).toEqual({ key: "torana" });
  });

  it("needs profile when several profiles match", () => {
    expect(resolveSandboxProfile(configs, spaces, "xyne-spaces-light")).toEqual({ key: "xyne-spaces-light" });
    for (const profile of [undefined, "torana"]) {
      const choice = resolveSandboxProfile(configs, spaces, profile);
      expect(choice && "error" in choice && choice.error).toContain("xyne-spaces, xyne-spaces-light");
    }
  });

  it("falls through without a URL or a match", () => {
    expect(resolveSandboxProfile(configs, undefined, "torana")).toBeUndefined();
    expect(resolveSandboxProfile(configs, "https://github.com/example-org/other", undefined)).toBeUndefined();
  });
});

describe("repoAddressProblem", () => {
  it("accepts the address forms profiles use: no secret in any of them", () => {
    for (const address of [
      "ssh://git@ssh.bitbucket.example.net/lp/torana.git",
      "ssh://git@ssh.bitbucket.example.net:7999/lp/torana.git",
      "git+ssh://git@github.com/example-org/app.git",
      "git@github.com:example-org/app.git",
      "https://github.com/example-org/app.git",
      "https://bitbucket.example.net/scm/lp/torana.git",
      "github.com/example-org/app",
      "  https://github.com/example-org/app  ",
    ]) {
      expect(repoAddressProblem(address), address).toBeNull();
    }
  });

  it("refuses an address that carries a login", () => {
    for (const address of [
      "https://x-access-token:ghs_secret@github.com/example-org/app.git",
      "https://ghp_secret@github.com/example-org/app.git",
      "https://user:pass@bitbucket.example.net/scm/lp/torana.git",
      "http://user@bitbucket.example.net/scm/lp/torana.git",
      "HTTPS://Token@GitHub.com/example-org/app",
      "ssh://git:password@ssh.bitbucket.example.net/lp/torana.git",
      "git+ssh://deploy:pw@github.com/example-org/app.git",
      "git://user@github.com/example-org/app.git",
    ]) {
      expect(repoAddressProblem(address), address).toBe("carries a login");
    }
  });

  it("refuses a query or a fragment, where a token can also sit", () => {
    expect(repoAddressProblem("https://github.com/example-org/app.git?access_token=secret")).toBe("carries a query or a fragment");
    expect(repoAddressProblem("https://github.com/example-org/app.git#secret")).toBe("carries a query or a fragment");
    expect(repoAddressProblem("git@github.com:example-org/app.git?x=1")).toBe("carries a query or a fragment");
  });

  it("names an empty address", () => {
    expect(repoAddressProblem("")).toBe("is empty");
    expect(repoAddressProblem("   ")).toBe("is empty");
  });
});

describe("cleanRepoAddress", () => {
  it("leaves a clean address exactly as it is", () => {
    for (const address of [
      "ssh://git@ssh.bitbucket.example.net:7999/lp/torana.git",
      "git@github.com:example-org/app.git",
      "https://github.com/example-org/app.git",
      "github.com/example-org/app",
    ]) {
      expect(cleanRepoAddress(address)).toBe(address);
    }
  });

  it("removes a login, a query and a fragment, and nothing else", () => {
    expect(cleanRepoAddress("https://x-access-token:ghs_secret@github.com/example-org/app.git")).toBe("https://github.com/example-org/app.git");
    expect(cleanRepoAddress("https://ghp_secret@github.com/example-org/app.git")).toBe("https://github.com/example-org/app.git");
    expect(cleanRepoAddress("ssh://git:password@ssh.bitbucket.example.net:7999/lp/torana.git")).toBe("ssh://git@ssh.bitbucket.example.net:7999/lp/torana.git");
    expect(cleanRepoAddress("https://github.com/example-org/app.git?access_token=secret#frag")).toBe("https://github.com/example-org/app.git");
    expect(cleanRepoAddress("  https://user:pw@host.example/a/b  ")).toBe("https://host.example/a/b");
  });

  it("gives an address that repoAddressProblem accepts, whatever it was given", () => {
    for (const address of [
      "https://x-access-token:ghs_secret@github.com/example-org/app.git?x=1",
      "ssh://git:password@ssh.bitbucket.example.net/lp/torana.git#f",
      "git://user@github.com/example-org/app.git",
    ]) {
      const cleaned = cleanRepoAddress(address);
      expect(repoAddressProblem(cleaned), cleaned).toBeNull();
      expect(cleaned).not.toMatch(/secret|password|user@/);
      expect(normalizeRepoUrl(cleaned)).toBe(normalizeRepoUrl(address));
    }
  });
});

describe("repoAddressProblem: what the security reviews found", () => {
  it("refuses a login written with no scheme in front", () => {
    for (const address of [
      "bot:TOKEN@git.example.net/org/repo.git",
      "TOKEN@git.example.net/org/repo.git",
      "ghp_TOKEN@git.example.net:org/repo.git",
      "-uPROGRAM@git.example.net:org/repo",
      "x;touch${IFS}MARK;@git.example.net:org/repo",
    ]) {
      expect(repoAddressProblem(address), address).toBe("carries a login");
    }
  });

  it("allows only the account git on an ssh address: any other text there can be a token", () => {
    for (const address of [
      "ssh://ghp_TOKEN@git.example.net/org/repo.git",
      "ssh://deploy@git.example.net/org/repo.git",
      "git+ssh://other@git.example.net/org/repo.git",
      "ssh://$(touch${IFS}MARK)@git.example.net/org/repo.git",
      "ssh://Git@git.example.net/org/repo.git",
      "other@git.example.net:org/repo.git",
    ]) {
      expect(repoAddressProblem(address), address).toBe("carries a login");
    }
    expect(repoAddressProblem("ssh://git%3ATOKEN@git.example.net/org/repo.git")).not.toBeNull();
    expect(repoAddressProblem("ssh://git@git.example.net/org/repo.git")).toBeNull();
    expect(repoAddressProblem("git@git.example.net:org/repo.git")).toBeNull();
  });

  it("refuses a web page link, which would be cut down to another repository's name", () => {
    for (const address of [
      "https://git.example.net/other-org/secret/tree/main",
      "https://git.example.net/other-org/secret/blob/main/a.ts",
      "https://git.example.net/other-org/secret/pull/7",
      "https://git.example.net/other-org/secret/pulls",
      "https://git.example.net/other-org/secret/-/tree/main",
      "https://git.example.net/other-org/secret/src/main",
      "https://git.example.net/other-org/secret/browse",
      "https://git.example.net/scm/other/secret/browse",
      "https://git.example.net/projects/OTHER/repos/secret",
      "https://git.example.net/projects/OTHER/repos/secret/browse",
      "git.example.net/other-org/secret/tree/main",
      "git@git.example.net:other-org/secret/tree/main",
    ]) {
      expect(repoAddressProblem(address), address).toBe("is a web page link, not the repository's clone address");
      expect(repoAddressShapeProblem(address), address).toBe("is a web page link, not the repository's clone address");
    }
  });

  it('refuses "%", a backslash, and "." or ".." in the path: one reader resolves them and another does not', () => {
    expect(repoAddressProblem("https://git.example.net/other-org/secret/tree/../../../my-org/my-repo")).toBe('has a "." or ".." path part');
    expect(repoAddressProblem("https://git.example.net/my-org/./my-repo")).toBe('has a "." or ".." path part');
    expect(repoAddressProblem("git@git.example.net:my-org/../other-org/secret.git")).toBe('has a "." or ".." path part');
    expect(repoAddressProblem("https://git.example.net/other-org/secret/pull/%2e%2e/%2e%2e/my-org/my-repo")).toBe("has a percent-encoded part");
    expect(repoAddressProblem("https://git.example.net/my-org/my%20repo")).toBe("has a percent-encoded part");
    expect(repoAddressProblem("https://git.example.net/my-org\\my-repo")).toBe("has a backslash");
    // a backslash in front of "@" is read as a login by this check; either way it is refused
    expect(repoAddressProblem("https://git.example.net\\@internal.example.org/team/secret")).not.toBeNull();
  });

  it("still accepts a repository that only looks like one of those", () => {
    for (const address of [
      // a Bitbucket repository really named "src" or "browse": "scm/" in front is not part of the repository
      "https://bitbucket.example.net/scm/proj/src.git",
      "https://bitbucket.example.net/scm/proj/browse.git",
      "ssh://git@ssh.bitbucket.example.net/proj/tree.git",
      // a personal repository on Bitbucket
      "ssh://git@ssh.bitbucket.example.net/~jdoe_example.in/tools.git",
      // dots inside a name are fine; only a whole part of "." or ".." is not
      "https://github.com/example-org/app.config.git",
      "https://github.com/example-org/..app",
    ]) {
      expect(repoAddressProblem(address), address).toBeNull();
    }
  });

  it("an address it accepts is never cut down: what is signed is every path part that was written", () => {
    const hosts = ["git.example.net", "ssh.bitbucket.example.net"];
    const words = ["a", "b", "scm", "src", "tree", "browse", "pull", "-", "projects", "repos", "x.git", "~u"];
    let accepted = 0;
    for (const host of hosts) {
      for (const one of words) for (const two of words) for (const three of ["", ...words]) for (const four of ["", ...words]) {
        const path = [one, two, three, four].filter(Boolean).join("/");
        const address = `https://${host}/${path}`;
        if (repoAddressProblem(address) !== null) continue;
        const reduced = normalizeRepoUrl(address);
        if (reduced === null) continue;
        accepted += 1;
        // what was written, the way normalizeRepoUrl writes it: no ".git" at the end, no "scm/" in front
        const written = path.toLowerCase().replace(/\.git$/, "").replace(/^scm\//, "");
        expect(reduced, address).toBe(`${host.replace(/^ssh\./, "")}/${written}`);
      }
    }
    expect(accepted).toBeGreaterThan(1000);
  });
});

describe("cleanRepoAddress: stored addresses the save check would now refuse", () => {
  it("drops a login written with no scheme, and any ssh account other than git", () => {
    expect(cleanRepoAddress("bot:TOKEN@git.example.net/org/repo.git")).toBe("git.example.net/org/repo.git");
    expect(cleanRepoAddress("TOKEN@git.example.net/org/repo.git")).toBe("git.example.net/org/repo.git");
    expect(cleanRepoAddress("ssh://ghp_TOKEN@git.example.net/org/repo.git")).toBe("ssh://git.example.net/org/repo.git");
    expect(cleanRepoAddress("ssh://git:password@git.example.net/org/repo.git")).toBe("ssh://git@git.example.net/org/repo.git");
    expect(cleanRepoAddress("ghp_TOKEN@git.example.net:org/repo.git")).toBe("git.example.net:org/repo.git");
    expect(cleanRepoAddress("git@git.example.net:org/repo.git")).toBe("git@git.example.net:org/repo.git");
    for (const address of ["bot:TOKEN@git.example.net/org/repo.git", "ssh://ghp_TOKEN@git.example.net/org/repo.git", "ghp_TOKEN@git.example.net:org/repo.git"]) {
      expect(cleanRepoAddress(address)).not.toContain("TOKEN");
    }
  });

  it("cuts a web page link down to the repository it shows, which is the repository it named before", () => {
    const cases: Array<[string, string]> = [
      ["https://github.com/example-org/app/tree/main/apps", "https://github.com/example-org/app"],
      ["https://github.com/example-org/app/pull/7", "https://github.com/example-org/app"],
      ["https://bitbucket.example.net/projects/LP/repos/torana/browse", "https://bitbucket.example.net/scm/LP/torana.git"],
      ["https://bitbucket.example.net/projects/LP/repos/torana", "https://bitbucket.example.net/scm/LP/torana.git"],
      ["https://bitbucket.example.net/scm/lp/torana/browse", "https://bitbucket.example.net/scm/lp/torana"],
      ["https://user:pw@bitbucket.example.net/projects/LP/repos/torana/browse?at=main", "https://bitbucket.example.net/scm/LP/torana.git"],
    ];
    for (const [stored, cleaned] of cases) {
      expect(cleanRepoAddress(stored), stored).toBe(cleaned);
      // the same repository as before, and now an address the save check accepts
      expect(normalizeRepoUrl(cleaned), stored).toBe(normalizeRepoUrl(stored));
      expect(repoAddressProblem(cleaned), stored).toBeNull();
    }
  });

  it('does not rewrite a link that could point somewhere else: "..", "%" and "\\" stay, and stay refused', () => {
    for (const address of [
      "https://git.example.net/other-org/secret/tree/../../../my-org/my-repo",
      "https://git.example.net/other-org/secret/pull/%2e%2e/%2e%2e/my-org/my-repo",
      "https://git.example.net/projects/OTHER/repos/secret/../../../../scm/MINE/my-repo",
    ]) {
      expect(cleanRepoAddress(address)).toBe(address);
      expect(repoAddressProblem(cleanRepoAddress(address))).not.toBeNull();
    }
  });
});
