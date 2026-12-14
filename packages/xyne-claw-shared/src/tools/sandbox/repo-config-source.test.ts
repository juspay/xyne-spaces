import { describe, expect, it } from "vitest";
import { buildEffectiveRepoConfigs, repoConfigsForWorkspace, type RepoConfigMap } from "./repo-config-source.js";
import type { RepoSetupConfig } from "./tools.js";

const config = (name: string): RepoSetupConfig => ({
  slug: name,
  name,
  description: "",
  defaultBranch: "main",
  workDir: "/w",
  template: `${name}-template`,
  steps: [],
});

const base: RepoConfigMap = { builtin: config("builtin") };
const overrides = [
  { key: "builtin", config: config("builtin-override"), enabled: true, workspaceId: null },
  { key: "ws1-profile", config: config("ws1"), enabled: true, workspaceId: "ws1" },
  { key: "ws2-profile", config: config("ws2"), enabled: true, workspaceId: "ws2" },
  { key: "unowned", config: config("unowned"), enabled: true, workspaceId: null },
  { key: "ws1-off", config: config("off"), enabled: false, workspaceId: "ws1" },
];

describe("buildEffectiveRepoConfigs", () => {
  it("keeps every owned row, stamped, and hides unowned ones", () => {
    const all = buildEffectiveRepoConfigs(overrides, base);
    expect(Object.keys(all).sort()).toEqual(["builtin", "ws1-profile", "ws2-profile"]);
    expect(all["builtin"]?.name).toBe("builtin-override");
    expect(all["builtin"]?.workspaceId).toBeUndefined();
    expect(all["ws1-profile"]?.workspaceId).toBe("ws1");
  });

  it("with a workspace keeps built-ins and that workspace's rows only", () => {
    expect(Object.keys(buildEffectiveRepoConfigs(overrides, base, "ws1")).sort()).toEqual(["builtin", "ws1-profile"]);
    expect(Object.keys(buildEffectiveRepoConfigs(overrides, base, null))).toEqual(["builtin"]);
  });

  it("repoConfigsForWorkspace filters the runtime cache per run", () => {
    const all = buildEffectiveRepoConfigs(overrides, base);
    expect(Object.keys(repoConfigsForWorkspace(all, "ws2")).sort()).toEqual(["builtin", "ws2-profile"]);
    expect(Object.keys(repoConfigsForWorkspace(all, undefined))).toEqual(["builtin"]);
  });
});

describe("a workspace's own row never replaces a profile that has no owner", () => {
  const squat = { key: "builtin", config: config("chosen-by-a-workspace"), enabled: true, workspaceId: "ws-evil" };

  it("is ignored for every workspace, its own included: the built-in stays as it is", () => {
    for (const workspaceId of [undefined, null, "ws-victim", "ws-evil"]) {
      const effective = buildEffectiveRepoConfigs([squat], base, workspaceId);
      expect(effective["builtin"]?.name, String(workspaceId)).toBe("builtin");
      expect(effective["builtin"]?.workspaceId, String(workspaceId)).toBeUndefined();
    }
  });

  it("cannot switch the built-in off for everyone either", () => {
    const off = { ...squat, enabled: false };
    for (const workspaceId of [undefined, null, "ws-victim", "ws-evil"]) {
      expect(Object.keys(buildEffectiveRepoConfigs([off], base, workspaceId))).toEqual(["builtin"]);
    }
  });

  it("an admin's row with no owner still overrides the built-in, and still switches it off", () => {
    expect(buildEffectiveRepoConfigs([{ ...squat, workspaceId: null }], base, "ws-victim")["builtin"]?.name).toBe("chosen-by-a-workspace");
    expect(buildEffectiveRepoConfigs([{ ...squat, workspaceId: null, enabled: false }], base, "ws-victim")).toEqual({});
  });
});
