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

/** The prompt's line for one profile key, or undefined. */
const lineOf = (prompt: string, key: string): string | undefined => prompt.split("\n").find((line) => line.startsWith(`- ${key}: `));

describe("the sandbox profile lines of the SDLC run context", () => {
  it("a workspace's own profile: its key and name only, so neither claw-auth's address nor a login in it reaches the prompt", async () => {
    const prompt = await promptWith({
      old: profile("Team app", "https://deploy-bot:OLD-TOKEN-123@git.example.net/ws-a/app.git", "ws-a"),
      bare: profile("Team app two", "deploy-bot:NEW-TOKEN-456@git.example.net/ws-a/app2.git", "ws-a"),
      ssh: profile("Team app three", "ssh://ghp_TOKEN789@git.example.net/ws-a/app3.git", "ws-a"),
    });
    expect(lineOf(prompt, "old")).toBe("- old: Team app");
    expect(lineOf(prompt, "bare")).toBe("- bare: Team app two");
    expect(lineOf(prompt, "ssh")).toBe("- ssh: Team app three");
    expect(prompt).not.toMatch(/TOKEN|deploy-bot|git\.example\.net/);
  });

  it("do not offer a shared read-only sandbox's own list as a profile to choose", async () => {
    const prompt = await promptWith({
      "sbx-git": profile("Shared read-only git sandbox (private repos)"),
      "sbx-git-public": profile("Shared read-only git sandbox (public repos)"),
      app: profile("App", "https://git.example.net/ws-a/app.git", "ws-a"),
    });
    expect(lineOf(prompt, "app")).toBe("- app: App");
    expect(prompt).not.toContain("sbx-git");
  });
});
