import { describe, expect, it } from "vitest";
import { buildRepoCloneCommand, type RepoSetupConfig } from "./tools.js";

const profile = (repoUrl: string | undefined, over: Partial<RepoSetupConfig> = {}): RepoSetupConfig => ({
  slug: "p",
  name: "P",
  description: "",
  ...(repoUrl ? { repoUrl } : {}),
  defaultBranch: "main",
  workDir: "/workspace/app",
  template: "kata-workspace-template",
  steps: [],
  ...over,
});

describe("buildRepoCloneCommand", () => {
  it("is unchanged for a clean address", () => {
    expect(buildRepoCloneCommand(profile("ssh://git@ssh.bitbucket.example.net/lp/torana.git"), "master")).toBe(
      "git clone --branch master ssh://git@ssh.bitbucket.example.net/lp/torana.git /workspace/app",
    );
    expect(buildRepoCloneCommand(profile("git@github.com:example-org/app.git", { cloneDepth: 1 }), "main")).toBe(
      "git clone --depth 1 --branch main git@github.com:example-org/app.git /workspace/app",
    );
  });

  it("never carries a login from the profile into the sandbox", () => {
    const command = buildRepoCloneCommand(profile("https://x-access-token:ghs_SECRET@github.com/example-org/app.git?t=ghs_SECRET"), "main");
    expect(command).toBe("git clone --branch main https://github.com/example-org/app.git /workspace/app");
    expect(command).not.toContain("ghs_SECRET");
  });

  it("still needs a repo address", () => {
    expect(() => buildRepoCloneCommand(profile(undefined), "main")).toThrow("Repository URL is required for clone");
  });
});
