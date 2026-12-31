import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_REPO_CONFIGS, type RepoConfigMap } from "xyne-claw-shared";
import { gitScopeReposForProfile } from "xyne-claw-shared/git-scope";
import {
  builtInsFor,
  effectiveRepoConfigsFromRows,
  forgetSandboxProfiles,
  parseRepoSetupConfig,
  parseRepoSetupConfigForSave,
  parseStoredRepoSetupConfig,
  repoConfigOverridesFromRows,
  sameRepoConfig,
  sandboxProfileProblem,
  templateDiskRecordFromRows,
  withoutMissingPin,
  type StoredRepoConfigRow,
} from "./sandbox-repo-configs.js";

const plane = vi.hoisted(() => ({ profiles: vi.fn() }));
const stored = vi.hoisted(() => ({ find: vi.fn(async (_org: string, _key: string): Promise<unknown> => null) }));
vi.mock("../repositories/index.js", () => ({ sandboxRepoConfigRepository: stored }));
vi.mock("./data-plane.js", () => ({ orgSandboxProfiles: plane.profiles }));

/** No template holds anything: the profiles in these tests sit on the plain template unless a test says otherwise. */
const NOTHING_ON_RECORD: RepoConfigMap = {};

describe("sameRepoConfig", () => {
  it("ignores key order and undefined fields, catches real edits", () => {
    const code = { name: "x", steps: [{ type: "run", cmd: "a" }], ports: { web: 3000 } };
    expect(sameRepoConfig(code, { ports: { web: 3000 }, steps: [{ cmd: "a", type: "run" }], name: "x", cwd: undefined })).toBe(true);
    expect(sameRepoConfig(code, { ...code, name: "y" })).toBe(false);
  });
});

