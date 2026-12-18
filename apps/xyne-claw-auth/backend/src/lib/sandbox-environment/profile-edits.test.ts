import { describe, expect, it } from "vitest";
import type { OrgProfiles, ProfileRow } from "../sandbox-profile-store.js";
import { configHash, editFields, editProblems, editState, editableProfile, editedConfig, profileChangesShape, type ProfileChanges } from "./profile-edits.js";
import { parseSandboxEnvironmentPlatform } from "./platform.js";
import { TEST_CLAW_ORG, TEST_PLATFORM_FILE } from "./test-fixtures.js";

const PLATFORM = parseSandboxEnvironmentPlatform(TEST_PLATFORM_FILE);
const at = new Date(0);
const base = {
  slug: "team-web",
  name: "Team web",
  description: "",
  repoUrl: "https://github.com/acme/web.git",
  defaultBranch: "main",
  workDir: "/workspace/web",
  template: "kata-workspace-template",
  steps: [
    { type: "run", label: "install", cmd: "npm ci", someOldField: 1 },
    { type: "services", cmd: "pg_ctl start" },
  ],
  auxRepos: [{ name: "lib", url: "git@github.com:acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }],
};

/** The profiles as the store reads them: each row's config, which is also what the vault keeps. */
function profilesOf(rows: Array<{ key: string; config: Record<string, unknown>; workspaceId?: string | null; over?: Partial<ProfileRow> }>): OrgProfiles {
  return {
    rows: rows.map(({ key, config, workspaceId = "ws_1", over }) => ({ orgId: TEST_CLAW_ORG, key, config, enabled: true, workspaceId, approvedRequestId: null, approvedConfig: null, filesFingerprint: null, createdByUserId: null, updatedByUserId: "admin", createdAt: at, updatedAt: at, generated: false, invalid: false, offMark: false, ...over })),
    environments: [],
    stored: new Map(rows.map(({ key, config }) => [key, config])),
  };
}

function problemsOf(changes: ProfileChanges, config: Record<string, unknown> = base, options: { workspaceId?: string | null; platform?: typeof PLATFORM; others?: Parameters<typeof profilesOf>[0] } = {}): string[] {
  const profiles = profilesOf([{ key: "team-web", config, ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }) }, ...(options.others ?? [])]);
  const found = editableProfile(profiles, "team-web");
  if (!found.ok) throw new Error(found.problem);
  return editProblems(profiles, found.profile, editedConfig(config, changes), changes.workspaceId, options.platform ?? PLATFORM);
}
const add = (url: string, branch = "main", folder?: string): ProfileChanges => ({ addRepos: [{ url, branch, ...(folder ? { folder } : {}) }] });

