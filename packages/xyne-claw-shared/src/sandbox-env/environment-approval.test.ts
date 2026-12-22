import { describe, expect, it } from "vitest";
import { isSafeGitRef } from "../tools/sandbox/git-scope-signer.js";
import { BRANCH_PATTERN, ENVIRONMENT_FIELDS, ApprovalShapeError, environmentApproval, environmentFieldProblems, type EnvironmentFields } from "./environment-approval.js";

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
      diskSize: [1],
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
    for (const name of Object.keys(FULL).filter((field) => !["sessionTimeoutMs", "idleTimeoutMs", "extraBuildCommands", "orgTokens"].includes(field))) {
      const { [name as keyof EnvironmentFields]: _gone, ...rest } = FULL;
      expect(environmentFieldProblems(rest)).toEqual([`${name}: is missing`]);
    }
    for (const fields of [null, undefined, [], "x"]) expect(environmentFieldProblems(fields)).toHaveLength(1);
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

  it("refuses two files under one path, one under none, and one with a character nobody sees", () => {
    expect(() => approvalOf(FULL, [...FILES, ...FILES])).toThrow(ApprovalShapeError);
    expect(() => approvalOf(FULL, [{ ...FILES[0]!, path: "" }])).toThrow(ApprovalShapeError);
    expect(() => approvalOf(FULL, [{ ...FILES[0]!, content: "a\u2066b" }])).toThrow(ApprovalShapeError);
    expect(() => approvalOf(FULL, [{ ...FILES[0]!, path: "a\u200b.yaml" }])).toThrow(ApprovalShapeError);
  });
});
