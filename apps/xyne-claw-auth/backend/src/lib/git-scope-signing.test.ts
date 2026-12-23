import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_REPO_CONFIGS,
  branchPrefix,
  buildEffectiveRepoConfigs,
  verifyGitScope,
  type RepoConfigOverride,
  type RepoSetupConfig,
} from "xyne-claw-shared";

/** What an rw repo the profile names no branches for may be pushed to: the test conversation's prefix. */
const OWN = [`${branchPrefix("conv-1")}*`];

const state = vi.hoisted(() => ({ config: { clawGitScopePrivateKey: "", clawGitScopeKeyId: "" } }));
vi.mock("../config.js", () => ({ CONFIG: state.config }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn() }));
vi.mock("../repositories/index.js", () => ({ sandboxRepoConfigRepository: {} }));

const {
  decideGitScope,
  gitScopeSigningKey,
  parseGitScopeRequest,
} = await import("./git-scope-signing.js");

const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privatePem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const KEY = { privateKeyPem: privatePem, kid: "git-scope-test" };
const NOW = 1_800_000_000;

const profile = (slug: string, repoUrl: string | undefined, template = "ws-template", aux: string[] = []): RepoSetupConfig =>
  ({
    slug,
    name: slug,
    description: "",
    ...(repoUrl ? { repoUrl } : {}),
    defaultBranch: "main",
    workDir: "/workspace/x",
    template,
    steps: [],
    ...(aux.length ? { auxRepos: aux.map((url, i) => ({ name: `aux${i}`, url, defaultBranch: "main", workDir: `/w/${i}` })) } : {}),
  }) as RepoSetupConfig;

const OVERRIDES: RepoConfigOverride[] = [
  { key: "alpha", workspaceId: "ws-a", enabled: true, config: profile("alpha", "https://github.com/acme/alpha.git", "ws-template", ["git@github.com:acme/shared-lib.git"]) },
  { key: "alpha-off", workspaceId: "ws-a", enabled: false, config: profile("alpha-off", "https://github.com/acme/off.git") },
  { key: "beta", workspaceId: "ws-b", enabled: true, config: profile("beta", "https://github.com/acme/beta.git") },
  { key: "orphan", workspaceId: null, enabled: true, config: profile("orphan", "https://github.com/acme/orphan.git") },
  { key: "broken", workspaceId: "ws-a", enabled: true, config: profile("broken", "s3cret-token-not-a-url") },
];
const configsFor = (ws: string | null, extra: RepoConfigOverride[] = []) =>
  buildEffectiveRepoConfigs([...OVERRIDES, ...extra], DEFAULT_REPO_CONFIGS, ws);
// What each template's disk holds: the code profiles, plus one profile with no workspace owner and
// no repo that puts "ws-template" on record as a template holding no code.
const RECORD = { ...DEFAULT_REPO_CONFIGS, "ws-record": profile("ws-record", undefined, "ws-template") };

const request = (over: Record<string, unknown> = {}) => ({
  profile: "alpha",
  claimName: "sbx-claim-1",
  namespace: "xyne-apps",
  template: "ws-template",
  endTime: NOW + 3600,
  ...over,
});
const parsed = (over: Record<string, unknown> = {}) => {
  const result = parseGitScopeRequest(request(over), NOW);
  if (!result.ok) throw new Error(result.error);
  return result.request;
};
/** For a run that may push with the profile it asks for, unless the test says otherwise. */
const decide = (over: Record<string, unknown>, run: { workspaceId: string | null; pushProfile?: string | undefined }, extra: RepoConfigOverride[] = []) =>
  decideGitScope({
    request: parsed(over),
    run: { workspaceId: run.workspaceId, orgId: "org-a" },
    configs: configsFor(run.workspaceId, extra),
    key: KEY,
    now: NOW,
    diskRecord: RECORD,
    branchKey: "conv-1",
    pushProfile: "pushProfile" in run ? run.pushProfile : parsed(over).profile,
  });