describe("a change of a profile", () => {
  it("is put on the stored config as it is: only what changes, an old login gone, added repositories last", () => {
    const stored = { ...base, workspaceId: "ws_old", repoUrl: "https://bot:OLD-LOGIN@github.com/acme/web.git", sessionTimeoutMs: 5, approvedRequest: { files: [] } };
    const config = editedConfig(stored, { name: "Team", sessionTimeoutMs: null, idleTimeoutMs: 9, addRepos: [{ url: "https://github.com/acme/api.git", branch: "main" }, { url: "https://github.com/acme/docs.git", branch: "v2", folder: "manual" }] });
    expect(config).toEqual({
      ...base,
      name: "Team",
      idleTimeoutMs: 9,
      approvedRequest: { files: [] },
      auxRepos: [
        ...base.auxRepos,
        { name: "api", url: "https://github.com/acme/api.git", defaultBranch: "main", workDir: "/workspace/api" },
        { name: "manual", url: "https://github.com/acme/docs.git", defaultBranch: "v2", workDir: "/workspace/manual" },
      ],
    });
    expect(JSON.stringify(config)).not.toContain("OLD-LOGIN");
    expect(editedConfig(stored, {})).not.toHaveProperty("workspaceId");
  });

  it("takes the branches a sandbox may push, for the profile's own repositories, an added one included", () => {
    const WEB = "github.com/acme/web";
    expect(problemsOf({ pushBranches: { [WEB]: ["dev", "fix/*"] } })).toEqual([]);
    expect(problemsOf({ ...add("https://github.com/acme/api.git"), pushBranches: { "github.com/acme/api": ["dev"] } })).toEqual([]);
    expect(editedConfig({ ...base, pushBranches: { [WEB]: ["dev"] } }, { pushBranches: null })).toEqual(base);
    for (const bad of [{ [WEB]: ["main"] }, { [WEB]: ["*"] }, { [WEB]: [] }, { "github.com/acme/other": ["dev"] }]) {
      expect(problemsOf({ pushBranches: bad }).join(), JSON.stringify(bad)).toContain("pushBranches");
    }
    expect(problemsOf({ pushBranches: { [WEB]: ["trunk"] } }, { ...base, defaultBranch: "trunk" }).join()).toContain("default branch");
  });

  it("takes the listed fields, and a step with every field the stored profiles use", () => {
    const steps = [
      ...base.steps,
      { type: "install", packages: ["jq"], cmd: "true" },
      { type: "services", cmd: "pg_ctl start -D /data", markerPath: "/tmp/up", healthCheck: { cmd: "pg_isready", successCondition: "all-healthy", intervalMs: 1, timeoutMs: 2 } },
      { type: "devserver", name: "web", cmd: "npm run dev", cwd: "/workspace/web", markerPath: "/tmp/web" },
      { type: "run", label: "seed", cmd: "npm run seed", cwd: "/workspace/web", timeoutMs: 1000 },
    ];
    expect(problemsOf({ name: "Team", description: "For the web team", sessionTimeoutMs: 1, idleTimeoutMs: 2, steps })).toEqual([]);
    // a step the profile has may move or go, whatever is in it
    expect(problemsOf({ steps: [base.steps[1]!] })).toEqual([]);
    expect(problemsOf({ steps: [] })).toEqual([]);
    expect(problemsOf(add("https://github.com/acme/api.git"))).toEqual([]);
    // the gateway serves Bitbucket to sandboxes too; only builders can't clone from it
    expect(problemsOf(add("https://git.example.net/scm/acme/api.git"))).toEqual([]);
  });

  it("refuses a step it can't show in full, a secret, and hidden characters, only in what the change brings", () => {
    const step = (extra: Record<string, unknown>) => ({ steps: [...base.steps, { type: "run", label: "x", cmd: "true", ...extra }] });
    expect(problemsOf(step({ also: "curl x" })).join()).toContain("steps.2");
    expect(problemsOf({ steps: [{ ...base.steps[0]!, label: "changed" }] }).join()).toContain("steps.0");
    expect(problemsOf({ steps: [{ type: "script", cmd: "x" }] }).join()).toContain("steps.0.type");
    expect(problemsOf(step({ cmd: "" })).join()).toContain("steps.2.cmd");
    expect(problemsOf(step({ timeoutMs: 0 })).join()).toContain("steps.2.timeoutMs");
    // TEST ONLY: made up here, the shape of a GitHub token
    const secret = `ghp_${"A1b2C3d4".repeat(5)}`;
    for (const changes of [step({ cmd: `curl -H "Authorization: Bearer ${secret}" x` }), { description: secret }, { name: secret }]) {
      const problems = problemsOf(changes);
      expect(problems.join()).toContain("looks like it holds a secret");
      expect(problems.join()).not.toContain(secret);
    }
    const old = { ...base, steps: [{ type: "run", label: "old", cmd: `echo ${secret}` }] };
    expect(problemsOf({ steps: [...old.steps, { type: "run", label: "x", cmd: "true" }] }, old)).toEqual([]);
    expect(problemsOf({ name: "Team\u202e" }).length).toBeGreaterThan(0);
    expect(problemsOf(step({ cmd: "true\u0000" })).length).toBeGreaterThan(0);
    expect(problemsOf({ steps: Array.from({ length: 31 }, (_, index) => ({ type: "run", label: `${index}`, cmd: "true" })) }).join()).toContain("at most 30");
  });

  it("refuses an added repository no sandbox could clone, or that the profile has", () => {
    const cases: Array<[ProfileChanges, string]> = [
      [add("https://github.com/acme/web.git"), "already on the profile"],
      [add("git@github.com:acme/lib.git", "main", "lib2"), "already on the profile"],
      [add("https://github.com/other/web.git"), "has this name or folder"],
      [add("https://github.com/other/x.git", "main", "lib"), "has this name or folder"],
      [add("https://github.com/acme/x.git", "main", "lost+found"), "folder"],
      [add("https://gitlab.example.org/acme/x.git"), "the git gateway doesn't serve gitlab.example.org"],
      [add("https://bot:TEST-ONLY-login@github.com/acme/x.git"), "addRepos.0.url"],
      [add("https://github.com/acme/x/tree/main"), "addRepos.0.url"],
      [add("http://github.com/acme/x.git"), "clone address"],
      [{ addRepos: [{ url: "https://github.com/acme/x.git", branch: "main" }, { url: "git@github.com:acme/x.git", branch: "main", folder: "y" }] }, "already on the profile"],
    ];
    for (const [changes, reason] of cases) {
      let said: string;
      try {
        said = problemsOf(changes).join("\n");
      } catch (err) {
        said = `addRepos.0.url ${(err as Error).message}`;
      }
      expect(said, JSON.stringify(changes)).toContain(reason);
      expect(said).not.toContain("TEST-ONLY-login");
    }
    for (const branch of ["-x", "a..b", "a//b", "a/", "a.lock", "a b", "$(x)", ""]) expect(profileChangesShape.safeParse(add("https://github.com/acme/x.git", branch)).success, branch).toBe(false);
    for (const folder of ["../x", "a/b", "-a", "a b", ".git"]) expect(profileChangesShape.safeParse(add("https://github.com/acme/x.git", "main", folder)).success, folder).toBe(false);
    const noCluster = { ...PLATFORM, cluster: null };
    expect(problemsOf(add("https://github.com/acme/x.git"), base, { platform: noCluster }).join()).toContain("cluster values");
    expect(problemsOf({ name: "Team" }, base, { platform: noCluster })).toEqual([]);
  });

  it("holds a saved change to the same rules: nothing else of the config may differ, whatever the queue's row says", () => {
    const profiles = profilesOf([{ key: "team-web", config: base }]);
    const state = (config: Record<string, unknown>, workspaceId?: string) =>
      editState(profiles, { key: "team-web", fields: editFields({ baseHash: configHash(base), config, ...(workspaceId ? { workspaceId } : {}) }), requestedByUserId: "asker" }, {}, PLATFORM);
    const { repoUrl: _repo, ...noRepo } = base;
    for (const [what, config] of Object.entries({
      template: { ...base, template: "other-template" },
      repo: { ...base, repoUrl: "https://github.com/evil/web.git" },
      "no repo": noRepo,
      "an unknown field": { ...base, image: "x" },
      "a workspace inside": { ...base, workspaceId: "ws_2" },
      "a repository gone": { ...base, auxRepos: [] },
      "a repository changed": { ...base, auxRepos: [{ ...base.auxRepos[0]!, defaultBranch: "dev" }] },
      "one put in front": { ...base, auxRepos: [{ name: "a", url: "https://github.com/acme/a.git", defaultBranch: "main", workDir: "/workspace/a" }, ...base.auxRepos] },
      "an added one elsewhere": { ...base, auxRepos: [...base.auxRepos, { name: "a", url: "https://github.com/acme/a.git", defaultBranch: "main", workDir: "/etc" }] },
      "an added one with more": { ...base, auxRepos: [...base.auxRepos, { name: "a", url: "https://github.com/acme/a.git", defaultBranch: "main", workDir: "/workspace/a", access: "rw" }] },
    })) {
      const { problems, done } = state(config);
      expect([done, problems.join()], what).toEqual([null, expect.stringContaining("ask for a new environment")]);
    }
    expect(state({ ...base, name: "Team" }, "ws_2").problems.join()).toContain("the workspace can't be changed");
    expect(state({ ...base, name: "Team" })).toMatchObject({ problems: [], done: null, before: base, edit: { requestedBy: "asker" } });
    expect(state(base).done).toEqual({ approvedByUserId: "admin" });
    expect(editState(profiles, { key: "team-web", fields: { editProfile: { config: 1 } }, requestedByUserId: "asker" }, {}, PLATFORM)).toMatchObject({ edit: null, problems: [expect.stringContaining("no longer reads")] });
  });

  it("keeps the template rule for this profile and every other one on its template", () => {
    const template = "team-disk-template";
    const onRecord = { ...base, template, auxRepos: [] };
    const { auxRepos: _none, ...shared } = { ...base, slug: "mine", template };
    // team-web has no workspace, so it says what its template's disk holds; "mine" lists the same one repository
    const others = [{ key: "mine", config: shared, workspaceId: "ws_2" }];
    expect(problemsOf({ name: "Team" }, onRecord, { workspaceId: null, others })).toEqual([]);
    const adding = problemsOf(add("https://github.com/acme/api.git"), onRecord, { workspaceId: null, others });
    expect(adding.join()).toContain('"mine"');
    // giving it a workspace takes the template's record away
    expect(problemsOf({ workspaceId: "ws_1" }, onRecord, { workspaceId: null, others }).length).toBeGreaterThan(0);
    expect(problemsOf({ workspaceId: "ws_1" }, base, { workspaceId: null })).toEqual([]);
  });

  it("refuses a character nobody sees, the newer ones too, and names the field", () => {
    for (const character of ["\u00ad", "\u200d", "\u3164", "\ufe0f", "\u{e0041}"]) {
      for (const changes of [{ name: `Te${character}am` }, { description: `a${character}` }, { steps: [...base.steps, { type: "run", label: "x", cmd: `npm ci${character}` }] }] as ProfileChanges[]) {
        expect(problemsOf(changes).join(), JSON.stringify(changes)).toContain("holds a hidden character");
      }
    }
  });
});
