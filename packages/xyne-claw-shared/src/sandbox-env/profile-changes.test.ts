import { describe, expect, it } from "vitest";
import { GitScopeError } from "../git-scope/repos.js";
import { addedRepos, editedConfig, isAllowedChange, isBroughtStep, profileChanges, unchangedConfig } from "./profile-changes.js";

const repo = (name: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ name, url: `https://github.com/acme/${name}.git`, defaultBranch: "main", workDir: `/workspace/${name}`, ...over });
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
    expect(allowed("auxRepos", [...before.auxRepos, repo("api")])).toBe(true);
    expect(allowed("pushBranches", { "github.com/acme/web": ["dev", "fix/*"] })).toBe(true);
    expect(profileChanges({ ...before, idleTimeoutMs: 5 }, before).every(isAllowedChange)).toBe(true);
  });

  it("refuses any other field, and a shape the screen would not show in full", () => {
    for (const field of ["template", "repoUrl", "workDir", "ports", "approvedRequest", "brandNew"]) expect(allowed(field, "x"), field).toBe(false);
    for (const [field, after] of [["name", ""], ["name", 1], ["name", undefined], ["description", null], ["sessionTimeoutMs", "Platform default"], ["idleTimeoutMs", 0], ["steps", {}], ["steps", ["x"]], ["steps", [{ cmd: "x" }]]] as const) expect(allowed(field, after), `${field} ${String(after)}`).toBe(false);
    for (const after of [null, ["dev"], { a: [] }, { a: "dev" }, { a: ["main"] }, { a: ["*"] }, { a: [1] }]) expect(allowed("pushBranches", after), JSON.stringify(after)).toBe(false);
    for (const after of [[], [repo("lib")], [repo("api")], [...before.auxRepos, repo("api", { hook: "id" })], [...before.auxRepos, repo("api", { workDir: "/etc" })], [...before.auxRepos, repo("api", { url: 1 })], [...before.auxRepos, null], {}]) expect(allowed("auxRepos", after), JSON.stringify(after)).toBe(false);
  });

  it("names what is added", () => {
    expect(addedRepos(undefined, [repo("api")])).toEqual([{ url: "https://github.com/acme/api.git", branch: "main", folder: "api" }]);
    expect(addedRepos(before.auxRepos, before.auxRepos)).toEqual([]);
    expect([{ type: "run", label: "a", cmd: "b", old: 1 }, { type: "run", label: "a", cmd: "b" }].map(isBroughtStep(before.steps))).toEqual([false, true]);
  });
});

describe("a profile with a person's changes", () => {
  const stored = { ...before, workspaceId: "ws_old", sessionTimeoutMs: 5, approvedRequest: { files: [] } };

  it("is the stored one with only what changes, added repositories last", () => {
    const frozen = JSON.stringify(stored);
    const config = editedConfig(stored, { name: "Team", sessionTimeoutMs: null, idleTimeoutMs: 9, addRepos: [{ url: "https://github.com/acme/api.git", branch: "main" }, { url: "https://github.com/acme/docs.git", branch: "v2", folder: "manual" }] });
    expect(config).toEqual({
      ...before,
      name: "Team",
      idleTimeoutMs: 9,
      approvedRequest: { files: [] },
      auxRepos: [...before.auxRepos, repo("api"), repo("manual", { url: "https://github.com/acme/docs.git", defaultBranch: "v2" })],
    });
    expect(JSON.stringify(stored)).toBe(frozen);
    expect(profileChanges(unchangedConfig(stored), config).every(isAllowedChange)).toBe(true);
  });

  it("is unchanged without one, and has no workspace in it", () => {
    const { workspaceId: _row, ...rest } = stored;
    expect(editedConfig(stored, {})).toEqual(rest);
    expect(editedConfig(stored, { name: undefined, steps: undefined, addRepos: [] })).toEqual(rest);
  });

  it("refuses an address that is no repository's", () => {
    expect(() => editedConfig(stored, { addRepos: [{ url: "https://github.com/acme", branch: "main" }] })).toThrow(GitScopeError);
  });
});
