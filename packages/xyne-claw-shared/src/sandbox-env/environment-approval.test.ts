import { describe, expect, it } from "vitest";
import { isSafeGitRef } from "../tools/sandbox/git-scope-signer.js";
import {
  BRANCH_PATTERN,
  ENVIRONMENT_FIELDS,
  ApprovalShapeError,
  approvedWithDisk,
  environmentApproval,
  environmentFieldProblems,
  environmentListOf,
  prebuildsDisk,
  type EnvironmentFields,
} from "./environment-approval.js";

const HASH = "ab".repeat(32);
/** Every field a request can have. */
const FULL: EnvironmentFields = {
  name: "acme-web",
  displayName: "Acme web",
  description: "The web app.",
  workspaceId: "ws_1",
  repos: [
    { url: "https://github.com/acme/web.git", branch: "main", access: "rw" },
    { url: "ssh://git@ssh.git.example.net/lib/shared.git", branch: "v2", folder: "common", access: "r" },
  ],
  steps: [
    { type: "install", packages: ["postgres"], cmd: "" },
    { type: "services", cmd: "pg_ctl start" },
    { type: "devserver", name: "web", cmd: "npm start", cwd: "/workspace/web" },
    { type: "run", label: "migrate", cmd: "npm run migrate", cwd: "" },
  ],
  ports: { web: 3000 },
  sessionTimeoutMs: 3_600_000,
  idleTimeoutMs: 60_000,
  extraBuildCommands: "npm run build\n",
  image: "golden",
  prebuildDisk: true,
  diskSize: "60Gi",
  resources: "standard",
  warmCount: 0,
  env: [{ name: "APP_MODE", value: "" }],
  network: "none",
  orgTokens: { "github.com/acme": HASH },
};
const FILES = [{ path: "acme-web/Job.yaml", content: "name: é\n", sha256: "cd".repeat(32) }];
const approvalOf = (fields: unknown, files = FILES) => environmentApproval({ requestId: "req-1", fields, files, requestedBy: "asker" });