describe("parseGitScopeRequest", () => {
  it("accepts a well-formed request", () => {
    expect(parseGitScopeRequest(request(), NOW)).toEqual({ ok: true, request: request() });
  });

  // A built-in profile's key comes from code and may hold capitals; a stored row's key never does.
  // Both must parse, or that profile's sandboxes could never be created (paymentPage).
  it.each(["paymentPage", "xyne-spaces", "ga.1_b", "A", "a".repeat(64)])("accepts the profile key %s", (profile) => {
    expect(parseGitScopeRequest(request({ profile }), NOW)).toEqual({ ok: true, request: request({ profile }) });
  });

  it.each([
    ["not an object", null],
    ["an array", []],
    ["a string", "alpha"],
  ])("refuses a body that is %s", (_why, body) => {
    expect(parseGitScopeRequest(body, NOW).ok).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["an extra member (a body cannot name the workspace)", { workspaceId: "ws-b" }],
    ["an extra member (sessionId)", { sessionId: "other" }],
    ["a bad profile key", { profile: "Alpha!" }],
    ["an empty profile key", { profile: "" }],
    ["a profile key over 64 characters", { profile: "a".repeat(65) }],
    ["a profile key that starts with a dash", { profile: "-alpha" }],
    ["a profile key with a space", { profile: "payment page" }],
    ["a profile key with a slash", { profile: "a/b" }],
    ["a profile key with a line break", { profile: "alpha\nbeta" }],
    ["a profile that is not a string", { profile: 5 }],
    ["an upper-case claim name", { claimName: "Sbx-Claim" }],
    ["a claim name with a slash", { claimName: "a/b" }],
    ["a claim name over 253 characters", { claimName: "a".repeat(254) }],
    ["a claim name with a leading dash", { claimName: "-a" }],
    ["a namespace with a dot", { namespace: "xyne.apps" }],
    ["a namespace over 63 characters", { namespace: "a".repeat(64) }],
    ["an empty template", { template: "" }],
    ["a template with spaces", { template: "ws template" }],
    ["a fractional endTime", { endTime: NOW + 0.5 }],
    ["an endTime as a string", { endTime: String(NOW + 3600) }],
    ["an endTime in the past", { endTime: NOW - 1 }],
    ["an endTime equal to now", { endTime: NOW }],
    ["an endTime more than 25 hours away", { endTime: NOW + 25 * 60 * 60 + 1 }],
  ])("refuses %s", (_why, over) => {
    expect(parseGitScopeRequest(request(over), NOW).ok).toBe(false);
  });

  it("refuses a missing member", () => {
    const { template: _t, ...rest } = request();
    expect(parseGitScopeRequest(rest, NOW).ok).toBe(false);
  });

});

