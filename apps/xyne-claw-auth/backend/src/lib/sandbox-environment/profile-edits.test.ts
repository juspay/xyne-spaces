import { describe, expect, it } from "vitest";
import type { OrgProfiles, ProfileRow } from "../sandbox-profile-store.js";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { configHash, editFields, editProblems, editState, editableProfile, profileChangesShape, type ProfileChanges } from "./profile-edits.js";
import { editedConfig } from "xyne-claw-shared/sandbox-env/profile-changes";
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
  template: "team-web-workspace-template",
  steps: [
    { type: "run", label: "install", cmd: "npm ci", more: 1 },
    { type: "services", cmd: "pg_ctl start" },
  ],
  auxRepos: [{ name: "lib", url: "git@github.com:acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }],
};

/** The profiles as the store reads them: approved environments, each with the config the vault keeps and what is on its disk. */
function profilesOf(rows: Array<{ key: string; config: Record<string, unknown>; over?: Partial<ProfileRow> }>): OrgProfiles {
  return {
    rows: rows.map(({ key, config, over }) => ({ orgId: TEST_CLAW_ORG, key, config, enabled: true, workspaceId: "ws_1", approvedRequestId: `req-${key}`, approvedConfig: config, filesFingerprint: "f", createdByUserId: "admin", updatedByUserId: "admin", createdAt: at, updatedAt: at, generated: true, invalid: false, offMark: false, ...over })),
    environments: [],
    stored: new Map(rows.flatMap(({ key, config, over }) => (over?.invalid ? [] : [[key, config] as const]))),
  };
}

function problemsOf(changes: ProfileChanges, config: Record<string, unknown> = base, platform: typeof PLATFORM = PLATFORM): string[] {
  const profiles = profilesOf([{ key: "team-web", config }]);
  const found = editableProfile(profiles, "team-web");
  if (!found.ok) throw new Error(found.problem);
  return editProblems(profiles, found.profile, editedConfig(config, changes), platform);
}
const add = (url: string, branch = "main", folder?: string): ProfileChanges => ({ addRepos: [{ url, branch, ...(folder ? { folder } : {}), access: "r" }] });

describe("a change of a profile", () => {
  it("starts from an approved environment only: no built-in, no row the store doesn't use, no unknown name", () => {
    const [builtIn] = Object.keys(DEFAULT_REPO_CONFIGS);
    const profiles = profilesOf([{ key: "team-web", config: base }, { key: builtIn!, config: {}, over: { generated: false, offMark: true, enabled: false, workspaceId: null } }, { key: "broken", config: {}, over: { invalid: true, generated: false, enabled: false, workspaceId: null } }]);
    expect(editableProfile(profiles, "team-web")).toMatchObject({ ok: true, profile: { workspaceId: "ws_1", stored: base } });
    for (const [key, problem] of [[builtIn!, "changes only in code"], ["broken", "can't be changed"], ["nobody", "no sandbox profile"]] as const) {
      expect(editableProfile(profiles, key), key).toEqual({ ok: false, problem: expect.stringContaining(problem) });
    }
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
    expect(problemsOf({ addRepos: [{ url: "https://github.com/acme/api.git", branch: "main", access: "rw" }] })).toEqual([]);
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
      [{ addRepos: [{ url: "https://github.com/acme/x.git", branch: "main", access: "r" }, { url: "git@github.com:acme/x.git", branch: "main", folder: "y", access: "rw" }] }, "already on the profile"],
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
    // an added repository's access is always given, read only or read and write, and a refusal names it
    for (const access of [undefined, "w", "RW", "", null]) {
      const parsed = profileChangesShape.safeParse({ addRepos: [{ url: "https://github.com/acme/x.git", branch: "main", ...(access === undefined ? {} : { access }) }] });
      expect(parsed.error?.issues.map((issue) => issue.path.join(".")), String(access)).toEqual(["addRepos.0.access"]);
    }
    const noCluster = { ...PLATFORM, cluster: null };
    expect(problemsOf(add("https://github.com/acme/x.git"), base, noCluster).join()).toContain("cluster values");
    expect(problemsOf({ name: "Team" }, base, noCluster)).toEqual([]);
  });

  it("holds a saved change to the same rules: nothing else of the config may differ, whatever the queue's row says", () => {
    const profiles = profilesOf([{ key: "team-web", config: base }]);
    const state = (config: Record<string, unknown>) => editState(profiles, { key: "team-web", fields: editFields({ baseHash: configHash(base), config }), requestedByUserId: "asker" }, {}, PLATFORM);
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
      "an added one with more": { ...base, auxRepos: [...base.auxRepos, { name: "a", url: "https://github.com/acme/a.git", defaultBranch: "main", workDir: "/workspace/a", access: "rw", hook: "id" }] },
      "an added one without its access": { ...base, auxRepos: [...base.auxRepos, { name: "a", url: "https://github.com/acme/a.git", defaultBranch: "main", workDir: "/workspace/a" }] },
      "an added one with another access": { ...base, auxRepos: [...base.auxRepos, { name: "a", url: "https://github.com/acme/a.git", defaultBranch: "main", workDir: "/workspace/a", access: "w" }] },
    })) {
      const { problems, done } = state(config);
      expect([done, problems.join()], what).toEqual([null, expect.stringContaining("ask for a new environment")]);
    }
    expect(state({ ...base, name: "Team" })).toMatchObject({ problems: [], done: null, before: base, workspaceId: "ws_1", edit: { requestedBy: "asker" } });
    for (const access of ["r", "rw"]) expect(state({ ...base, auxRepos: [...base.auxRepos, { name: "a", url: "https://github.com/acme/a.git", defaultBranch: "main", workDir: "/workspace/a", access }] }).problems, access).toEqual([]);
    expect(state(base).done).toEqual({ approvedByUserId: "admin" });
    // a change says nothing but the config: a saved one that names a workspace is not read
    for (const saved of [{ config: 1 }, { baseHash: configHash(base), config: { ...base, name: "Team" }, workspaceId: "ws_2" }]) {
      expect(editState(profiles, { key: "team-web", fields: { editProfile: saved }, requestedByUserId: "asker" }, {}, PLATFORM)).toMatchObject({ edit: null, problems: [expect.stringContaining("no longer reads")] });
    }
  });

  it("keeps the template rule: a profile lists every repository on its template's disk", () => {
    // the disk holds a repository that the profile as it is now doesn't list
    const row = { key: "team-web", config: base, over: { approvedConfig: { ...base, auxRepos: [...base.auxRepos, { name: "old", url: "https://github.com/acme/on-disk.git", defaultBranch: "main", workDir: "/workspace/old" }] } } };
    const profiles = profilesOf([row]);
    const found = editableProfile(profiles, "team-web");
    if (!found.ok) throw new Error(found.problem);
    expect(editProblems(profiles, found.profile, editedConfig(base, { name: "Team" }), PLATFORM).join()).toContain("github.com/acme/on-disk");
    // a row with no approved record: what its disk holds is not on record
    const unknown = profilesOf([{ key: "team-web", config: base, over: { approvedConfig: null } }]);
    expect(editProblems(unknown, found.profile, editedConfig(base, { name: "Team" }), PLATFORM).join()).toContain("not on record");
    expect(problemsOf({ name: "Team" })).toEqual([]);
  });

  it("refuses a character nobody sees, the newer ones too, and names the field", () => {
    for (const character of ["\u00ad", "\u200d", "\u3164", "\ufe0f", "\u{e0041}"]) {
      for (const changes of [{ name: `Te${character}am` }, { description: `a${character}` }, { steps: [...base.steps, { type: "run", label: "x", cmd: `npm ci${character}` }] }] as ProfileChanges[]) {
        expect(problemsOf(changes).join(), JSON.stringify(changes)).toContain("holds a hidden character");
      }
    }
  });
});