describe("parseRepoSetupConfigForSave", () => {
  const base = {
    slug: "p",
    name: "P",
    description: "",
    repoUrl: "https://github.com/acme/app.git",
    defaultBranch: "main",
    workDir: "/workspace/app",
    template: "kata-workspace-template",
    steps: [],
    auxRepos: [{ name: "lib", url: "ssh://git@ssh.bitbucket.example.net/lp/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }],
  };

  it("accepts a profile whose addresses are clean, and a profile with no repo", () => {
    expect(parseRepoSetupConfigForSave(base, "p", NOTHING_ON_RECORD)).toMatchObject({ ok: true });
    const { repoUrl: _repoUrl, auxRepos: _auxRepos, ...noRepo } = base;
    expect(parseRepoSetupConfigForSave(noRepo, "p", NOTHING_ON_RECORD)).toMatchObject({ ok: true });
  });

  it("refuses a login in the main or an extra address, naming the field and not the address", () => {
    const main = parseRepoSetupConfigForSave({ ...base, repoUrl: "https://x-access-token:ghs_SECRET@github.com/acme/app.git" }, "p", NOTHING_ON_RECORD);
    expect(main).toMatchObject({ ok: false });
    expect(JSON.stringify(main)).toContain("repoUrl carries a login");
    expect(JSON.stringify(main)).not.toContain("ghs_SECRET");

    const extra = parseRepoSetupConfigForSave({ ...base, auxRepos: [{ ...base.auxRepos[0], url: "https://ghp_SECRET@github.com/acme/lib.git" }] }, "p", NOTHING_ON_RECORD);
    expect(extra).toMatchObject({ ok: false });
    expect(JSON.stringify(extra)).toContain("auxRepos[0].url carries a login");
    // the entry is named by its place only, never by the name its author gave it
    expect(JSON.stringify(extra)).not.toContain('(\\"lib\\")');
    expect(JSON.stringify(extra)).not.toContain("ghp_SECRET");
  });

  it("refuses an address that cannot be put on a list at all", () => {
    expect(parseRepoSetupConfigForSave({ ...base, repoUrl: "not-a-repository" }, "p", NOTHING_ON_RECORD)).toMatchObject({ ok: false });
    expect(parseRepoSetupConfigForSave({ ...base, repoUrl: "https://github.com/acme/app.git?token=x" }, "p", NOTHING_ON_RECORD)).toMatchObject({ ok: false });
  });

  it("takes the branches a sandbox may push, by repo, and refuses bad ones and ones covering the default branch", () => {
    const APP = "github.com/acme/app";
    const save = (pushBranches: unknown, over: object = {}) => parseRepoSetupConfigForSave({ ...base, ...over, pushBranches }, "p", NOTHING_ON_RECORD);
    expect(save({ [APP]: ["fix/*"] })).toMatchObject({ ok: true, config: { pushBranches: { [APP]: ["fix/*"] } } });
    for (const bad of [[], ["refs/heads/dev"], ["a*b"], ["*"], ["main"], ["m*"], ["release-1"], ["Rel*"], "dev"]) {
      const refused = save({ [APP]: bad });
      expect(refused).toMatchObject({ ok: false });
      expect(JSON.stringify(refused)).toContain("pushBranches");
    }
    expect(save({ "github.com/acme/other": ["dev"] })).toMatchObject({ ok: false });
    expect(JSON.stringify(save({ [APP]: ["staging"] }, { defaultBranch: "staging" }))).toContain("default branch");
  });

  it("still applies the shape rules first", () => {
    expect(parseRepoSetupConfigForSave({ ...base, template: "" }, "p", NOTHING_ON_RECORD)).toMatchObject({ ok: false });
  });

  it("reading a stored row is unchanged: a row saved earlier with a login still loads", () => {
    expect(parseRepoSetupConfig({ ...base, repoUrl: "https://x-access-token:old@github.com/acme/app.git" })).toMatchObject({ ok: true });
  });

  it("template rule: refuses a profile whose template holds repos it does not list, naming them; allows it once it does", () => {
    const builtIns = {
      lotus: { ...base, slug: "lotus", repoUrl: "ssh://git@ssh.bitbucket.example.net/lp/torana.git", template: "lotus-workspace-template", auxRepos: undefined },
    } as never;
    const refused = parseRepoSetupConfigForSave({ ...base, template: "lotus-workspace-template" }, "mine", builtIns);
    expect(refused).toMatchObject({ ok: false });
    expect(JSON.stringify(refused)).toContain('sandbox profile \\"mine\\"');
    expect(JSON.stringify(refused)).toContain("bitbucket.example.net/lp/torana");

    const allowed = parseRepoSetupConfigForSave(
      { ...base, template: "lotus-workspace-template", auxRepos: [{ name: "torana", url: "ssh://git@ssh.bitbucket.example.net/lp/torana.git", defaultBranch: "master", workDir: "/workspace/torana" }] },
      "mine",
      builtIns,
    );
    expect(allowed).toMatchObject({ ok: true });
    // a template with nothing baked in stays open
    expect(parseRepoSetupConfigForSave({ ...base, template: "kata-workspace-template" }, "mine", builtIns)).toMatchObject({ ok: true });
  });
});

describe("the save check: what the security reviews found", () => {
  const base = {
    slug: "p",
    name: "P",
    description: "",
    repoUrl: "https://github.com/acme/app.git",
    defaultBranch: "main",
    workDir: "/workspace/app",
    template: "kata-workspace-template",
    steps: [],
  };
  const save = (repoUrl: string) => parseRepoSetupConfigForSave({ ...base, repoUrl }, "p", NOTHING_ON_RECORD);

  it("refuses a login with no scheme in front, and any ssh account other than git", () => {
    for (const address of [
      "bot:TOKEN@git.example.net/org/repo.git",
      "TOKEN@git.example.net/org/repo.git",
      "ssh://ghp_TOKEN@git.example.net/org/repo.git",
      "ssh://git%3ATOKEN@git.example.net/org/repo.git",
      "ghp_TOKEN@git.example.net:org/repo.git",
      "ssh://$(touch${IFS}MARK)@git.example.net/org/repo.git",
    ]) {
      const result = save(address);
      expect(result, address).toMatchObject({ ok: false });
      expect(JSON.stringify(result), address).not.toContain("TOKEN");
    }
    expect(save("ssh://git@git.example.net/org/repo.git")).toMatchObject({ ok: true });
    expect(save("git@git.example.net:org/repo.git")).toMatchObject({ ok: true });
  });

  it("refuses a web page link and a path that one reader would resolve and another would not", () => {
    for (const address of [
      "https://git.example.net/other-org/secret/tree/../../../my-org/my-repo",
      "https://git.example.net/other-org/secret/pull/7",
      "https://git.example.net/projects/OTHER/repos/secret/browse",
      "https://git.example.net/other-org/secret/pull/%2e%2e/%2e%2e/my-org/my-repo",
      "https://git.example.net/my-org/../other-org/secret",
    ]) {
      const result = save(address);
      expect(result, address).toMatchObject({ ok: false });
      expect(JSON.stringify(result), address).toContain("repoUrl ");
      expect(JSON.stringify(result), address).not.toContain("secret");
    }
  });
});

describe("parseStoredRepoSetupConfig: every reader of a stored row gets clean addresses", () => {
  const stored = {
    slug: "old",
    name: "Old",
    description: "",
    repoUrl: "https://deploy-bot:OLD-TOKEN@git.example.net/ws-a/app.git",
    defaultBranch: "main",
    workDir: "/workspace/app",
    template: "kata-workspace-template",
    steps: [],
    auxRepos: [
      { name: "lib", url: "https://x:OLD-TOKEN@git.example.net/ws-a/lib.git?t=OLD-TOKEN", defaultBranch: "main", workDir: "/workspace/lib" },
      { name: "docs", url: "https://bitbucket.example.net/projects/WS/repos/docs/browse", defaultBranch: "main", workDir: "/workspace/docs" },
    ],
  };

  it("drops a login saved before the save check existed, and cuts a browse link down to its clone address", () => {
    const parsed = parseStoredRepoSetupConfig(stored);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.config.repoUrl).toBe("https://git.example.net/ws-a/app.git");
    expect(parsed.config.auxRepos?.map((aux) => aux.url)).toEqual(["https://git.example.net/ws-a/lib.git", "https://bitbucket.example.net/scm/WS/docs.git"]);
    expect(JSON.stringify(parsed.config)).not.toContain("OLD-TOKEN");
  });

  it("so the row an owner gets back, sent again unchanged, passes the save check (an old profile can be edited again)", () => {
    // what the owner's editor did before: send the stored address back as it was read
    expect(parseRepoSetupConfigForSave(stored, "old", NOTHING_ON_RECORD)).toMatchObject({ ok: false });
    const parsed = parseStoredRepoSetupConfig(stored);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parseRepoSetupConfigForSave({ ...parsed.config, description: "edited" }, "old", NOTHING_ON_RECORD)).toMatchObject({ ok: true });
  });

  it("is what the loader hands to every reader, and a workspace's own switched-off row keeps its owner", () => {
    const rows: StoredRepoConfigRow[] = [
      { orgId: "org-a", key: "old", config: stored, enabled: true, workspaceId: "ws-a" },
      { orgId: "org-a", key: "off", config: stored, enabled: false, workspaceId: "ws-a" },
    ];
    const [live, off] = repoConfigOverridesFromRows("org-a", rows);
    expect(live?.config.repoUrl).toBe("https://git.example.net/ws-a/app.git");
    expect(off).toMatchObject({ key: "off", enabled: false, workspaceId: "ws-a" });
  });

  it("reads one org's rows only: another org's, and a row with no org, are never read", () => {
    const rows: StoredRepoConfigRow[] = [
      { orgId: "org-a", key: "mine", config: stored, enabled: true, workspaceId: "ws-a" },
      { orgId: "org-b", key: "theirs", config: stored, enabled: true, workspaceId: "ws-a" },
      { orgId: null, key: "old", config: stored, enabled: true, workspaceId: "ws-a" },
    ];
    expect(repoConfigOverridesFromRows("org-a", rows).map((o) => o.key)).toEqual(["mine"]);
    expect(repoConfigOverridesFromRows(null, rows)).toEqual([]);
  });
});

