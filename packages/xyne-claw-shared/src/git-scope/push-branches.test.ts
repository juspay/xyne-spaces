import { describe, expect, it } from "vitest";
import {
  gitScopePushEntriesForProfile,
  gitScopeReposForProfile,
  isPushBranchPattern,
  mayPushRef,
  refusedPushRef,
  type GitGatewayRequest,
  type GitScopeRepo,
  type VerifiedGitScope,
} from "./index.js";

const APP = "github.com/example-org/app";
const scopeOf = (repos: GitScopeRepo[]) =>
  ({ v: 1, claim: "c", ns: "n", tpl: "t", profile: "p", iat: 1_790_000_000, exp: 1_790_000_060, repos }) as unknown as VerifiedGitScope;

describe("mayPushRef", () => {
  it.each(["refs/heads/claw/x", "refs/heads/claw/run-1/fix_a.b"])("with no patterns allows %s", (ref) => {
    expect(mayPushRef(ref)).toBe(true);
  });

  it.each([
    "refs/heads/main",
    "refs/heads/release-20260102",
    "refs/heads/claw",
    "refs/heads/claw/",
    "refs/heads/clawx/y",
    "refs/heads/Claw/x",
    "refs/heads/x/claw/y",
    "refs/heads/claw/../release-20260102",
    "refs/heads/claw//x",
    "refs/heads/claw/.x",
    "refs/heads/claw/x y",
    "refs/heads/claw/\u00e9",
    "refs/tags/claw/x",
    "refs/pull/1/head",
    "refs/heads",
    "claw/x",
    "HEAD",
    "",
  ])("with no patterns refuses %j", (ref) => {
    expect(mayPushRef(ref)).toBe(false);
  });

  it("patterns replace the default, a name matches only itself", () => {
    const patterns = ["fix/*", "dev"];
    expect(mayPushRef("refs/heads/fix/a/b", patterns)).toBe(true);
    expect(mayPushRef("refs/heads/dev", patterns)).toBe(true);
    expect(mayPushRef("refs/heads/dev2", patterns)).toBe(false);
    expect(mayPushRef("refs/heads/claw/x", patterns)).toBe(false);
  });

  it("refuses names git refuses, such as one ending in .lock", () => {
    for (const name of ["topic.lock", "a.lock/b"]) {
      expect(isPushBranchPattern(name)).toBe(false);
      expect(mayPushRef(`refs/heads/${name}`, [name, "a*", "t*"])).toBe(false);
    }
    expect(isPushBranchPattern("topic.locked")).toBe(true);
  });

  it("main and master are refused in any case, since some hosts ignore it", () => {
    for (const branch of ["Main", "MASTER", "mAiN"]) expect(mayPushRef(`refs/heads/${branch}`, [branch, "*"])).toBe(false);
    for (const pattern of ["Main", "MASTER", "M*", "Mai*"]) expect(isPushBranchPattern(pattern)).toBe(false);
  });

  it("main and master are refused even if a pattern covering them got through", () => {
    for (const branch of ["main", "master"]) for (const pattern of ["*", "m*", branch]) expect(mayPushRef(`refs/heads/${branch}`, [pattern])).toBe(false);
  });

  it("a branch whose name starts with release is refused in any case, even if a pattern covering it got through", () => {
    for (const branch of ["release", "release-1", "Release/2.0", "releases", "RELEASE-x", "release/a/b"]) {
      expect(mayPushRef(`refs/heads/${branch}`, [branch, "*", "r*", "rel*", "release*", "Release*"])).toBe(false);
    }
  });

  it("release anywhere but the start of the name is no reason to refuse", () => {
    for (const branch of ["fix/release-1", "prerelease", "rele", "relx"]) expect(mayPushRef(`refs/heads/${branch}`, [branch])).toBe(true);
  });

  it("an empty list allows nothing", () => expect(mayPushRef("refs/heads/claw/x", [])).toBe(false));
});

describe("isPushBranchPattern", () => {
  it.each(["dev", "main-2", "main/*", "claw/*", "a/b.c_d", "rele", "relx*", "fix/release-*", "prerelease"])("takes %s", (p) => expect(isPushBranchPattern(p)).toBe(true));
  it.each(["release", "release-1", "Release/2.0", "releases", "RELEASE", "release*", "release-*", "Release/*", "releas*", "rel*", "Rel*", "re*", "r*", "R*"])(
    "refuses %s: it covers a branch whose name starts with release, in some case",
    (p) => expect(isPushBranchPattern(p)).toBe(false),
  );
  it.each(["", "*", "main", "master", "m*", "mai*", "refs/heads/dev", "fix/", "/x", "-x", "a*b", "**", "fix/**", "a..b", "a//b", "a b", "a\n", "x".repeat(201), 5, null])("refuses %j", (p) =>
    expect(isPushBranchPattern(p)).toBe(false),
  );
});

