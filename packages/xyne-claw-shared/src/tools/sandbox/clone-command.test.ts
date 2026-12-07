import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  it("keeps a clean address as it is, in quotes, after --", () => {
    expect(buildRepoCloneCommand(profile("ssh://git@ssh.bitbucket.example.net/lp/torana.git"), "master")).toBe(
      "git clone --branch 'master' -- 'ssh://git@ssh.bitbucket.example.net/lp/torana.git' '/workspace/app'",
    );
    expect(buildRepoCloneCommand(profile("git@github.com:example-org/app.git", { cloneDepth: 1 }), "main")).toBe(
      "git clone --depth '1' --branch 'main' -- 'git@github.com:example-org/app.git' '/workspace/app'",
    );
  });

  it("never carries a login from the profile into the sandbox", () => {
    const command = buildRepoCloneCommand(profile("https://x-access-token:ghs_SECRET@github.com/example-org/app.git?t=ghs_SECRET"), "main");
    expect(command).toBe("git clone --branch 'main' -- 'https://github.com/example-org/app.git' '/workspace/app'");
    expect(command).not.toContain("ghs_SECRET");
  });

  describe("run by a real shell, with a stand-in for git that writes down what it was given", () => {
    /** Runs the command with `sh -c` in an empty folder; returns git's arguments and the files the shell left behind. */
    function run(command: string): { args: string[]; files: string[] } {
      const dir = mkdtempSync(join(tmpdir(), "clone-command-"));
      try {
        const bin = join(dir, "bin");
        const work = join(dir, "work");
        execFileSync("mkdir", [bin, work]);
        writeFileSync(join(bin, "git"), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${join(dir, "args")}"\n`);
        chmodSync(join(bin, "git"), 0o755);
        execFileSync("sh", ["-c", command], { cwd: work, env: { PATH: `${bin}:/usr/bin:/bin` }, stdio: "ignore" });
        const args = existsSync(join(dir, "args")) ? readFileSync(join(dir, "args"), "utf8").split("\n").filter(Boolean) : [];
        return { args, files: execFileSync("ls", ["-A", work]).toString().split("\n").filter(Boolean) };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it("shell text in an address is handed to git as text and runs nothing", () => {
      for (const address of [
        "ssh://$(touch${IFS}MARK)@git.example.net/org/repo.git",
        "https://git.example.net/org/repo/tree/$(touch${IFS}MARK)",
        "https://git.example.net/org/repo.git;touch MARK",
        "https://git.example.net/org/re'po.git; touch MARK; '",
        "https://git.example.net/org/`touch MARK`.git",
      ]) {
        const { args, files } = run(buildRepoCloneCommand(profile(address), "main"));
        expect(files, address).toEqual([]);
        expect(args[0], address).toBe("clone");
        expect(args.at(-1), address).toBe("/workspace/app");
      }
    });

    it("shell text in the branch or the folder runs nothing either", () => {
      const { args, files } = run(buildRepoCloneCommand(profile("https://git.example.net/org/repo.git", { workDir: "/workspace/$(touch MARK)" }), "main; touch MARK"));
      expect(files).toEqual([]);
      expect(args).toEqual(["clone", "--branch", "main; touch MARK", "--", "https://git.example.net/org/repo.git", "/workspace/$(touch MARK)"]);
    });

    it("an address that starts with a dash comes after --, so git cannot take it for an option", () => {
      const { args } = run(buildRepoCloneCommand(profile("-uPROGRAM@git.example.net:org/repo"), "main"));
      expect(args.indexOf("--")).toBeGreaterThan(-1);
      expect(args.findIndex((a) => a.includes("git.example.net"))).toBeGreaterThan(args.indexOf("--"));
    });
  });

  it("still needs a repo address", () => {
    expect(() => buildRepoCloneCommand(profile(undefined), "main")).toThrow("Repository URL is required for clone");
  });
});