describe("what approving a new environment approves", () => {
  it("is made from the fields and the files alone, every member of it", () => {
    expect(approvalOf(FULL)).toEqual({
      settings: {
        environment: "acme-web",
        workspaceId: "ws_1",
        requestId: "req-1",
        repos: [{ repo: "git.example.net/lib/shared", access: "r" }, { repo: "github.com/acme/web", access: "rw" }],
        network: "none",
        orgTokens: { "github.com/acme": HASH },
      },
      config: {
        slug: "sandbox-acme-web-setup",
        name: "Acme web",
        description: "The web app.",
        repoUrl: "https://github.com/acme/web.git",
        defaultBranch: "main",
        cloneDepth: 1,
        workDir: "/workspace/web",
        template: "acme-web-workspace-template",
        sessionTimeoutMs: 3_600_000,
        idleTimeoutMs: 60_000,
        steps: FULL.steps,
        ports: { web: 3000 },
        auxRepos: [{ name: "common", url: "ssh://git@ssh.git.example.net/lib/shared.git", defaultBranch: "v2", workDir: "/workspace/common" }],
        approvedRequest: { fields: FULL, files: [{ path: "acme-web/Job.yaml", sha256: "cd".repeat(32), bytes: 9 }] },
      },
      files: { "acme-web/Job.yaml": "name: é\n" },
      requestedBy: "asker",
    });
  });

  it("leaves out what the request left out", () => {
    const { sessionTimeoutMs: _s, idleTimeoutMs: _i, extraBuildCommands: _e, orgTokens: _o, ...rest } = FULL;
    const { settings, config } = approvalOf({ ...rest, ports: {}, repos: [FULL.repos[0]] });
    expect(Object.keys(settings)).not.toContain("orgTokens");
    for (const name of ["sessionTimeoutMs", "idleTimeoutMs", "ports", "auxRepos"]) expect(config).not.toHaveProperty(name);
  });

  it("knows every field, and refuses one that is missing, of another shape, or that nobody knows", () => {
    expect(environmentFieldProblems(FULL)).toEqual([]);
    expect([...ENVIRONMENT_FIELDS].sort()).toEqual(Object.keys(FULL).sort());
    const odd: Record<string, unknown[]> = {
      name: ["", "Acme", "a".repeat(41), 1],
      displayName: ["", " x", null, "a\u200bb"],
      description: [null, 1, "a\u00ad"],
      workspaceId: ["", "ws 1"],
      repos: [
        [],
        {},
        [{ url: "https://github.com/a/b" }],
        [{ ...FULL.repos[0], also: "x" }],
        [{ ...FULL.repos[0], folder: "../x" }],
        [{ ...FULL.repos[0], branch: "a b" }],
        // branches no claim could use: the runtime refuses them as a setup's default branch (isSafeGitRef)
        ...["a..b", "a//b", "feat.", "feat/"].map((branch) => [{ ...FULL.repos[0], branch }]),
        [{ url: "https://github.com/a/b", branch: "main" }],
        ...["w", "RW", "R", "", null, ["r"]].map((access) => [{ ...FULL.repos[0], access }]),
      ],
      steps: [null, [{ type: "other" }], [{ type: "constructor" }], [{ type: "services", cmd: "x", healthCheck: { cmd: "y" } }], [{ type: "run", label: "a" }], [{ type: "run", label: "a", cmd: "x\ufe0f" }]],
      ports: [[], { "web 1, api": 2 }, { web: "3000" }, { web: 1.5 }],
      sessionTimeoutMs: [0, "1", 1.5, null],
      idleTimeoutMs: [-1, null],
      extraBuildCommands: [null, ["x"]],
      image: ["", "a b"],
      prebuildDisk: ["yes", 1, null],
      diskSize: [1, "60 Gi"],
      resources: [null],
      warmCount: [-1, "1"],
      env: [{}, [{ name: "A" }], [{ name: "a b", value: "" }], [{ name: "A", value: "", secret: true }]],
      network: ["bake", null, ["none"]],
      orgTokens: [{}, [], { "github.com/acme": "x" }, { acme: HASH }],
    };
    expect(Object.keys(odd).sort()).toEqual([...ENVIRONMENT_FIELDS].sort());
    for (const [name, values] of Object.entries(odd)) {
      for (const value of values) {
        const problems = environmentFieldProblems({ ...FULL, [name]: value });
        expect(problems, `${name} ${JSON.stringify(value)}`).toHaveLength(1);
        expect(problems[0]).toContain(name);
        expect(() => approvalOf({ ...FULL, [name]: value })).toThrow(ApprovalShapeError);
      }
    }
    for (const name of ["healthCheck", "__proto__", "toString"]) expect(environmentFieldProblems(JSON.parse(`{"${name}":1}`)).join()).toContain(`${name}: is not a setting of a request`);
    for (const name of Object.keys(FULL).filter((field) => !["sessionTimeoutMs", "idleTimeoutMs", "extraBuildCommands", "prebuildDisk", "diskSize", "orgTokens"].includes(field))) {
      const { [name as keyof EnvironmentFields]: _gone, ...rest } = FULL;
      expect(environmentFieldProblems(rest)).toEqual([`${name}: is missing`]);
    }
    for (const fields of [null, undefined, [], "x"]) expect(environmentFieldProblems(fields)).toHaveLength(1);
  });

  it("takes a request with no pre-built disk, which has no disk size, and keeps the choice in the profile's record, never in the signed settings", () => {
    const { prebuildDisk: _p, diskSize: _d, extraBuildCommands: _e, ...noDisk } = FULL;
    expect(environmentFieldProblems(noDisk)).toEqual([]);
    expect(environmentFieldProblems({ ...noDisk, prebuildDisk: false })).toEqual([]);
    const withDisk = approvalOf(FULL);
    expect(JSON.stringify(withDisk.settings)).not.toContain("prebuildDisk");
    const recorded = (approval: ReturnType<typeof approvalOf>): unknown => (approval.config["approvedRequest"] as { fields: unknown }).fields;
    expect(recorded(withDisk)).toMatchObject({ prebuildDisk: true, diskSize: "60Gi" });
    expect(recorded(approvalOf(noDisk))).not.toHaveProperty("prebuildDisk");
    expect(approvalOf(noDisk).settings).toEqual(withDisk.settings);
  });

  it("says a request has a pre-built disk only for prebuildDisk: true, from its fields or from an approved profile's record", () => {
    expect([prebuildsDisk(FULL), prebuildsDisk({ prebuildDisk: false }), prebuildsDisk({}), prebuildsDisk(null), prebuildsDisk({ prebuildDisk: "true" })]).toEqual([true, false, false, false, false]);
    const { config } = approvalOf(FULL);
    expect(approvedWithDisk(config)).toBe(true);
    const record = config["approvedRequest"] as Record<string, unknown>;
    expect(approvedWithDisk({ ...config, approvedRequest: { ...record, fields: { ...FULL, prebuildDisk: false } } })).toBe(false);
    for (const other of [{ ...config, approvedRequest: undefined }, { approvedRequest: { fields: null } }, { approvedRequest: [] }, null, "x", []]) expect(approvedWithDisk(other)).toBe(false);
  });

  it("takes only a branch that a sandbox's claim can use", () => {
    const taken = ["main", "v2", "release/1.0", "feat/x-1", "a", "a_b", "dev-", "x.y.z", "a".repeat(200)];
    const refused = ["a..b", "a//b", "feat.", "feat/", ".hidden", "/main", "-x", "a b", "a~b", "a".repeat(201), ""];
    for (const branch of taken) expect([branch, BRANCH_PATTERN.test(branch), isSafeGitRef(branch)]).toEqual([branch, true, true]);
    for (const branch of refused) expect([branch, BRANCH_PATTERN.test(branch)]).toEqual([branch, false]);
  });

  it("gives each repository on the signed list the access the request gives it, and no other", () => {
    const access = (repos: EnvironmentFields["repos"]) => approvalOf({ ...FULL, repos }).settings.repos.map((repo) => repo.access);
    const [web, shared] = FULL.repos as [EnvironmentFields["repos"][number], EnvironmentFields["repos"][number]];
    expect(access([{ ...web, access: "r" }, { ...shared, access: "r" }])).toEqual(["r", "r"]);
    expect(access([{ ...web, access: "r" }, { ...shared, access: "rw" }])).toEqual(["rw", "r"]);
    // the same repository twice, written two ways: one access, or no approval
    const again = { url: "git@github.com:acme/web.git", branch: "dev", folder: "web2" };
    expect(approvalOf({ ...FULL, repos: [web, { ...again, access: "rw" }] }).settings.repos).toEqual([{ repo: "github.com/acme/web", access: "rw" }]);
    expect(() => approvalOf({ ...FULL, repos: [web, { ...again, access: "r" }] })).toThrow(ApprovalShapeError);
  });

  it("signs a read and write repository's branches in place of claw/*, and leaves out an empty list", () => {
    const [web, shared] = FULL.repos as [EnvironmentFields["repos"][number], EnvironmentFields["repos"][number]];
    const listOf = (repos: EnvironmentFields["repos"]) => approvalOf({ ...FULL, repos }).settings.repos;
    // the signed list is in its own order, by repository
    expect(listOf([{ ...web, push: ["dev", "fix/*"] }, shared])).toEqual([
      { repo: "git.example.net/lib/shared", access: "r" },
      { repo: "github.com/acme/web", access: "rw", push: ["dev", "fix/*"] },
    ]);
    // none named, or an empty list: claw/*, which the gateway gives when the list says nothing
    expect(listOf([{ ...web, push: [] }, shared])).toEqual(listOf([web, shared]));
    expect(listOf([web, shared])[1]).toEqual({ repo: "github.com/acme/web", access: "rw" });
    // what a change of the environment starts from is the same list
    expect(environmentListOf({ ...FULL, repos: [{ ...web, push: ["dev"] }, shared] })).toEqual([
      { repo: "git.example.net/lib/shared", access: "r" },
      { repo: "github.com/acme/web", access: "rw", push: ["dev"] },
    ]);
  });

  it.each([
    ["every branch", { push: ["*"] }],
    ["main", { push: ["main"] }],
    ["master", { push: ["Master"] }],
    ["a release* branch", { push: ["release*"] }],
    ["Release-2", { push: ["Release-2"] }],
    ["a tag", { push: ["refs/tags/v1"] }],
    ["33 branches", { push: Array.from({ length: 33 }, (_, i) => `team/${i}`) }],
    ["one branch twice", { push: ["dev", "dev"] }],
    ["the repository's own branch", { branch: "develop", push: ["dev*"] }],
    ["branches on a read only repository", { access: "r", push: ["dev"] }],
  ])("approves no list of %s", (_what, change) => {
    const [web, shared] = FULL.repos as [EnvironmentFields["repos"][number], EnvironmentFields["repos"][number]];
    const fields = { ...FULL, repos: [{ ...web, ...change }, shared] };
    expect(environmentFieldProblems(fields)).toEqual(["repos: is not what a request has there"]);
    expect(() => approvalOf(fields)).toThrow(ApprovalShapeError);
    expect(() => environmentListOf(fields)).toThrow(ApprovalShapeError);
  });

  it("refuses one repository twice with two lists of branches", () => {
    const [web] = FULL.repos as [EnvironmentFields["repos"][number]];
    const again = { url: "git@github.com:acme/web.git", branch: "dev", folder: "web2", access: "rw" as const };
    expect(() => approvalOf({ ...FULL, repos: [{ ...web, push: ["a"] }, { ...again, push: ["b"] }] })).toThrow(ApprovalShapeError);
    expect(approvalOf({ ...FULL, repos: [{ ...web, push: ["a"] }, { ...again, push: ["a"] }] }).settings.repos).toEqual([{ repo: "github.com/acme/web", access: "rw", push: ["a"] }]);
  });

  it("refuses two files under one path, one under none, and one with a character nobody sees", () => {
    expect(() => approvalOf(FULL, [...FILES, ...FILES])).toThrow(ApprovalShapeError);
    expect(() => approvalOf(FULL, [{ ...FILES[0]!, path: "" }])).toThrow(ApprovalShapeError);
    expect(() => approvalOf(FULL, [{ ...FILES[0]!, content: "a\u2066b" }])).toThrow(ApprovalShapeError);
    expect(() => approvalOf(FULL, [{ ...FILES[0]!, path: "a\u200b.yaml" }])).toThrow(ApprovalShapeError);
  });
});
