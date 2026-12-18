import { describe, expect, it } from "vitest";
import { addedRepos, isAllowedChange, isBroughtStep, profileChanges } from "./profile-changes.js";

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