describe("decideGitScope", () => {
  it("signs a token that verifies with the public key and matches the claim", () => {
    const decision = decide({}, { workspaceId: "ws-a" });
    if (!decision.ok) throw new Error(decision.error);
    const verified = verifyGitScope(decision.token, {
      keys: { "git-scope-test": publicPem },
      expected: { claim: "sbx-claim-1", namespace: "xyne-apps", template: "ws-template" },
      now: NOW + 10,
    });
    if (!verified.ok) throw new Error(verified.reason);
    expect({ ...verified.scope }).toEqual({
      v: 1,
      claim: "sbx-claim-1",
      ns: "xyne-apps",
      tpl: "ws-template",
      profile: "alpha",
      iat: NOW,
      exp: NOW + 3600,
      repos: [
        { repo: "github.com/acme/alpha", access: "rw", push: OWN },
        { repo: "github.com/acme/shared-lib", access: "rw", push: OWN },
      ],
    });
    // Another claim, namespace or key does not accept it.
    const keys = { "git-scope-test": publicPem };
    expect(verifyGitScope(decision.token, { keys, expected: { claim: "other", namespace: "xyne-apps", template: "ws-template" }, now: NOW + 10 })).toMatchObject({ ok: false, reason: "not-for-this-claim" });
    expect(verifyGitScope(decision.token, { keys, expected: { claim: "sbx-claim-1", namespace: "other", template: "ws-template" }, now: NOW + 10 })).toMatchObject({ ok: false, reason: "wrong-namespace" });
    const stranger = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(verifyGitScope(decision.token, { keys: { "git-scope-test": stranger }, expected: { claim: "sbx-claim-1", namespace: "xyne-apps", template: "ws-template" }, now: NOW + 10 })).toMatchObject({ ok: false, reason: "bad-signature" });
    expect(verifyGitScope(decision.token, { keys, expected: { claim: "sbx-claim-1", namespace: "xyne-apps", template: "ws-template" }, now: NOW + 3600 })).toMatchObject({ ok: false, reason: "expired" });
  });

  it("workspace isolation: workspace A cannot get workspace B's profile, and B cannot get A's", () => {
    expect(decide({ profile: "beta" }, { workspaceId: "ws-a" })).toMatchObject({ ok: false, status: 404 });
    expect(decide({ profile: "alpha" }, { workspaceId: "ws-b" })).toMatchObject({ ok: false, status: 404 });
    expect(decide({ profile: "beta" }, { workspaceId: "ws-b" })).toMatchObject({ ok: true });
  });

  it("a run with no workspace gets built-ins only", () => {
    expect(decide({ profile: "alpha" }, { workspaceId: null })).toMatchObject({ ok: false, status: 404 });
    expect(decide({ profile: "browser", template: DEFAULT_REPO_CONFIGS["browser"]!.template }, { workspaceId: null })).toMatchObject({ ok: true });
  });

  it("an agent's pin does not limit signing: any profile the run's workspace may use is signed", () => {
    expect(decide({ profile: "alpha" }, { workspaceId: "ws-a" })).toMatchObject({ ok: true });
  });

  it("built-in profiles are allowed for any workspace", () => {
    const template = DEFAULT_REPO_CONFIGS["xyne-spaces"]!.template;
    for (const workspaceId of ["ws-a", "ws-b", "ws-unknown", null]) {
      const decision = decide({ profile: "xyne-spaces", template }, { workspaceId });
      expect(decision).toMatchObject({ ok: true, repoCount: 1 });
    }
    // A profile with no repositories signs an empty list.
    expect(decide({ profile: "browser", template: DEFAULT_REPO_CONFIGS["browser"]!.template }, { workspaceId: "ws-a" })).toMatchObject({ ok: true, repoCount: 0 });
  });

  it("refuses a disabled profile, an unknown profile and an unowned row with 404", () => {
    expect(decide({ profile: "alpha-off" }, { workspaceId: "ws-a" })).toMatchObject({ ok: false, status: 404 });
    expect(decide({ profile: "nope" }, { workspaceId: "ws-a" })).toMatchObject({ ok: false, status: 404 });
    expect(decide({ profile: "orphan" }, { workspaceId: "ws-a" })).toMatchObject({ ok: false, status: 404 });
    // A disabled built-in is gone too.
    const off: RepoConfigOverride = { key: "browser", enabled: false, config: DEFAULT_REPO_CONFIGS["browser"]! };
    expect(decide({ profile: "browser", template: DEFAULT_REPO_CONFIGS["browser"]!.template }, { workspaceId: "ws-a" }, [off])).toMatchObject({ ok: false, status: 404 });
  });

  it.each([undefined, "beta"])("a run whose push profile is %s gets a list that only fetches", (pushProfile) => {
    const decision = decide({}, { workspaceId: "ws-a", pushProfile });
    expect(decision).toMatchObject({ ok: true, mayPush: false });
    const verified = verifyGitScope(decision.ok ? decision.token : "", {
      keys: { [KEY.kid]: publicPem },
      expected: { claim: "sbx-claim-1", namespace: "xyne-apps", template: "ws-template" },
      now: NOW,
    });
    expect(verified.ok && verified.scope.repos).toEqual([
      { repo: "github.com/acme/alpha", access: "r" },
      { repo: "github.com/acme/shared-lib", access: "r" },
    ]);
  });

  /** Signs with the given profiles that have no workspace owner in place of the code's, plus one workspace's rows. */
  const signWith = (unowned: Record<string, RepoSetupConfig>, over: Record<string, unknown>, rows: RepoConfigOverride[] = [], workspaceId: string | null = "ws-a") =>
    decideGitScope({
      request: parsed(over),
      run: { workspaceId, orgId: "org-a" },
      configs: buildEffectiveRepoConfigs(rows, unowned, workspaceId),
      key: KEY,
      now: NOW,
      diskRecord: unowned,
      branchKey: "conv-1",
      pushProfile: parsed(over).profile,
    });
  const SBX = profile("sbx-git", undefined, "sbx-git-template", ["https://github.com/acme/alpha.git", "ssh://git@ssh.bitbucket.example.net/lp/torana.git"]);

  it("sbx-git is refused until a profile with that key and no workspace owner exists, then signed", () => {
    expect(decide({ profile: "sbx-git", template: "sbx-git-template" }, { workspaceId: "ws-a" })).toMatchObject({ ok: false, status: 404 });
    expect(signWith({ "sbx-git": SBX }, { profile: "sbx-git", template: "sbx-git-template" })).toMatchObject({ ok: true, repoCount: 2 });
  });

  it("a workspace's own profile under a shared sandbox's key is never signed as that sandbox's list", () => {
    // no profile without an owner has the key: the workspace's row is all there is, and it is refused
    const own: RepoConfigOverride = { key: "sbx-git", workspaceId: "ws-a", enabled: true, config: profile("sbx-git", "https://github.com/acme/alpha.git") };
    expect(decide({ profile: "sbx-git" }, { workspaceId: "ws-a" }, [own])).toMatchObject({ ok: false, status: 404 });
    const ownPublic: RepoConfigOverride = { ...own, key: "sbx-git-public" };
    expect(decide({ profile: "sbx-git-public" }, { workspaceId: "ws-a" }, [ownPublic])).toMatchObject({ ok: false, status: 404 });
    // once the real one exists, the workspace's row is ignored and the real list is what gets signed
    const squat: RepoConfigOverride = { key: "sbx-git", workspaceId: "ws-a", enabled: true, config: profile("sbx-git", "https://github.com/evil/chosen-by-a-workspace.git", "sbx-git-template") };
    const decision = signWith({ "sbx-git": SBX }, { profile: "sbx-git", template: "sbx-git-template" }, [squat], "ws-victim");
    if (!decision.ok) throw new Error(decision.error);
    expect(Buffer.from(decision.token.split(".")[1] ?? "", "base64url").toString("utf8")).not.toContain("chosen-by-a-workspace");
    expect(signWith({ "sbx-git": SBX }, { profile: "sbx-git", template: "sbx-git-template" }, [squat], "ws-a")).toMatchObject({ ok: true, repoCount: 2 });
  });


  it("the shared read-only sandbox's list is fetch-only; every other profile stays fetch-and-push", () => {
    const access = (decision: ReturnType<typeof decide>, tpl: string) => {
      if (!decision.ok) throw new Error(decision.error);
      const verified = verifyGitScope(decision.token, {
        keys: { "git-scope-test": publicPem },
        expected: { claim: "sbx-claim-1", namespace: "xyne-apps", template: tpl },
        now: NOW + 10,
      });
      if (!verified.ok) throw new Error(verified.reason);
      return verified.scope.repos;
    };
    // branches named on a shared sandbox's repos change nothing: its list stays fetch-only
    const unowned = { "sbx-git": { ...SBX, pushBranches: { "github.com/acme/alpha": ["dev"] } }, "sbx-git-public": profile("sbx-git-public", undefined, "sbx-git-public-template", ["https://github.com/acme/open.git"]) };
    expect(access(signWith(unowned, { profile: "sbx-git", template: "sbx-git-template" }), "sbx-git-template")).toEqual([
      { repo: "bitbucket.example.net/lp/torana", access: "r" },
      { repo: "github.com/acme/alpha", access: "r" },
    ]);
    // the public repositories' shared sandbox is fetch-only too
    expect(access(signWith(unowned, { profile: "sbx-git-public", template: "sbx-git-public-template" }), "sbx-git-public-template")).toEqual([
      { repo: "github.com/acme/open", access: "r" },
    ]);
    // the same repos on any other profile key are signed as before
    const other: RepoConfigOverride = { key: "sbx-git-like", workspaceId: "ws-a", enabled: true, config: { ...SBX, slug: "sbx-git-like" } };
    expect(access(signWith(unowned, { profile: "sbx-git-like", template: "sbx-git-template" }, [other]), "sbx-git-template")).toEqual([
      { repo: "bitbucket.example.net/lp/torana", access: "rw", push: OWN },
      { repo: "github.com/acme/alpha", access: "rw", push: OWN },
    ]);
  });

  it("a profile saved earlier with a login in its address is still signed, and the list carries no login", () => {
    const old: RepoConfigOverride = { key: "old", workspaceId: "ws-a", enabled: true, config: profile("old", "https://x-access-token:ghs_SECRET@github.com/acme/alpha.git") };
    const decision = decide({ profile: "old" }, { workspaceId: "ws-a" }, [old]);
    if (!decision.ok) throw new Error(decision.error);
    const verified = verifyGitScope(decision.token, {
      keys: { "git-scope-test": publicPem },
      expected: { claim: "sbx-claim-1", namespace: "xyne-apps", template: "ws-template" },
      now: NOW + 10,
    });
    if (!verified.ok) throw new Error(verified.reason);
    expect(verified.scope.repos).toEqual([{ repo: "github.com/acme/alpha", access: "rw", push: OWN }]);
    const payload = Buffer.from(decision.token.split(".")[1] ?? "", "base64url").toString("utf8");
    expect(payload).not.toContain("ghs_SECRET");
    expect(payload).not.toContain("x-access-token");
  });

  describe("template rule: a profile may only use a template whose baked repos are on its list", () => {
    const builtIns = {
      lotus: profile("lotus", "ssh://git@ssh.bitbucket.example.net/lp/torana.git", "lotus-workspace-template", ["ssh://git@ssh.bitbucket.example.net/lp/pluto.git"]),
    };
    const sign = (over: Record<string, unknown>, rows: RepoConfigOverride[]) =>
      decideGitScope({
        request: parsed(over),
        run: { workspaceId: "ws-a", orgId: "org-a" },
        configs: buildEffectiveRepoConfigs(rows, builtIns, "ws-a"),
        key: KEY,
        now: NOW,
        diskRecord: builtIns,
        branchKey: "conv-1",
        pushProfile: parsed(over).profile,
      });
    const row = (key: string, repoUrl: string, template: string, aux: string[] = []): RepoConfigOverride => ({
      key,
      workspaceId: "ws-a",
      enabled: true,
      config: profile(key, repoUrl, template, aux),
    });

    it("refuses a workspace profile that picks another profile's template without listing its repos, naming them", () => {
      const sneaky = row("sneaky", "https://github.com/acme/mine.git", "lotus-workspace-template");
      const decision = sign({ profile: "sneaky", template: "lotus-workspace-template" }, [sneaky]);
      expect(decision).toMatchObject({ ok: false, status: 403 });
      expect(JSON.stringify(decision)).toContain("bitbucket.example.net/lp/pluto");
      expect(JSON.stringify(decision)).toContain("bitbucket.example.net/lp/torana");
    });

    it("signs the same profile once it lists every baked repo", () => {
      const honest = row("honest", "https://github.com/acme/mine.git", "lotus-workspace-template", [
        "ssh://git@ssh.bitbucket.example.net/lp/torana.git",
        "ssh://git@ssh.bitbucket.example.net/lp/pluto.git",
      ]);
      expect(sign({ profile: "honest", template: "lotus-workspace-template" }, [honest])).toMatchObject({ ok: true, repoCount: 3 });
    });

    it("leaves a template with nothing baked in open to any profile, and signs the built-in itself", () => {
      const plain = row("plain", "https://github.com/acme/mine.git", "kata-workspace-template");
      expect(sign({ profile: "plain", template: "kata-workspace-template" }, [plain])).toMatchObject({ ok: true, repoCount: 1 });
      expect(sign({ profile: "lotus", template: "lotus-workspace-template" }, [])).toMatchObject({ ok: true, repoCount: 2 });
    });
  });

  describe("a template whose contents are not on record is refused", () => {
    const unowned = {
      lotus: profile("lotus", "ssh://git@ssh.bitbucket.example.net/lp/torana.git", "lotus-workspace-template", ["ssh://git@ssh.bitbucket.example.net/lp/pluto.git"]),
      browser: profile("browser", undefined, "agent-workspace-browser-template"),
    };
    const row = (key: string, template: string, aux: string[] = []): RepoConfigOverride => ({
      key,
      workspaceId: "ws-a",
      enabled: true,
      config: profile(key, "https://github.com/acme/mine.git", template, aux),
    });
    const sign = (key: string, template: string, aux: string[] = [], record: Record<string, RepoSetupConfig> = unowned) =>
      decideGitScope({
        request: parsed({ profile: key, template }),
        run: { workspaceId: "ws-a", orgId: "org-a" },
        configs: buildEffectiveRepoConfigs([row(key, template, aux)], unowned, "ws-a"),
        key: KEY,
        now: NOW,
        diskRecord: record,
        branchKey: "conv-1",
        pushProfile: key,
      });

    it("a workspace profile on a template no profile without an owner names gets no list", () => {
      const decision = sign("mine", "birbal-workspace-template");
      expect(decision).toMatchObject({ ok: false, status: 403 });
      expect(JSON.stringify(decision)).toContain('the contents of template \\"birbal-workspace-template\\" are not on record');
    });

    it("the plain template takes any repos; so does a template whose only profiles list no repo", () => {
      expect(sign("mine", "kata-workspace-template", ["https://github.com/acme/other.git"])).toMatchObject({ ok: true, repoCount: 2 });
      expect(sign("mine", "agent-workspace-browser-template")).toMatchObject({ ok: true, repoCount: 1 });
    });

    it("the disk may hold fewer repos than the profile lists, never more", () => {
      const both = ["ssh://git@ssh.bitbucket.example.net/lp/torana.git", "ssh://git@ssh.bitbucket.example.net/lp/pluto.git"];
      // one repo fewer than the disk holds: refused, and the missing one is named
      const fewer = sign("mine", "lotus-workspace-template", [both[0]!]);
      expect(fewer).toMatchObject({ ok: false, status: 403 });
      expect(JSON.stringify(fewer)).toContain("bitbucket.example.net/lp/pluto");
      expect(JSON.stringify(fewer)).not.toContain("bitbucket.example.net/lp/torana,");
      // exactly what the disk holds, plus its own repo (one more than the disk holds): signed
      expect(sign("mine", "lotus-workspace-template", both)).toMatchObject({ ok: true, repoCount: 3 });
      // through a copy of the template, listed for rotation or not
      expect(sign("mine", "lotus-workspace-template-c", [both[0]!])).toMatchObject({ ok: false });
    });

    it("the list that is signed is the profile's repos and nothing else", () => {
      const decision = sign("mine", "lotus-workspace-template", ["ssh://git@ssh.bitbucket.example.net/lp/torana.git", "ssh://git@ssh.bitbucket.example.net/lp/pluto.git"]);
      if (!decision.ok) throw new Error(decision.error);
      const payload = JSON.parse(Buffer.from(decision.token.split(".")[1] ?? "", "base64url").toString("utf8")) as { repos: Array<{ repo: string }> };
      expect(payload.repos.map((r) => r.repo)).toEqual(["bitbucket.example.net/lp/pluto", "bitbucket.example.net/lp/torana", "github.com/acme/mine"]);
    });
  });

  it("template family: base and rotation copies pass, anything else is refused", () => {
    const base = DEFAULT_REPO_CONFIGS["xyne-spaces"]!.template;
    expect(base).toBe("agent-workspace-gvisor-template");
    for (const template of [base, `${base}-a`, `${base}-f`]) {
      expect(decide({ profile: "xyne-spaces", template }, { workspaceId: "ws-a" })).toMatchObject({ ok: true });
    }
    for (const template of [`${base}-z`, "euler-workspace-template-a", "kata-workspace-template"]) {
      expect(decide({ profile: "xyne-spaces", template }, { workspaceId: "ws-a" })).toMatchObject({ ok: false, status: 400 });
    }
    expect(decide({ profile: "alpha", template: "other-template" }, { workspaceId: "ws-a" })).toMatchObject({ ok: false, status: 400 });
  });

  it("a stored profile whose address cannot be carried is a server error, never a silently shorter list", () => {
    const decision = decide({ profile: "broken" }, { workspaceId: "ws-a" });
    expect(decision).toMatchObject({ ok: false, status: 500 });
    if (!decision.ok) expect(decision.error).not.toContain("s3cret");
  });
});

