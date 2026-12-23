import { describe, expect, it } from "vitest";
import {
  gitScopePushEntriesForProfile,
  gitScopeReposForProfile,
  isPushBranchPattern,
  MAX_PUSH_PATTERNS,
  mayPushRef,
  pushListProblems,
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

describe("pushListProblems: one repository's branches, as claw-auth and the vault check them", () => {
  it("takes no list, an empty one, and a list of branches on a read and write repository", () => {
    expect(pushListProblems(undefined, "r")).toEqual([]);
    expect(pushListProblems([], "r")).toEqual([]);
    expect(pushListProblems([], "rw")).toEqual([]);
    expect(pushListProblems(["claw/*", "dev", "fix/*"], "rw", "main")).toEqual([]);
    expect(pushListProblems(Array.from({ length: MAX_PUSH_PATTERNS }, (_, i) => `team/${i}`), "rw", "main")).toEqual([]);
  });

  it.each([["*"], ["main"], ["Main"], ["master"], ["MASTER"], ["release*"], ["Release-2"], ["release/1.x"], ["refs/tags/v1"], ["refs/heads/dev"], ["v1*x"]])(
    "refuses %s: never every branch, main, master, a release* branch or a tag, in any case",
    (pattern) => expect(pushListProblems(["dev", pattern], "rw", "develop")).toEqual([expect.stringMatching(/^push\.1: must be /)]),
  );

  it("refuses a list on a read only repository, whatever is in it", () => {
    expect(pushListProblems(["dev"], "r")).toEqual([expect.stringMatching(/^push: a read-only repository is never pushed to/)]);
    expect(pushListProblems(["dev"], undefined)).toHaveLength(1);
  });

  it(`refuses more than ${MAX_PUSH_PATTERNS} branches, and one named twice`, () => {
    expect(pushListProblems(Array.from({ length: MAX_PUSH_PATTERNS + 1 }, (_, i) => `team/${i}`), "rw")).toEqual([`push: at most ${MAX_PUSH_PATTERNS} branches`]);
    expect(pushListProblems(["dev", "fix/*", "dev"], "rw")).toEqual(["push.2: is in the list twice"]);
  });

  it("refuses a branch that covers the repository's own, in any case: that one takes work by pull request", () => {
    expect(pushListProblems(["develop"], "rw", "develop")).toEqual(["push.0: covers the repository's own branch, which takes work by pull request only"]);
    expect(pushListProblems(["Dev*"], "rw", "develop")).toHaveLength(1);
    expect(pushListProblems(["dev"], "rw", "develop")).toEqual([]);
  });

  it("refuses what is not a list of texts", () => {
    expect(pushListProblems("dev", "rw")).toEqual(["push: must be a list of branches"]);
    expect(pushListProblems(null, "rw")).toEqual(["push: must be a list of branches"]);
    expect(pushListProblems([5], "rw")).toEqual([expect.stringMatching(/^push\.0: must be /)]);
  });

  it("a list replaces claw/*: the gateway takes only what it names, and never main, master, release* or a tag", () => {
    expect(mayPushRef("refs/heads/claw/x", ["dev"])).toBe(false);
    expect(mayPushRef("refs/heads/dev", ["dev"])).toBe(true);
    expect(mayPushRef("refs/heads/claw/x", ["claw/*", "dev"])).toBe(true);
    // a signed list that names them anyway does not open them
    for (const ref of ["refs/heads/main", "refs/heads/Master", "refs/heads/release-2", "refs/tags/v1"]) {
      expect(mayPushRef(ref, ["main", "Master", "release-2", "refs/tags/v1", "v1"])).toBe(false);
    }
  });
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
