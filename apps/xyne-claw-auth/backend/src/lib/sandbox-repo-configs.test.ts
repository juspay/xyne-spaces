import { describe, expect, it } from "vitest";
import type { RepoConfigMap } from "xyne-claw-shared";
import {
  parseRepoSetupConfigForSave,
  repoConfigOverridesFromRows,
  templateDiskRecordFromRows,
  type StoredRepoConfigRow,
} from "./sandbox-repo-configs.js";

/** No template holds anything: the profiles in these tests sit on the plain template unless a test says otherwise. */
const NOTHING_ON_RECORD: RepoConfigMap = {};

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
    expect(JSON.stringify(save({ [APP]: ["trunk"] }, { defaultBranch: "trunk" }))).toContain("default branch");
  });

  it("still applies the shape rules first", () => {
    expect(parseRepoSetupConfigForSave({ ...base, template: "" }, "p", NOTHING_ON_RECORD)).toMatchObject({ ok: false });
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

describe("repoConfigOverridesFromRows", () => {
  const config = { slug: "mine", name: "Mine", description: "", repoUrl: "https://git.example.net/ws-a/app.git", defaultBranch: "main", workDir: "/workspace/app", template: "mine-workspace-template", steps: [] };
  const row = (key: string, over: Partial<StoredRepoConfigRow> = {}): StoredRepoConfigRow => ({ orgId: "org-a", key, config, enabled: true, workspaceId: "ws-a", ...over });

  it("gives every reader a row's profile, and a switched-off one keeps its owner", () => {
    const [live, off] = repoConfigOverridesFromRows("org-a", [row("mine"), row("off", { enabled: false })]);
    expect(live).toEqual({ key: "mine", config, enabled: true, workspaceId: "ws-a" });
    expect(off).toMatchObject({ key: "off", enabled: false, workspaceId: "ws-a" });
  });

  it("reads one org's rows only, and none without an org", () => {
    const rows = [row("mine"), row("theirs", { orgId: "org-b" })];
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
  /** An approved environment: what its disk holds is what it was approved with. */
  const environment = (key: string, repos: string[], over: Partial<StoredRepoConfigRow> = {}): StoredRepoConfigRow => {
    const approvedConfig = profile(`${key}-workspace-template`, repos);
    return { orgId: ORG, key, config: approvedConfig, enabled: true, workspaceId: "ws-a", approvedRequestId: `req-${key}`, approvedConfig, ...over };
  };
  const save = (config: unknown, record: RepoConfigMap) => parseRepoSetupConfigForSave(config, "mine", record);

  describe("profiles in code", () => {
    const record = templateDiskRecordFromRows(ORG, [], { lotus, browser: profile("agent-workspace-browser-template", []) } as never);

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

  it("an approved environment's template holds what it was approved with, also once it is switched off", () => {
    for (const enabled of [true, false]) {
      const record = templateDiskRecordFromRows(ORG, [environment("shop", [MINE, TORANA], { enabled })], {});
      expect(save(profile("shop-workspace-template", [MINE, TORANA, PLUTO]), record)).toMatchObject({ ok: true });
      const fewer = save(profile("shop-workspace-template", [MINE]), record);
      expect(fewer).toMatchObject({ ok: false });
      expect(JSON.stringify(fewer)).toContain("bitbucket.example.net/lp/torana");
    }
  });

  it("an environment puts its own template on record and no other, and never through its live config", () => {
    const other = profile("birbal-workspace-template", [MINE]);
    for (const row of [environment("shop", [MINE], { approvedConfig: other }), { ...environment("shop", [MINE]), config: other, approvedRequestId: null, approvedConfig: null }, environment("shop", [MINE], { approvedConfig: { not: "a profile" } })]) {
      expect(templateDiskRecordFromRows(ORG, [row], {})).toEqual({});
    }
    // the profiles in code stay on record next to it
    expect(Object.keys(templateDiskRecordFromRows(ORG, [environment("shop", [MINE])], { lotus } as never)).sort()).toEqual(["lotus", "shop (approved request)"]);
  });

  it("two profiles in code on one template each have to list everything the other lists", () => {
    const ardra = profile("ardra-workspace-template", ["ssh://git@ssh.bitbucket.example.net/jbiz/ardra.git"]);
    const dashboard = profile("ardra-workspace-template", ["ssh://git@ssh.bitbucket.example.net/jbiz/ardra-dashboard.git"]);
    const record = templateDiskRecordFromRows(ORG, [], { ardra, "ardra-dashboard": dashboard } as never);
    for (const one of [ardra, dashboard]) expect(save(one, record)).toMatchObject({ ok: false });
    const both = profile("ardra-workspace-template", ["ssh://git@ssh.bitbucket.example.net/jbiz/ardra.git", "ssh://git@ssh.bitbucket.example.net/jbiz/ardra-dashboard.git"]);
    expect(save(both, record)).toMatchObject({ ok: true });
  });

  it("another org's environment never adds to this org's record", () => {
    expect(templateDiskRecordFromRows(ORG, [environment("shop", [MINE], { orgId: "org-b" })], {})).toEqual({});
  });
});
