import { describe, expect, it } from "vitest";
import { cleanRepoAddress, findSandboxKeys, normalizeRepoUrl, repoAddressProblem, resolveSandboxProfile } from "./repo-url.js";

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
