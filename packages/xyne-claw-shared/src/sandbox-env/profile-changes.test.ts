import { describe, expect, it } from "vitest";
import { GitScopeError } from "../git-scope/repos.js";
import { environmentRequest, type EnvironmentFields } from "./environment-approval.js";
import {
  accessChanges,
  addedRepos,
  approvedListOf,
  editedConfig,
  environmentRepoList,
  isAllowedChange,
  isBroughtStep,
  profileChanges,
  REPO_ACCESS_FIELD,
  repoAccessOf,
} from "./profile-changes.js";

const repo = (name: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ name, url: `https://github.com/acme/${name}.git`, defaultBranch: "main", workDir: `/workspace/${name}`, ...over });
/** A repository a change adds: one with the access the person who asks picked. */
const added = (name: string, over: Record<string, unknown> = {}): Record<string, unknown> => repo(name, { access: "r", ...over });
const before = { name: "Web", description: "", steps: [{ type: "run", label: "a", cmd: "b", old: 1 }], auxRepos: [repo("lib", { old: true })] };
/** Whether a change of one field may be approved. */
const allowed = (field: string, after: unknown): boolean => {
  const changes = profileChanges(before, { ...before, [field]: after });
  expect(changes.map((change) => change.field)).toEqual([field]);
  return changes.every(isAllowedChange);
};

describe("what a change of a profile may change", () => {
  it("takes the fields the screen shows, each in its shape", () => {
    expect(allowed("name", "Team")).toBe(true);
    expect(allowed("description", "x")).toBe(true);
    expect(allowed("sessionTimeoutMs", 60_000)).toBe(true);
    expect(allowed("steps", [...before.steps, { type: "services", cmd: "x" }])).toBe(true);
    expect(allowed("auxRepos", [...before.auxRepos, added("api")])).toBe(true);
    expect(allowed("auxRepos", [...before.auxRepos, added("api", { access: "rw" })])).toBe(true);
    expect(profileChanges({ ...before, idleTimeoutMs: 5 }, before).every(isAllowedChange)).toBe(true);
  });

  it("refuses any other field, and a shape the screen would not show in full", () => {
    for (const field of ["template", "repoUrl", "workDir", "ports", "approvedRequest", "workspaceId", "brandNew"]) expect(allowed(field, "x"), field).toBe(false);
    for (const [field, after] of [["name", ""], ["name", 1], ["name", undefined], ["description", null], ["sessionTimeoutMs", "Platform default"], ["idleTimeoutMs", 0], ["steps", {}], ["steps", ["x"]], ["steps", [{ cmd: "x" }]]] as const) expect(allowed(field, after), `${field} ${String(after)}`).toBe(false);
    for (const after of [[], [repo("lib")], [added("api")], [...before.auxRepos, added("api", { hook: "id" })], [...before.auxRepos, added("api", { workDir: "/etc" })], [...before.auxRepos, added("api", { url: 1 })], [...before.auxRepos, null], {}]) expect(allowed("auxRepos", after), JSON.stringify(after)).toBe(false);
    // an added repository's access is always given, and is one of the two
    for (const access of [undefined, "w", "RW", "", null, ["r"]]) expect(allowed("auxRepos", [...before.auxRepos, access === undefined ? repo("api") : added("api", { access })]), String(access)).toBe(false);
  });

  it("names what is added", () => {
    expect(addedRepos(undefined, [added("api"), added("docs", { access: "rw" })])).toEqual([
      { url: "https://github.com/acme/api.git", branch: "main", folder: "api", access: "r" },
      { url: "https://github.com/acme/docs.git", branch: "main", folder: "docs", access: "rw" },
    ]);
    expect(addedRepos(before.auxRepos, before.auxRepos)).toEqual([]);
    expect([{ type: "run", label: "a", cmd: "b", old: 1 }, { type: "run", label: "a", cmd: "b" }].map(isBroughtStep(before.steps))).toEqual([false, true]);
  });
});

