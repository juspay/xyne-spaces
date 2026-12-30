import { describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  branchPrefix,
  GitScopeError,
  gitScopePushEntriesForProfile,
  gitScopeReposForProfile,
  isPushBranchPattern,
  mayPushRef,
  refusedPushRef,
  signGitScope,
  verifyGitScope,
  type GitGatewayRequest,
  type GitScopeRepo,
} from "./index.js";

const APP = "github.com/example-org/app";
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = key.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const keys = { k: key.publicKey.export({ type: "spki", format: "pem" }).toString() };
const NOW = 1_790_000_000;
const sign = (repos: unknown) =>
  signGitScope({ v: 1, claim: "c", ns: "n", tpl: "t", profile: "p", iat: NOW, exp: NOW + 60, repos: repos as GitScopeRepo[] }, pem, "k");
const scopeOf = (repos: GitScopeRepo[]) => {
  const result = verifyGitScope(sign(repos), { keys, now: NOW, expected: { claim: "c", namespace: "n", template: "t" } });
  if (!result.ok) throw new Error(result.reason);
  return result.scope;
};

describe("branchPrefix", () => {
  // the same vectors as the vault's test: it signs this prefix, and the runtime tells the agent this one
  it.each([
    ["conv-1", "claw/bcfe7e7aa9/"],
    ["5f0c1c1e-8d6a-4a53-9d2e-0a2b9b7f1c11", "claw/c6bb98ba91/"],
  ])("of %s is %s", (conversation, prefix) => {
    expect(branchPrefix(conversation)).toBe(prefix);
  });
});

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

  it("a branch whose name starts with release is refused in any case, whatever the pattern", () => {
    for (const branch of ["release", "release-1", "release/2.0", "releases", "Release/2.0", "RELEASE"]) {
      for (const pattern of [branch, "*", "r*", "R*"]) expect(mayPushRef(`refs/heads/${branch}`, [pattern])).toBe(false);
      expect(isPushBranchPattern(branch)).toBe(false);
    }
    for (const pattern of ["r*", "rel*", "Rel*", "release*", "release-*", "release/*"]) expect(isPushBranchPattern(pattern)).toBe(false);
    expect(mayPushRef("refs/heads/claw/release-1")).toBe(true);
    expect(mayPushRef("refs/heads/fix/release-1", ["fix/*"])).toBe(true);
  });

  it("an empty list allows nothing", () => expect(mayPushRef("refs/heads/claw/x", [])).toBe(false));
});

describe("isPushBranchPattern", () => {
  it.each(["dev", "main-2", "main/*", "claw/*", "fix/release-*", "rebase", "a/b.c_d"])("takes %s", (p) => expect(isPushBranchPattern(p)).toBe(true));
  it.each(["", "*", "main", "master", "m*", "mai*", "refs/heads/dev", "fix/", "/x", "-x", "a*b", "**", "fix/**", "a..b", "a//b", "a b", "a\n", "x".repeat(201), 5, null])("refuses %j", (p) =>
    expect(isPushBranchPattern(p)).toBe(false),
  );
});

describe("the branches on a signed list", () => {
  const push: GitGatewayRequest = { host: "github.com", repo: APP, op: "push" };

  it("survive signing and cannot be changed afterwards", () => {
    const scope = scopeOf([{ repo: APP, access: "rw", push: ["fix/*"] }]);
    expect(scope.repos).toEqual([{ repo: APP, access: "rw", push: ["fix/*"] }]);
    expect(Object.isFrozen(scope.repos[0]?.push)).toBe(true);
  });

  it("one refused ref is found among allowed ones", () => {
    expect(refusedPushRef(scopeOf([{ repo: APP, access: "rw" }]), push, ["refs/heads/claw/a", "refs/heads/claw/b"])).toBeNull();
    expect(refusedPushRef(scopeOf([{ repo: APP, access: "rw" }]), push, ["refs/heads/claw/a", "refs/heads/main"])).toBe("refs/heads/main");
    expect(refusedPushRef(scopeOf([{ repo: APP, access: "rw", push: ["dev"] }]), push, ["refs/heads/claw/a"])).toBe("refs/heads/claw/a");
  });

  it("asking about a repo that may not be pushed is a mistake, never a yes", () => {
    expect(() => refusedPushRef(scopeOf([{ repo: APP, access: "r" }]), push, [])).toThrow(TypeError);
    expect(() => refusedPushRef(scopeOf([]), push, [])).toThrow(TypeError);
  });

  it.each([
    ["on a fetch-only repo", { repo: APP, access: "r", push: ["dev"] }],
    ["an empty list", { repo: APP, access: "rw", push: [] }],
    ["not a list", { repo: APP, access: "rw", push: "dev" }],
    ["a bad pattern", { repo: APP, access: "rw", push: ["refs/heads/dev"] }],
    ["main", { repo: APP, access: "rw", push: ["main"] }],
    ["a start that covers main", { repo: APP, access: "rw", push: ["m*"] }],
    ["every branch", { repo: APP, access: "rw", push: ["*"] }],
    ["a repeat", { repo: APP, access: "rw", push: ["dev", "dev"] }],
    ["undefined", { repo: APP, access: "rw", push: undefined }],
  ])("are not signed when they are %s", (_why, entry) => {
    expect(() => sign([entry])).toThrow(GitScopeError);
  });
});

