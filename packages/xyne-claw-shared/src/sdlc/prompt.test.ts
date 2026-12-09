import { afterEach, describe, expect, it } from "vitest";
import { getRepoConfigs, setRepoConfigLoader, type RepoConfigMap } from "../tools/sandbox/repo-config-source.js";
import type { RepoSetupConfig } from "../tools/sandbox/tools.js";
import { buildSdlcRunContextSection } from "./prompt.js";

const profile = (name: string, repoUrl?: string, workspaceId?: string): RepoSetupConfig => ({
  slug: name,
  name,
  description: "",
  ...(repoUrl ? { repoUrl } : {}),
  defaultBranch: "main",
  workDir: "/workspace/x",
  template: "kata-workspace-template",
  steps: [],
  ...(workspaceId ? { workspaceId } : {}),
});

async function promptWith(configs: RepoConfigMap): Promise<string> {
  setRepoConfigLoader(async () => configs);
  await getRepoConfigs();
  return buildSdlcRunContextSection({ workspaceId: "ws-a" });
}

afterEach(() => setRepoConfigLoader(null));

describe("the sandbox profile lines of the SDLC run context", () => {
  it("never print a login from a stored address into the agent's prompt", async () => {
    const prompt = await promptWith({
      old: profile("Team app", "https://deploy-bot:OLD-TOKEN-123@git.example.net/ws-a/app.git", "ws-a"),
      bare: profile("Team app two", "deploy-bot:NEW-TOKEN-456@git.example.net/ws-a/app2.git", "ws-a"),
      ssh: profile("Team app three", "ssh://ghp_TOKEN789@git.example.net/ws-a/app3.git", "ws-a"),
    });
    expect(prompt).toContain("- old: Team app (https://git.example.net/ws-a/app.git)");
    expect(prompt).toContain("- bare: Team app two (git.example.net/ws-a/app2.git)");
    expect(prompt).toContain("- ssh: Team app three (ssh://git.example.net/ws-a/app3.git)");
    expect(prompt).not.toMatch(/TOKEN|deploy-bot/);
  });

  it("do not offer a shared read-only sandbox's own list as a profile to choose", async () => {
    const prompt = await promptWith({
      "sbx-git": profile("Shared read-only git sandbox (private repos)"),
      "sbx-git-public": profile("Shared read-only git sandbox (public repos)"),
      app: profile("App", "https://git.example.net/ws-a/app.git", "ws-a"),
    });
    expect(prompt).toContain("- app: App (https://git.example.net/ws-a/app.git)");
    expect(prompt).not.toContain("sbx-git");
  });
});