describe("the template rule at save, and where its record comes from", () => {
  const profile = (template: string, repos: string[]) => ({
    slug: "x",
    name: "X",
    description: "",
    ...(repos[0] ? { repoUrl: repos[0] } : {}),
    defaultBranch: "main",
    workDir: "/workspace/x",
    template,
    steps: [],
    ...(repos.length > 1 ? { auxRepos: repos.slice(1).map((url, i) => ({ name: `aux${i}`, url, defaultBranch: "main", workDir: `/workspace/a${i}` })) } : {}),
  });
  const TORANA = "ssh://git@ssh.bitbucket.example.net/lp/torana.git";
  const PLUTO = "ssh://git@ssh.bitbucket.example.net/lp/pluto.git";
  const MINE = "https://github.com/acme/mine.git";
  const lotus = profile("lotus-workspace-template", [TORANA, PLUTO]);
  const ORG = "org-a";
  const row = (key: string, config: unknown, workspaceId: string | null = null, enabled = true, orgId: string | null = ORG): StoredRepoConfigRow => ({ orgId, key, config, enabled, workspaceId });
  const save = (config: unknown, record: RepoConfigMap) => parseRepoSetupConfigForSave(config, "mine", record);

  // the same world twice: the profiles in code, and the code list empty with the same profiles as rows that have no owner
  const worlds: Array<[string, RepoConfigMap]> = [
    ["profiles in code", templateDiskRecordFromRows(ORG, [], { lotus, browser: profile("agent-workspace-browser-template", []) } as never)],
    ["no profiles in code, the same ones as rows with no workspace owner", templateDiskRecordFromRows(ORG, [row("lotus", lotus), row("browser", profile("agent-workspace-browser-template", []))], {})],
  ];

  describe.each(worlds)("%s", (_name, record) => {
    it("refuses a template whose contents are not on record", () => {
      const result = save(profile("birbal-workspace-template", [MINE]), record);
      expect(result).toMatchObject({ ok: false });
      expect(JSON.stringify(result)).toContain("are not on record");
    });

    it("takes any repos on the plain template, and on a template whose only profiles list no repo", () => {
      expect(save(profile("kata-workspace-template", [MINE, TORANA]), record)).toMatchObject({ ok: true });
      expect(save(profile("agent-workspace-browser-template", [MINE]), record)).toMatchObject({ ok: true });
    });

    it("the disk may hold fewer repos than the profile lists, never more", () => {
      expect(save(profile("lotus-workspace-template", [TORANA, PLUTO]), record)).toMatchObject({ ok: true });
      expect(save(profile("lotus-workspace-template", [MINE, TORANA, PLUTO]), record)).toMatchObject({ ok: true });
      const fewer = save(profile("lotus-workspace-template", [MINE, TORANA]), record);
      expect(fewer).toMatchObject({ ok: false });
      expect(JSON.stringify(fewer)).toContain("bitbucket.example.net/lp/pluto");
      // a copy of the template is the same template
      expect(save(profile("lotus-workspace-template-b", [MINE]), record)).toMatchObject({ ok: false });
    });
  });

  it("a switched-off row with no owner still counts: switching a profile off does not empty a disk", () => {
    const record = templateDiskRecordFromRows(ORG, [row("lotus", lotus, null, false)], {});
    expect(save(profile("lotus-workspace-template", [MINE]), record)).toMatchObject({ ok: false });
  });

  it("a workspace's own row never adds to the record: a workspace cannot put a template on record", () => {
    const record = templateDiskRecordFromRows(ORG, [row("theirs", profile("birbal-workspace-template", [MINE]), "ws-a")], {});
    expect(record).toEqual({});
    expect(save(profile("birbal-workspace-template", [MINE]), record)).toMatchObject({ ok: false });
  });

  it("a row with no owner under the key of a profile in code is kept next to it, so a row cannot make the record smaller", () => {
    const shorter = profile("lotus-workspace-template", [TORANA]);
    const record = templateDiskRecordFromRows(ORG, [row("lotus", shorter)], { lotus } as never);
    expect(Object.keys(record).sort()).toEqual(["lotus", "lotus (stored)"]);
    // the profile in code still says pluto is on that disk
    expect(save(profile("lotus-workspace-template", [MINE, TORANA]), record)).toMatchObject({ ok: false });
    // and a row that moves the key to another template puts that template on record as well
    const moved = templateDiskRecordFromRows(ORG, [row("lotus", profile("other-workspace-template", [MINE]))], { lotus } as never);
    expect(save(profile("other-workspace-template", [TORANA]), moved)).toMatchObject({ ok: false });
    expect(save(profile("other-workspace-template", [MINE, TORANA]), moved)).toMatchObject({ ok: true });
  });

  it("a profile with no workspace owner is itself part of the record, and the row it replaces is not held against it", () => {
    const rows = [row("lotus", lotus)];
    const onlyTorana = profile("lotus-workspace-template", [TORANA]);
    // the stored row, still counted, says pluto is on that disk
    expect(parseRepoSetupConfigForSave(onlyTorana, "lotus", templateDiskRecordFromRows(ORG, rows, {}), true)).toMatchObject({ ok: false });
    // left out, the save itself is what puts the template on record: with no profiles in code, an admin can still change one
    expect(parseRepoSetupConfigForSave(onlyTorana, "lotus", templateDiskRecordFromRows(ORG, rows, {}, "lotus"), true)).toMatchObject({ ok: true });
    // a workspace's own profile never does that: for it the template is simply not on record
    expect(parseRepoSetupConfigForSave(onlyTorana, "mine", templateDiskRecordFromRows(ORG, rows, {}, "lotus"), false)).toMatchObject({ ok: false });
    // a profile in code under the same key still counts: the row cannot drop a repo the code lists
    expect(parseRepoSetupConfigForSave(onlyTorana, "lotus", templateDiskRecordFromRows(ORG, rows, { lotus } as never, "lotus"), true)).toMatchObject({ ok: false });
    // and it may list more than the code does, then less again
    const more = profile("lotus-workspace-template", [TORANA, PLUTO, MINE]);
    expect(parseRepoSetupConfigForSave(more, "lotus", templateDiskRecordFromRows(ORG, rows, { lotus } as never, "lotus"), true)).toMatchObject({ ok: true });
    expect(parseRepoSetupConfigForSave(lotus, "lotus", templateDiskRecordFromRows(ORG, [row("lotus", more)], { lotus } as never, "lotus"), true)).toMatchObject({ ok: true });
  });

  it("two profiles with no owner on one template each have to list everything the other lists", () => {
    const ardra = profile("ardra-workspace-template", ["ssh://git@ssh.bitbucket.example.net/jbiz/ardra.git"]);
    const dashboard = profile("ardra-workspace-template", ["ssh://git@ssh.bitbucket.example.net/jbiz/ardra-dashboard.git"]);
    const record = templateDiskRecordFromRows(ORG, [row("ardra", ardra), row("ardra-dashboard", dashboard)], {});
    for (const one of [ardra, dashboard]) expect(save(one, record)).toMatchObject({ ok: false });
    const both = profile("ardra-workspace-template", ["ssh://git@ssh.bitbucket.example.net/jbiz/ardra.git", "ssh://git@ssh.bitbucket.example.net/jbiz/ardra-dashboard.git"]);
    expect(save(both, record)).toMatchObject({ ok: true });
  });

  it("another org's row with no workspace owner never adds to this org's record", () => {
    expect(templateDiskRecordFromRows(ORG, [row("lotus", lotus, null, true, "org-b"), row("old", lotus, null, true, null)], {})).toEqual({});
  });

  it("an invalid stored row adds nothing and breaks nothing", () => {
    expect(templateDiskRecordFromRows(ORG, [row("junk", { not: "a profile" })], {})).toEqual({});
  });
});

