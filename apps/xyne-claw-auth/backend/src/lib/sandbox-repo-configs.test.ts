import { describe, expect, it } from "vitest";
import { parseRepoSetupConfig, parseRepoSetupConfigForSave, sameRepoConfig } from "./sandbox-repo-configs.js";

describe("sameRepoConfig", () => {
  it("ignores key order and undefined fields, catches real edits", () => {
    const code = { name: "x", steps: [{ type: "run", cmd: "a" }], ports: { web: 3000 } };
    expect(sameRepoConfig(code, { ports: { web: 3000 }, steps: [{ cmd: "a", type: "run" }], name: "x", cwd: undefined })).toBe(true);
    expect(sameRepoConfig(code, { ...code, name: "y" })).toBe(false);
  });
});

describe("parseRepoSetupConfigForSave", () => {
  const base = {
    slug: "p",
    name: "P",
    description: "",
    repoUrl: "https://github.com/acme/app.git",
    defaultBranch: "main",
    workDir: "/workspace/app",
    template: "kata-workspace-template",
    steps: [],
    auxRepos: [{ name: "lib", url: "ssh://git@ssh.bitbucket.example.net/lp/lib.git", defaultBranch: "main", workDir: "/workspace/lib" }],
  };

  it("accepts a profile whose addresses are clean, and a profile with no repo", () => {
    expect(parseRepoSetupConfigForSave(base)).toMatchObject({ ok: true });
    const { repoUrl: _repoUrl, auxRepos: _auxRepos, ...noRepo } = base;
    expect(parseRepoSetupConfigForSave(noRepo)).toMatchObject({ ok: true });
  });

  it("refuses a login in the main or an extra address, naming the field and not the address", () => {
    const main = parseRepoSetupConfigForSave({ ...base, repoUrl: "https://x-access-token:ghs_SECRET@github.com/acme/app.git" });
    expect(main).toMatchObject({ ok: false });
    expect(JSON.stringify(main)).toContain("repoUrl carries a login");
    expect(JSON.stringify(main)).not.toContain("ghs_SECRET");

    const extra = parseRepoSetupConfigForSave({ ...base, auxRepos: [{ ...base.auxRepos[0], url: "https://ghp_SECRET@github.com/acme/lib.git" }] });
    expect(extra).toMatchObject({ ok: false });
    expect(JSON.stringify(extra)).toContain("auxRepos[0]");
    expect(JSON.stringify(extra)).not.toContain("ghp_SECRET");
  });

  it("refuses an address that cannot be put on a list at all", () => {
    expect(parseRepoSetupConfigForSave({ ...base, repoUrl: "not-a-repository" })).toMatchObject({ ok: false });
    expect(parseRepoSetupConfigForSave({ ...base, repoUrl: "https://github.com/acme/app.git?token=x" })).toMatchObject({ ok: false });
  });

  it("still applies the shape rules first", () => {
    expect(parseRepoSetupConfigForSave({ ...base, template: "" })).toMatchObject({ ok: false });
  });

  it("reading a stored row is unchanged: a row saved earlier with a login still loads", () => {
    expect(parseRepoSetupConfig({ ...base, repoUrl: "https://x-access-token:old@github.com/acme/app.git" })).toMatchObject({ ok: true });
  });
});