describe("a profile with a person's changes", () => {
  const stored = { ...before, sessionTimeoutMs: 5, approvedRequest: { files: [] } };

  it("is the stored one with only what changes, added repositories last", () => {
    const frozen = JSON.stringify(stored);
    const config = editedConfig(stored, {
      name: "Team",
      sessionTimeoutMs: null,
      idleTimeoutMs: 9,
      addRepos: [
        { url: "https://github.com/acme/api.git", branch: "main", access: "r" },
        { url: "https://github.com/acme/docs.git", branch: "v2", folder: "manual", access: "rw" },
      ],
    });
    expect(config).toEqual({
      ...before,
      name: "Team",
      idleTimeoutMs: 9,
      approvedRequest: { files: [] },
      auxRepos: [...before.auxRepos, added("api"), added("manual", { url: "https://github.com/acme/docs.git", defaultBranch: "v2", access: "rw" })],
    });
    expect(JSON.stringify(stored)).toBe(frozen);
    expect(profileChanges(stored, config).every(isAllowedChange)).toBe(true);
  });

  it("is unchanged without one", () => {
    expect(editedConfig(stored, {})).toEqual(stored);
    expect(editedConfig(stored, { name: undefined, steps: undefined, addRepos: [] })).toEqual(stored);
  });

  it("refuses an address that is no repository's", () => {
    expect(() => editedConfig(stored, { addRepos: [{ url: "https://github.com/acme", branch: "main", access: "r" }] })).toThrow(GitScopeError);
  });
});