describe("gitScopePushEntriesForProfile", () => {
  const url = "https://github.com/example-org/app.git";
  const LIB = "github.com/example-org/lib";

  it("puts each repo's own branches on its entry, and none where the profile names none", () => {
    const config = { repoUrl: url, defaultBranch: "main", pushBranches: { [APP]: ["dev", "fix/*", "dev"] }, auxRepos: [{ url: "git@github.com:example-org/lib.git", defaultBranch: "main" }] };
    expect(gitScopePushEntriesForProfile(config)).toEqual([
      { repo: APP, access: "rw", push: ["dev", "fix/*"] },
      { repo: LIB, access: "rw" },
    ]);
    expect(gitScopeReposForProfile(config)).toEqual([APP, LIB]);
    expect(gitScopePushEntriesForProfile({ ...config, pushBranches: { [LIB]: ["dev"] } })[1]).toEqual({ repo: LIB, access: "rw", push: ["dev"] });
  });

  it.each([[[]], [["main"]], [["m*"]], [["*"]], [["a*b"]], ["dev"], [null]])("refuses %j, naming the repo", (bad) => {
    expect(() => gitScopeReposForProfile({ slug: "x", repoUrl: url, pushBranches: { [APP]: bad as string[] } })).toThrow(/profile "x": pushBranches\["github.com\/example-org\/app"\] must be/);
  });

  it("refuses a repo the profile does not have, without repeating it, and anything that is not a map", () => {
    for (const other of ["github.com/example-org/other", url, "GitHub.com/example-org/app", "__proto__x"]) {
      expect(() => gitScopeReposForProfile({ repoUrl: url, pushBranches: { [other]: ["dev"] } })).toThrow(/^profile: pushBranches names a repository this profile does not have \(write/);
    }
    expect(() => gitScopeReposForProfile({ repoUrl: url, pushBranches: ["dev"] as never })).toThrow(/pushBranches must be \{/);
  });

  it("refuses branches that cover the repo's default branch, whatever its name and wherever it is listed", () => {
    expect(() => gitScopeReposForProfile({ repoUrl: url, defaultBranch: "trunk", pushBranches: { [APP]: ["tru*"] } })).toThrow(/may not cover the repository's default branch/);
    expect(() => gitScopeReposForProfile({ repoUrl: url, defaultBranch: "Trunk", pushBranches: { [APP]: ["trunk"] } })).toThrow(/may not cover the repository's default branch/);
    const many = Array.from({ length: 33 }, (_, i) => `b${i}`);
    expect(() => gitScopeReposForProfile({ repoUrl: url, pushBranches: { [APP]: many } })).toThrow(/at most 32 branches/);
    expect(() => gitScopeReposForProfile({ repoUrl: url, pushBranches: { [APP]: ["dev"] } })).toThrow(/needs the repository's defaultBranch/);
    const aux = { repoUrl: url, defaultBranch: "trunk", auxRepos: [{ url, defaultBranch: "dev" }] };
    expect(() => gitScopeReposForProfile({ ...aux, pushBranches: { [APP]: ["dev"] } })).toThrow(/may not cover/);
    expect(() => gitScopeReposForProfile({ ...aux, pushBranches: { [APP]: ["trunk"] } })).toThrow(/may not cover/);
  });
});
