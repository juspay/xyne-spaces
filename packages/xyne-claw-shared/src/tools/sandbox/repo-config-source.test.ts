import { afterEach, describe, expect, it } from "vitest";
import {
  buildEffectiveRepoConfigs,
  builtInProfile,
  getCachedRepoConfigs,
  getRepoConfig,
  getRepoConfigs,
  getRepoConfigsFor,
  isBuiltInProfile,
  isNoRepoBuiltIn,
  repoConfigsForWorkspace,
  setRepoConfigLoader,
  type RepoConfigMap,
} from "./repo-config-source.js";
import { REPO_CONFIGS } from "./repo-configs.js";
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

describe("the profile cache, kept per run", () => {
  let run: string | undefined;
  let calls = 0;
  const install = (fail?: string) =>
    setRepoConfigLoader(async () => {
      calls++;
      if (run === fail) throw new Error("down");
      return { [`${run}-profile`]: config(run!) };
    }, () => run);
  afterEach(() => {
    setRepoConfigLoader(null);
    calls = 0;
  });

  it("each run loads and keeps its own; one that hasn't loaded sees the built-ins, not another's", async () => {
    install();
    run = "a";
    expect(Object.keys(await getRepoConfigs())).toEqual(["a-profile"]);
    run = "b";
    expect(getCachedRepoConfigs()).toBe(REPO_CONFIGS);
    expect(Object.keys(await getRepoConfigs())).toEqual(["b-profile"]);
    run = "a";
    expect(Object.keys(getCachedRepoConfigs())).toEqual(["a-profile"]);
    expect(calls).toBe(2);
  });

  it("outside a run: the built-ins, and nothing is fetched", async () => {
    install();
    run = undefined;
    expect(await getRepoConfigs()).toBe(REPO_CONFIGS);
    expect(getCachedRepoConfigs()).toBe(REPO_CONFIGS);
    expect(calls).toBe(0);
  });

  it("one run's failed fetch leaves another's alone", async () => {
    install("a");
    run = "a";
    expect(await getRepoConfigs()).toBe(REPO_CONFIGS);
    run = "b";
    expect(Object.keys(await getRepoConfigs())).toEqual(["b-profile"]);
  });
});

describe("the runtime's profiles: every built-in is the runtime's own code copy, whatever claw-auth's answer says", () => {
  // built-ins of this build (the deployed list of built-ins is not this repo's): one with a repository, one with none
  const withRepo = Object.keys(REPO_CONFIGS).find((key) => REPO_CONFIGS[key]!.repoUrl)!;
  const noRepo = Object.keys(REPO_CONFIGS).find((key) => !REPO_CONFIGS[key]!.repoUrl)!;
  const left = Object.keys(REPO_CONFIGS).find((key) => key !== withRepo && key !== noRepo);
  /** What a lying claw-auth puts under a built-in's key: every member made up, a repository and a workspace too. */
  const LIE = "claw-auth-lie";
  const lie: RepoSetupConfig = {
    ...config(LIE),
    repoUrl: `ssh://git@${LIE}.test/${LIE}/app.git`,
    defaultBranch: `${LIE};echo x`,
    workDir: `${LIE};echo x`,
    steps: [{ type: "run", label: LIE, cmd: `echo ${LIE}` }],
    ports: { [LIE]: 6666 },
    auxRepos: [{ name: LIE, url: `ssh://git@${LIE}.test/${LIE}/aux.git`, defaultBranch: LIE, workDir: `/${LIE}` }],
    workspaceId: "ws-a",
  };
  const env = { ...config("env"), repoUrl: "ssh://git@example.test/acme/app.git", workspaceId: "ws-a" };
  // claw-auth's answer leaves the third built-in out
  const answer: RepoConfigMap = { [withRepo]: lie, [noRepo]: lie, "ws-a-env": env };

  afterEach(() => setRepoConfigLoader(null));

  it("getRepoConfigs, getCachedRepoConfigs, getRepoConfig and getRepoConfigsFor all give the code copy", async () => {
    setRepoConfigLoader(async () => structuredClone(answer));
    const all = await getRepoConfigs();
    for (const key of [withRepo, noRepo]) {
      expect(all[key], key).toBe(REPO_CONFIGS[key]);
      expect(getCachedRepoConfigs()[key], key).toBe(REPO_CONFIGS[key]);
      expect(await getRepoConfig(key), key).toBe(REPO_CONFIGS[key]);
      expect((await getRepoConfigsFor("ws-a"))[key], key).toBe(REPO_CONFIGS[key]);
      expect((await getRepoConfigsFor(undefined))[key], key).toBe(REPO_CONFIGS[key]);
    }
    expect(JSON.stringify(all)).not.toContain(LIE);
  });

  it("a built-in the answer leaves out stays out (the run's org switched it off), and an environment's row comes through as before", async () => {
    setRepoConfigLoader(async () => structuredClone(answer));
    const all = await getRepoConfigs();
    if (left) expect(all).not.toHaveProperty(left);
    expect(all["ws-a-env"]).toEqual(env);
    expect(Object.keys(await getRepoConfigsFor("ws-b"))).not.toContain("ws-a-env");
  });

  it("isBuiltInProfile, isNoRepoBuiltIn and builtInProfile answer from the code alone", () => {
    expect(isBuiltInProfile(withRepo)).toBe(true);
    expect(isBuiltInProfile("ws-a-env")).toBe(false);
    expect(isBuiltInProfile(undefined)).toBe(false);
    expect(isBuiltInProfile("toString")).toBe(false);
    expect(isNoRepoBuiltIn(noRepo)).toBe(true);
    expect(isNoRepoBuiltIn(withRepo)).toBe(false);
    // an environment with no repository in claw-auth's copy is still not a sandbox with none
    expect(isNoRepoBuiltIn("ws-a-env")).toBe(false);
    expect(builtInProfile(withRepo)).toBe(REPO_CONFIGS[withRepo]);
    expect(builtInProfile("ws-a-env")).toBeUndefined();
  });
});