describe("the branches on a signed list", () => {
  const push: GitGatewayRequest = { host: "github.com", repo: APP, op: "push" };

  it("one refused ref is found among allowed ones", () => {
    expect(refusedPushRef(scopeOf([{ repo: APP, access: "rw" }]), push, ["refs/heads/claw/a", "refs/heads/claw/b"])).toBeNull();
    expect(refusedPushRef(scopeOf([{ repo: APP, access: "rw" }]), push, ["refs/heads/claw/a", "refs/heads/main"])).toBe("refs/heads/main");
    expect(refusedPushRef(scopeOf([{ repo: APP, access: "rw", push: ["dev"] }]), push, ["refs/heads/claw/a"])).toBe("refs/heads/claw/a");
  });

  it("asking about a repo that may not be pushed is a mistake, never a yes", () => {
    expect(() => refusedPushRef(scopeOf([{ repo: APP, access: "r" }]), push, [])).toThrow(TypeError);
    expect(() => refusedPushRef(scopeOf([]), push, [])).toThrow(TypeError);
  });
});

describe("gitScopePushEntriesForProfile", () => {
  const url = "https://github.com/example-org/app.git";
  const LIB = "github.com/example-org/lib";

  it("puts each repo's own branches on its entry, and none where the profile names none", () => {
    const config = { repoUrl: url, pushBranches: { [APP]: ["dev", "fix/*", "dev"] }, auxRepos: [{ url: "git@github.com:example-org/lib.git" }] };
    expect(gitScopePushEntriesForProfile(config)).toEqual([
      { repo: APP, access: "rw", push: ["dev", "fix/*"] },
      { repo: LIB, access: "rw" },
    ]);
    expect(gitScopeReposForProfile(config)).toEqual([APP, LIB]);
    expect(gitScopePushEntriesForProfile({ ...config, pushBranches: { [LIB]: ["dev"] } })[1]).toEqual({ repo: LIB, access: "rw", push: ["dev"] });
  });

  it.each([[[]], [["main"]], [["m*"]], [["release-1"]], [["Rel*"]], [["*"]], [["a*b"]], ["dev"], [null]])("refuses %j, naming the repo", (bad) => {
    expect(() => gitScopeReposForProfile({ slug: "x", repoUrl: url, pushBranches: { [APP]: bad as string[] } })).toThrow(/profile "x": pushBranches\["github.com\/example-org\/app"\] must be/);
  });

  it("refuses a repo the profile does not have, without repeating it, and anything that is not a map", () => {
    for (const other of ["github.com/example-org/other", url, "GitHub.com/example-org/app", "__proto__x"]) {
      expect(() => gitScopeReposForProfile({ repoUrl: url, pushBranches: { [other]: ["dev"] } })).toThrow(/^profile: pushBranches names a repository this profile does not have \(write/);
    }
    expect(() => gitScopeReposForProfile({ repoUrl: url, pushBranches: ["dev"] as never })).toThrow(/pushBranches must be \{/);
  });

  it("refuses branches that cover the repo's default branch, whatever its name and wherever it is listed", () => {
    expect(() => gitScopeReposForProfile({ repoUrl: url, defaultBranch: "trunk", pushBranches: { [APP]: ["tr*"] } })).toThrow(/may not cover the repository's default branch/);
    expect(() => gitScopeReposForProfile({ repoUrl: url, defaultBranch: "Trunk", pushBranches: { [APP]: ["trunk"] } })).toThrow(/may not cover the repository's default branch/);
    const many = Array.from({ length: 33 }, (_, i) => `b${i}`);
    expect(() => gitScopeReposForProfile({ repoUrl: url, pushBranches: { [APP]: many } })).toThrow(/at most 32 branches/);
    const aux = { repoUrl: url, defaultBranch: "trunk", auxRepos: [{ url, defaultBranch: "dev" }] };
    expect(() => gitScopeReposForProfile({ ...aux, pushBranches: { [APP]: ["dev"] } })).toThrow(/may not cover/);
    expect(() => gitScopeReposForProfile({ ...aux, pushBranches: { [APP]: ["trunk"] } })).toThrow(/may not cover/);
  });
});
