import { describe, expect, it } from "vitest";
import type { ApprovedEnvironmentRecord, OrgProfiles, ProfileRow } from "../sandbox-profile-store.js";
import type { SandboxEnvApprovalRepo } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { DEFAULT_REPO_CONFIGS } from "xyne-claw-shared";
import { configHash, editFields, editOffDiskProblems, editProblems, editState, editVisibilityAsks, editableProfile, profileChangesShape, repoListOf, type ProfileChanges } from "./profile-edits.js";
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

/** The signed list base's approval gave: the main repository read and write, its library read only. */
const APPROVED: SandboxEnvApprovalRepo[] = [
  { repo: "github.com/acme/lib", access: "r" },
  { repo: "github.com/acme/web", access: "rw" },
];

/**
 * The profiles as the store reads them: approved environments, each with the config the vault keeps, what is on its
 * disk, and the signed list its approval gave (`approved`; null: the vault's settings have none).
 */
function profilesOf(rows: Array<{ key: string; config: Record<string, unknown>; over?: Partial<ProfileRow>; approved?: SandboxEnvApprovalRepo[] | null }>): OrgProfiles {
  const environment = (key: string, config: Record<string, unknown>, approvedRepos: SandboxEnvApprovalRepo[]): ApprovedEnvironmentRecord => ({
    orgId: TEST_CLAW_ORG,
    id: `req-${key}`,
    key,
    workspaceId: "ws_1",
    enabled: true,
    config,
    fields: null,
    files: null,
    repos: approvedRepos.map((entry) => entry.repo),
    approvedRepos,
    orgTokens: {},
    filesFingerprint: "f",
    requestedByUserId: "asker",
    approvedByUserId: "admin",
    approvedAt: at,
    updatedAt: at,
  });
  return {
    rows: rows.map(({ key, config, over }) => ({ orgId: TEST_CLAW_ORG, key, config, enabled: true, workspaceId: "ws_1", approvedRequestId: `req-${key}`, approvedConfig: config, filesFingerprint: "f", createdByUserId: "admin", updatedByUserId: "admin", createdAt: at, updatedAt: at, generated: true, invalid: false, offMark: false, ...over })),
    environments: rows.flatMap(({ key, config, over, approved }) => (over?.invalid || approved === null ? [] : [environment(key, config, approved ?? APPROVED)])),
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

describe("a change of a repository's access and branches", () => {
  const WEB = "github.com/acme/web";
  const LIB = "github.com/acme/lib";
  const list = (config: Record<string, unknown>) => repoListOf(config, APPROVED)!.map(({ repo, access, push }) => [repo, access, push ?? null]);

  it("switches a repository the profile has, read only to read and write with a list, and back, which drops the list", () => {
    expect(list(base)).toEqual([
      [WEB, "rw", null],
      [LIB, "r", null],
    ]);
    const toRw = { repoAccess: [{ repo: LIB, access: "rw" as const, push: ["claw/*", "docs/*"] }] };
    expect(problemsOf(toRw)).toEqual([]);
    const switched = editedConfig(base, toRw);
    expect(list(switched)[1]).toEqual([LIB, "rw", ["claw/*", "docs/*"]]);
    // and back: read only, with no list
    const back = { repoAccess: [{ repo: LIB, access: "r" as const }] };
    expect(problemsOf(back, switched)).toEqual([]);
    expect(list(editedConfig(switched, back))[1]).toEqual([LIB, "r", null]);
    // the main repository: read and write to read only, and a list for it
    expect(problemsOf({ repoAccess: [{ repo: WEB, access: "r" }] })).toEqual([]);
    expect(problemsOf({ repoAccess: [{ repo: WEB, access: "rw", push: ["dev"] }] })).toEqual([]);
  });

  it.each([
    ["every branch", { push: ["*"] }, `repoAccess.${"github.com/acme/web"}.push.0: must be`],
    ["main", { push: ["main"] }, "push.0: must be"],
    ["master", { push: ["master"] }, "push.0: must be"],
    ["release*", { push: ["release*"] }, "push.0: must be"],
    ["Release-2", { push: ["dev", "Release-2"] }, "push.1: must be"],
    ["a tag", { push: ["refs/tags/v1"] }, "push.0: must be"],
    ["33 branches", { push: Array.from({ length: 33 }, (_, i) => `team/${i}`) }, "push: at most 32 branches"],
    ["one branch twice", { push: ["dev", "dev"] }, "push.1: is in the list twice"],
    ["a list on a read only repository", { access: "r", push: ["dev"] }, "push: a read-only repository is never pushed to"],
  ])("refuses %s, naming the repository", (_what, over, reason) => {
    const changes = { repoAccess: [{ repo: WEB, access: "rw", ...over }] } as ProfileChanges;
    expect(problemsOf(changes)).toEqual([expect.stringContaining(reason)]);
    expect(problemsOf(changes)[0]).toMatch(/^repoAccess\.github\.com\/acme\/web/);
  });

  it("refuses a repository the profile does not have, one that would stay as it is, and an added one's bad list", () => {
    expect(problemsOf({ repoAccess: [{ repo: "github.com/acme/other", access: "rw" }] })).toEqual(["repoAccess.github.com/acme/other: is not a repository of this profile"]);
    expect(problemsOf({ repoAccess: [{ repo: WEB, access: "rw" }] })).toEqual([`repoAccess.${WEB}: this is the access and the branches it has now`]);
    expect(problemsOf({ repoAccess: [{ repo: LIB, access: "r", push: [] }] })).toEqual([`repoAccess.${LIB}: this is the access and the branches it has now`]);
    // an added repository with branches, and with ones the gateway never takes
    expect(problemsOf({ addRepos: [{ url: "https://github.com/acme/api.git", branch: "main", access: "rw", push: ["api/*"] }] })).toEqual([]);
    expect(problemsOf({ addRepos: [{ url: "https://github.com/acme/api.git", branch: "main", access: "rw", push: ["main"] }] })).toEqual([expect.stringMatching(/^repoAccess\.github\.com\/acme\/api\.push\.0: must be/)]);
    expect(problemsOf({ addRepos: [{ url: "https://github.com/acme/api.git", branch: "main", access: "r", push: ["dev"] }] })).toEqual([expect.stringMatching(/^repoAccess\.github\.com\/acme\/api\.push: a read-only repository/)]);
  });

  it("holds a saved change to the same rules at approval: a list written into the queue's row is refused", () => {
    const profiles = profilesOf([{ key: "team-web", config: base }]);
    const state = (config: Record<string, unknown>) => editState(profiles, { key: "team-web", fields: editFields({ baseHash: configHash(base), config }), requestedByUserId: "asker" }, {}, PLATFORM);
    expect(state(editedConfig(base, { repoAccess: [{ repo: LIB, access: "rw", push: ["docs"] }] })).problems).toEqual([]);
    for (const push of [["*"], ["main"], ["master"], ["release*"], ["Release-2"], ["refs/tags/v1"], Array.from({ length: 33 }, (_, i) => `t/${i}`)]) {
      expect(state({ ...base, repoAccess: { [LIB]: { access: "rw", push } } }).problems, push.join()).toEqual([expect.stringMatching(/^repoAccess\.github\.com\/acme\/lib\.push/)]);
    }
    expect(state({ ...base, repoAccess: { [LIB]: { access: "r", push: ["dev"] } } }).problems).toEqual([expect.stringContaining("a read-only repository is never pushed to")]);
    expect(state({ ...base, repoAccess: { "https://github.com/acme/lib.git": { access: "rw" } } }).problems).toEqual([expect.stringMatching(/^repoAccess: must name each repository as host\/path/)]);
  });

  it("starts only from a profile whose signed list the vault's settings give", () => {
    const profiles = profilesOf([{ key: "team-web", config: base, approved: null }]);
    expect(editableProfile(profiles, "team-web")).toEqual({ ok: false, problem: expect.stringContaining("no longer checks") });
  });

  it("takes repoAccess only as a list of repositories, each host/path with its access", () => {
    for (const repoAccess of [[{ repo: "https://github.com/acme/web.git", access: "rw" }], [{ repo: WEB, access: "w" }], [{ repo: WEB, access: "rw", push: "dev" }], [{ repo: WEB, access: "rw", other: 1 }]]) {
      expect(profileChangesShape.safeParse({ repoAccess }).success, JSON.stringify(repoAccess)).toBe(false);
    }
    expect(profileChangesShape.safeParse({ repoAccess: [{ repo: WEB, access: "rw", push: ["dev"] }], addRepos: [{ url: "https://github.com/acme/api.git", branch: "main", access: "rw", push: ["api/*"] }] }).success).toBe(true);
  });
});

describe("a change's new install steps and the environment's disk", () => {
  /** The profile as the vault keeps it, with its record of the request: approved with a pre-built disk, unless `prebuildDisk` says not (null: left out). */
  const profileOf = (config: Record<string, unknown> = base, prebuildDisk?: boolean | null) => {
    const found = editableProfile(profilesOf([{ key: "team-web", config }]), "team-web");
    if (!found.ok) throw new Error(found.problem);
    const fields = prebuildDisk === undefined ? { prebuildDisk: true, diskSize: "60Gi" } : prebuildDisk === null ? {} : { prebuildDisk };
    return { ...found.profile, stored: { ...found.profile.stored, approvedRequest: { fields, files: [] } } };
  };
  const withSteps = (steps: Array<Record<string, unknown>>, more: ProfileChanges = {}) => editedConfig(base, { ...more, steps: [...base.steps, ...steps] });
  const refusal = (index: number, folder: string, why: string) => `steps.${index}: installs packages in ${folder}, which is not on the disk (${why}). Packages are installed only for a repository on the disk; remove this step`;
  const PRIVATE = "GitHub does not show it to somebody who is not signed in: it is private, or there is no repository of that name";

  it("asks GitHub only of the repositories the environment was approved with, and only for a change that brings an install step with packages", () => {
    const profile = profileOf();
    expect(editVisibilityAsks(profile, editedConfig(base, { name: "Team" }))).toBeNull();
    expect(editVisibilityAsks(profile, withSteps([{ type: "install", packages: [] }]))).toBeNull();
    expect(editVisibilityAsks(profile, withSteps([{ type: "install", packages: ["."] }], add("https://github.com/acme/api.git")))).toEqual(["github.com/acme/web", "github.com/acme/lib"]);
    // an install step the profile has already stays as it is, and is not asked about
    const installed = { ...base, steps: [...base.steps, { type: "install", packages: ["../lib"] }] };
    expect(editVisibilityAsks(profileOf(installed), editedConfig(installed, { name: "Team" }))).toBeNull();
    expect(editOffDiskProblems(profileOf(installed), editedConfig(installed, { name: "Team" }), new Map())).toEqual([]);
  });

  it("refuses a new install step for a repository off the disk, its own command or not; takes one for a public repository it was approved with", () => {
    const profile = profileOf();
    const config = withSteps([{ type: "install", packages: ["."] }, { type: "install", packages: ["../lib"], cmd: "pnpm install" }]);
    const visibility = new Map([["github.com/acme/web", "public"], ["github.com/acme/lib", "private"]] as const);
    expect(editOffDiskProblems(profile, config, visibility)).toEqual([{ problem: refusal(3, "lib", PRIVATE), waitsFor: [] }]);
    expect(editOffDiskProblems(profile, config, new Map([["github.com/acme/web", "public"], ["github.com/acme/lib", "public"]]))).toEqual([]);
    // GitHub said nothing: refused until it answers
    expect(editOffDiskProblems(profile, config, new Map([["github.com/acme/web", "public"]]))).toEqual([
      { problem: refusal(3, "lib", "GitHub did not say whether it is public; try again in a few minutes"), waitsFor: ["github.com/acme/lib"] },
    ]);
    // a repository added after the approval is never on the disk, public or not
    const added = withSteps([{ type: "install", packages: ["../api"] }], add("https://github.com/acme/api.git"));
    const allPublic = new Map([["github.com/acme/web", "public"], ["github.com/acme/lib", "public"], ["github.com/acme/api", "public"]] as const);
    expect(editOffDiskProblems(profile, added, allPublic)).toEqual([{ problem: refusal(2, "api", "it was added to the profile after the environment was approved"), waitsFor: [] }]);
    // nor is one on another git host
    const bitbucket = { ...base, auxRepos: [{ name: "lib", url: "https://git.example.net/scm/acme/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }] };
    expect(editOffDiskProblems(profileOf(bitbucket), editedConfig(bitbucket, { steps: [...base.steps, { type: "install", packages: ["../lib"] }] }), allPublic)).toEqual([
      { problem: refusal(2, "lib", "it is on git.example.net, not on GitHub"), waitsFor: [] },
    ]);
  });

  it("refuses no install step of an environment approved with no pre-built disk, and asks GitHub nothing: its sandboxes install after the clone", () => {
    const config = withSteps([{ type: "install", packages: ["."] }, { type: "install", packages: ["../lib"], cmd: "pnpm install" }]);
    const added = withSteps([{ type: "install", packages: ["../api"] }], add("https://github.com/acme/api.git"));
    const lib = new Map([["github.com/acme/lib", "private"]] as const);
    for (const profile of [profileOf(base, false), profileOf(base, null)]) {
      expect([editVisibilityAsks(profile, config), editOffDiskProblems(profile, config, lib)]).toEqual([null, []]);
      expect([editVisibilityAsks(profile, added), editOffDiskProblems(profile, added, new Map())]).toEqual([null, []]);
    }
    // the same steps on one approved with a disk: refused as before
    expect(editOffDiskProblems(profileOf(base, true), config, new Map([["github.com/acme/web", "public"], ...lib]))).toHaveLength(1);
    // a profile with no record of its request has no disk either
    const { approvedRequest: _record, ...bare } = profileOf().stored;
    expect(editVisibilityAsks({ ...profileOf(), stored: bare }, config)).toBeNull();
  });

  it("says nothing of the disk of a profile this system did not make, and asks GitHub nothing for it: it knows nothing of that disk", () => {
    const found = editableProfile(profilesOf([{ key: "team-web", config: base, over: { generated: false, approvedConfig: null } }]), "team-web");
    if (!found.ok) throw new Error(found.problem);
    const config = withSteps([{ type: "install", packages: ["."] }, { type: "install", packages: ["../lib"] }]);
    expect([editVisibilityAsks(found.profile, config), editOffDiskProblems(found.profile, config, new Map())]).toEqual([null, []]);
  });
});
