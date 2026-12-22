import { afterEach, describe, expect, it } from "vitest";
import { getRepoConfigs, setRepoConfigLoader, type RepoConfigMap } from "../tools/sandbox/repo-config-source.js";
import type { RepoSetupConfig } from "../tools/sandbox/tools.js";
import { buildSdlcRunContextSection, SDLC_AGENT_PROMPT } from "./prompt.js";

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

describe("what the SDLC agent is told it can push", () => {
  const texts = (): [string, string][] => [
    ["the agent's prompt", SDLC_AGENT_PROMPT],
    ["the run context", buildSdlcRunContextSection({ workspaceId: "ws-a" })],
  ];
  /** The text's sentences that name a built-in profile. */
  const builtInSentences = (text: string) => text.split(/(?<=[.:])\s+/).filter((sentence) => /built-in/i.test(sentence));

  it("a repository can be pushed only when the sandbox's signed list gives it write access; a built-in's are fetch only", () => {
    expect(SDLC_AGENT_PROMPT).not.toContain("can push as well as fetch");
    expect(SDLC_AGENT_PROMPT).toContain("pushed only when that list gives it write access");
    expect(SDLC_AGENT_PROMPT).toContain("A built-in profile's repositories are fetch only.");
    expect(buildSdlcRunContextSection({ workspaceId: "ws-a" })).toContain("for push only for those the list gives write access");
  });

  it("never says a built-in can push", () => {
    for (const [what, text] of texts()) {
      for (const sentence of builtInSentences(text)) expect(sentence, what).not.toMatch(/\bcan push\b|\bpush (it|them|to it)\b/i);
    }
  });

  it("when nothing can be pushed: it commits, shows the diff, and opens no pull request", () => {
    expect(SDLC_AGENT_PROMPT).toContain("When sandbox-repo-setup's `push` says nothing in the sandbox can be pushed (a built-in profile, or every repository fetch only)");
    expect(SDLC_AGENT_PROMPT).toContain("commit the usable work, show the user the diff (git diff against the base branch) with the Verification warning, say it was not pushed, and open no pull request.");
  });
});