describe("a repository's access and branches", () => {
  const WEB = "github.com/acme/web";
  const LIB = "github.com/acme/lib";
  const fields: EnvironmentFields = {
    name: "acme-web",
    displayName: "Acme web",
    description: "",
    workspaceId: "ws_1",
    repos: [
      { url: "https://github.com/acme/web.git", branch: "main", access: "rw", push: ["dev", "fix/*"] },
      { url: "https://github.com/acme/lib.git", branch: "main", access: "r" },
    ],
    steps: [],
    ports: {},
    image: "golden",
    diskSize: "60Gi",
    resources: "standard",
    warmCount: 0,
    env: [],
    network: "none",
  };
  const made = environmentRequest({ requestId: "req-1", fields });
  const stored: Record<string, unknown> = { ...made.config };
  const { settings } = made;
  const approved = settings.repos;
  const shape = (config: Record<string, unknown>) => environmentRepoList(config, approved).map(({ repo, access, push, from }) => ({ repo, access, push, from }));

  it("is first what the approval signed, the main repository first", () => {
    // the signed list is in its own order, by repository
    expect(approved).toEqual([
      { repo: LIB, access: "r" },
      { repo: WEB, access: "rw", push: ["dev", "fix/*"] },
    ]);
    expect(approvedListOf(stored)).toEqual(approved);
    expect(shape(stored)).toEqual([
      { repo: WEB, access: "rw", push: ["dev", "fix/*"], from: "approved" },
      { repo: LIB, access: "r", push: undefined, from: "approved" },
    ]);
    expect(environmentRepoList(stored, approved)[1]).toMatchObject({ url: "https://github.com/acme/lib.git", branch: "main", folder: "lib" });
  });

  it("a change switches a repository the profile has, r to rw with a list, rw to r without one", () => {
    const toRw = editedConfig(stored, { repoAccess: [{ repo: LIB, access: "rw", push: ["claw/*", "docs"] }] });
    expect(toRw[REPO_ACCESS_FIELD]).toEqual({ [LIB]: { access: "rw", push: ["claw/*", "docs"] } });
    expect(shape(toRw)[1]).toEqual({ repo: LIB, access: "rw", push: ["claw/*", "docs"], from: "changed" });
    // read only again: no list stays behind, whatever is sent with it
    const toR = editedConfig(toRw, { repoAccess: [{ repo: WEB, access: "r" }] });
    expect(toR[REPO_ACCESS_FIELD]).toEqual({ [LIB]: { access: "rw", push: ["claw/*", "docs"] }, [WEB]: { access: "r" } });
    expect(shape(toR)[0]).toEqual({ repo: WEB, access: "r", push: undefined, from: "changed" });
    // an empty list is claw/*: the entry is left with its access alone
    expect(editedConfig(stored, { repoAccess: [{ repo: WEB, access: "rw", push: [] }] })[REPO_ACCESS_FIELD]).toEqual({ [WEB]: { access: "rw" } });
    expect(shape(editedConfig(stored, { repoAccess: [{ repo: WEB, access: "rw", push: [] }] }))[0]).toEqual({ repo: WEB, access: "rw", push: undefined, from: "changed" });
  });

  it("an added repository has its entry's access, and its branches in repoAccess", () => {
    const config = editedConfig(stored, {
      addRepos: [
        { url: "https://github.com/acme/api.git", branch: "main", access: "rw", push: ["api/*"] },
        { url: "https://github.com/acme/docs.git", branch: "main", access: "rw" },
      ],
    });
    expect((config["auxRepos"] as unknown[]).slice(-2)).toEqual([added("api", { access: "rw" }), added("docs", { access: "rw" })]);
    expect(config[REPO_ACCESS_FIELD]).toEqual({ "github.com/acme/api": { access: "rw", push: ["api/*"] } });
    expect(shape(config).slice(2)).toEqual([
      { repo: "github.com/acme/api", access: "rw", push: ["api/*"], from: "changed" },
      { repo: "github.com/acme/docs", access: "rw", push: undefined, from: "added" },
    ]);
    expect(profileChanges(stored, config).every(isAllowedChange)).toBe(true);
  });

  it("names what a change does to each repository's access, from the stored profile alone", () => {
    const config = editedConfig(stored, {
      repoAccess: [{ repo: WEB, access: "r" }],
      addRepos: [
        { url: "https://github.com/acme/api.git", branch: "main", access: "rw" },
        { url: "https://github.com/acme/docs.git", branch: "main", access: "r" },
      ],
    });
    expect(accessChanges(stored, config).map(({ repo, before, after }) => [repo, before?.access ?? null, before?.push ?? null, after?.access ?? null])).toEqual([
      [WEB, "rw", ["dev", "fix/*"], "r"],
      // an added one that can push is named; one that can only read is shown with the added ones
      ["github.com/acme/api", null, null, "rw"],
    ]);
    expect(accessChanges(stored, stored)).toEqual([]);
    expect(() => accessChanges({ ...stored, approvedRequest: undefined }, config)).toThrow(GitScopeError);
  });

  it("takes repoAccess only in its shape, and a list only where it is one", () => {
    expect(repoAccessOf(undefined)).toEqual({});
    expect(repoAccessOf({ [WEB]: { access: "rw", push: ["dev"] }, [LIB]: { access: "r" } })).toEqual({ [WEB]: { access: "rw", push: ["dev"] }, [LIB]: { access: "r" } });
    for (const bad of [[], "x", { "https://github.com/acme/web.git": { access: "r" } }, { [WEB]: { access: "w" } }, { [WEB]: { access: "rw", push: [] } }, { [WEB]: { access: "rw", push: [1] } }, { [WEB]: { access: "rw", other: 1 } }, { [WEB]: null }]) {
      expect(repoAccessOf(bad), JSON.stringify(bad)).toBeNull();
    }
    const allowedAccess = (after: unknown) => profileChanges(stored, { ...stored, [REPO_ACCESS_FIELD]: after }).every(isAllowedChange);
    expect(allowedAccess({ [WEB]: { access: "rw", push: ["claw/*", "dev"] } })).toBe(true);
    expect(allowedAccess({ [LIB]: { access: "rw" } })).toBe(true);
    for (const push of [["*"], ["main"], ["master"], ["release*"], ["Release-2"], ["refs/tags/v1"], Array.from({ length: 33 }, (_, i) => `t/${i}`), ["dev", "dev"]]) {
      expect(allowedAccess({ [WEB]: { access: "rw", push } }), push.join()).toBe(false);
    }
    expect(allowedAccess({ [WEB]: { access: "r", push: ["dev"] } })).toBe(false);
    expect(() => environmentRepoList({ ...stored, [REPO_ACCESS_FIELD]: { [WEB]: { access: "x" } } }, approved)).toThrow(GitScopeError);
    expect(() => editedConfig({ ...stored, [REPO_ACCESS_FIELD]: "x" }, { repoAccess: [{ repo: WEB, access: "r" }] })).toThrow(GitScopeError);
  });
});