describe("the code's profiles an org has", () => {
  const withRepos = Object.entries(DEFAULT_REPO_CONFIGS).filter(([, p]) => p.repoUrl || p.auxRepos?.length).map(([key]) => key);
  const plain = Object.keys(DEFAULT_REPO_CONFIGS).filter((key) => !withRepos.includes(key)).sort();
  const key = withRepos[0]!;
  const builtIn = DEFAULT_REPO_CONFIGS[key]!;
  const target = [key, builtIn.template, ...gitScopeReposForProfile(builtIn)].join(" ");
  const keysOf = async (orgId: string | null) => Object.keys(await builtInsFor(orgId)).sort();
  beforeEach(() => {
    for (const org of ["org-a", "org-b"]) forgetSandboxProfiles(org);
    plane.profiles.mockReset().mockImplementation(async (org: string) => (org === "org-a" ? [{ profile: key, template: "t", repos: [] }] : []));
  });

  it("the ones that list repos are for the orgs the data plane lists them for; the others for every org", async () => {
    expect(await keysOf("org-a")).toEqual([...plain, key].sort());
    expect(await keysOf("org-b")).toEqual(plain);
    expect(await keysOf(null)).toEqual(plain);
  });

  it("keeps an org's list for a while, until its admins change it", async () => {
    await builtInsFor("org-a");
    await builtInsFor("org-a");
    expect(plane.profiles).toHaveBeenCalledTimes(1);
    forgetSandboxProfiles("org-a");
    plane.profiles.mockResolvedValue([]);
    expect(await keysOf("org-a")).toEqual(plain);
  });

  it("goes on without them while the data plane doesn't answer, and asks again", async () => {
    plane.profiles.mockRejectedValueOnce(new Error("down"));
    expect(await keysOf("org-a")).toEqual(plain);
    expect(await keysOf("org-a")).toContain(key);
  });

  it("a workspace's own row under a built-in's key is ignored, whether or not the org has the built-in", async () => {
    for (const orgId of ["org-a", "org-b"]) {
      const row: StoredRepoConfigRow = { orgId, key, config: { ...builtIn, name: "mine" }, enabled: true, workspaceId: "ws-1" };
      expect(await effectiveRepoConfigsFromRows(orgId, [row], "ws-1")).toEqual(await builtInsFor(orgId));
    }
  });

  it("a run's config leaves out a pin on a built-in its org doesn't have, and keeps any other", async () => {
    expect(await withoutMissingPin("org-b", { model: "m", sandboxRepo: key })).toEqual({ model: "m" });
    expect(await withoutMissingPin("org-a", { model: "m", sandboxRepo: key })).toEqual({ model: "m", sandboxRepo: key });
    for (const config of [{}, { sandboxRepo: "browser" }, { sandboxRepo: "own-profile" }]) {
      expect(await withoutMissingPin("org-b", config)).toEqual(config);
    }
  });

  const own = { slug: "own", name: "Own", description: "", repoUrl: "https://github.com/acme/app.git", defaultBranch: "main", workDir: "/w", template: "own-template", steps: [], pushBranches: { "github.com/acme/app": ["dev"] } };

  it("a workspace's own profile is marked listed only by the data plane's list, and then names no branches", async () => {
    const row: StoredRepoConfigRow = { orgId: "org-a", key: "own", config: { ...own, listed: true }, enabled: true, workspaceId: "ws-1" };
    expect((await effectiveRepoConfigsFromRows("org-a", [row], "ws-1"))["own"]).toEqual({ ...own, workspaceId: "ws-1" });
    forgetSandboxProfiles("org-a");
    plane.profiles.mockResolvedValue([{ profile: "own" }]);
    const { pushBranches: _named, ...rest } = own;
    expect((await effectiveRepoConfigsFromRows("org-a", [row], "ws-1"))["own"]).toEqual({ ...rest, workspaceId: "ws-1", listed: true });
  });

  it("asks a data plane that doesn't answer once per read of the profiles", async () => {
    plane.profiles.mockRejectedValue(new Error("slow"));
    expect(Object.keys(await effectiveRepoConfigsFromRows("org-a", [])).sort()).toEqual(plain);
    expect(plane.profiles).toHaveBeenCalledTimes(1);
  });

  it("an add names a profile the org can have, with its own template and repos", async () => {
    stored.find.mockImplementation(async (org, k) => (org === "org-a" && k === "own" ? { workspaceId: "ws-1", config: own } : null));
    for (const good of [target, "own own-template github.com/acme/app"]) expect(await sandboxProfileProblem("org-a", good)).toBeUndefined();
    for (const other of [key, `${target} github.com/acme/more`, target.replace(builtIn.template, "other-template"), "own own-template github.com/acme/other"]) {
      expect(await sandboxProfileProblem("org-a", other)).toBe("profile-mismatch");
    }
    expect(await sandboxProfileProblem("org-a", "typo own-template github.com/acme/app")).toBe("unknown-profile");
    expect(await sandboxProfileProblem("org-b", "own own-template github.com/acme/app")).toBe("unknown-profile");
  });

  it("a refused save names a built-in's repos only to an org that has it", async () => {
    const mine = { slug: "p", name: "P", description: "", repoUrl: "https://github.com/acme/app.git", defaultBranch: "main", workDir: "/w", template: builtIn.template, steps: [] };
    const save = async (orgId: string) => parseRepoSetupConfigForSave(mine, "p", DEFAULT_REPO_CONFIGS, false, await builtInsFor(orgId));
    const repo = gitScopeReposForProfile(builtIn)[0]!;
    expect(await save("org-a")).toMatchObject({ ok: false, error: expect.stringContaining(repo) });
    expect(await save("org-b")).toEqual({ ok: false, error: `template "${builtIn.template}" can't be used by this profile` });
  });
});