describe("gitScopeSigningKey", () => {
  it("is null until both the key and its id are set, and for a key that is not P-256", () => {
    state.config.clawGitScopePrivateKey = "";
    state.config.clawGitScopeKeyId = "";
    expect(gitScopeSigningKey()).toBeNull();
    state.config.clawGitScopePrivateKey = privatePem;
    expect(gitScopeSigningKey()).toBeNull();
    state.config.clawGitScopeKeyId = "git-scope-test";
    expect(gitScopeSigningKey()).toEqual(KEY);
    state.config.clawGitScopePrivateKey = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(gitScopeSigningKey()).toBeNull();
    state.config.clawGitScopePrivateKey = "not a pem";
    expect(gitScopeSigningKey()).toBeNull();
  });
});

describe("the branches a sandbox may push", () => {
  const APP = "github.com/acme/gamma";
  const listed = (pushBranches?: RepoSetupConfig["pushBranches"]) => {
    const config = { ...profile("gamma", "https://github.com/acme/gamma.git"), ...(pushBranches ? { pushBranches } : {}) };
    const result = decide({ profile: "gamma" }, { workspaceId: "ws-a" }, [{ key: "gamma", workspaceId: "ws-a", enabled: true, config }]);
    if (!result.ok) return result;
    const verified = verifyGitScope(result.token, { keys: { "git-scope-test": publicPem }, expected: { claim: "sbx-claim-1", namespace: "xyne-apps", template: config.template }, now: NOW + 10 });
    return verified.ok ? verified.scope.repos : verified;
  };

  it("go on the list when the profile names them", () => {
    expect(listed({ [APP]: ["fix/*"] })).toEqual([{ repo: APP, access: "rw", push: ["fix/*"] }]);
  });

  it("when the profile names none: the conversation's own claw/<tag>/*, which shows no id", () => {
    const repos = listed();
    expect(repos).toEqual([{ repo: APP, access: "rw", push: [`${branchPrefix("conv-1")}*`] }]);
    expect(JSON.stringify(repos)).not.toContain("conv-1");
    expect(branchPrefix("conv-1")).toMatch(/^claw\/[0-9a-f]{10}\/$/);
    expect(branchPrefix("conv-2")).not.toBe(branchPrefix("conv-1"));
  });

  it("a stored row with branches that are not allowed gets no list", () => {
    for (const bad of [["main"], ["*"], []]) expect(listed({ [APP]: bad })).toMatchObject({ ok: false, status: 500 });
  });
});
