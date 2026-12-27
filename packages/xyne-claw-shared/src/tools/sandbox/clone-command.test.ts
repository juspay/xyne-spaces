import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRepoCloneCommand, cloneUnlessThereCommand, type RepoSetupConfig } from "./tools.js";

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

describe("cloneUnlessThereCommand, run by a real shell and git", () => {
  /** A sandbox: a repository to clone, the folder it goes to, and flock where the machine has none. */
  function sandbox() {
    const dir = mkdtempSync(join(tmpdir(), "clone-again-"));
    const app = join(dir, "it's an app");
    mkdirSync(join(dir, "bin"));
    // flock(1) for a lock the shell holds as file 9
    writeFileSync(join(dir, "bin", "flock"), `#!/usr/bin/perl\nopen(my $f, ">&=", $ARGV[0]) or die; flock($f, 2) or die;\n`);
    chmodSync(join(dir, "bin", "flock"), 0o755);
    // GNU mv's -T, for a Mac: the target itself is replaced, and only when it is an empty folder or missing
    writeFileSync(join(dir, "bin", "mv"), `#!/bin/sh\nif [ "$1" = -T ]; then shift 2; if [ -d "$2" ]; then rmdir "$2" || exit 1; fi; set -- -- "$@"; fi\nexec /bin/mv "$@"\n`);
    chmodSync(join(dir, "bin", "mv"), 0o755);
    const env = {
      PATH: `${dir}/bin:${process.env["PATH"]}`, HOME: dir,
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${dir}/origin.insteadOf`, GIT_CONFIG_VALUE_0: "https://git.example.net/org/repo.git",
    };
    const sh = (cmd: string) => execFileSync("bash", ["-c", cmd], { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    sh("git init -q -b main origin && git -C origin -c user.name=t -c user.email=t@example.test commit -q --allow-empty -m one");
    const command = cloneUnlessThereCommand(profile("https://git.example.net/org/repo.git", { workDir: app }), "main").replace("/tmp/claw-clone.lock", `${dir}/lock`).replace("/proc/", `${dir}/proc/`);
    return { dir, app, env, sh, command, head: () => execFileSync("git", ["-C", app, "log", "--format=%s"], { encoding: "utf8" }).trim() };
  }

  it("clones where nothing is, and sets aside what is left of a clone that was cut off", () => {
    const { dir, app, sh, command, head } = sandbox();
    sh(command);
    expect(head()).toBe("one");
    rmSync(app, { recursive: true });
    mkdirSync(join(app, ".git", "objects"), { recursive: true });
    writeFileSync(join(app, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(app, ".git", "config"), "# mine");
    const said = sh(command);
    expect(head()).toBe("one");
    const aside = readdirSync(dir).filter((name) => name.includes(".unfinished-"));
    expect(aside).toHaveLength(1);
    expect(said).toBe(`set aside ${join(dir, aside[0]!)}`);
    expect(readFileSync(join(dir, aside[0]!, "it's an app", ".git", "config"), "utf8")).toBe("# mine");
  });

  it("keeps a whole clone, and files that are no clone", () => {
    const { app, sh, command } = sandbox();
    mkdirSync(app);
    writeFileSync(join(app, "mine"), "");
    expect(() => sh(command)).toThrow(/already exists/);
    expect(existsSync(join(app, "mine"))).toBe(true);
    rmSync(app, { recursive: true });
    sh(command);
    writeFileSync(join(app, "mine"), "");
    sh(command);
    expect(existsSync(join(app, "mine"))).toBe(true);
  });

  it("clones again where a clone was cut off while it wrote its files, and keeps all that was there", () => {
    const { dir, app, sh, command } = sandbox();
    sh(`cd origin && echo one > a && echo two > b && git add a b && git -c user.name=t -c user.email=t@example.test commit -q -m files`);
    sh(`git clone -q --no-checkout origin "${app}" && printf o > "${app}/a" && touch "${app}/mine" "${app}/.git/index.lock"`);
    const aside = sh(command).replace("set aside ", "");
    expect(sh(`cd "${app}" && cat a b && git status --porcelain`)).toBe("one\ntwo");
    expect(readdirSync(join(aside, "it's an app")).sort()).toEqual([".git", "a", "mine"]);
    expect(sh(command)).toBe("");
    expect(readdirSync(dir).some((name) => name.endsWith(".cloning"))).toBe(false);
  });

  it("a folder that appears while it clones is left as it is, with nothing put into it", () => {
    const { app, sh, command } = sandbox();
    const racing = command.replace("&& mv -T", `&& mkdir '${app.replace("'", "'\\''")}' && touch '${app.replace("'", "'\\''")}/theirs' && mv -T`);
    expect(racing).not.toBe(command);
    expect(() => sh(racing)).toThrow();
    expect(readdirSync(app)).toEqual(["theirs"]);
  });

  it("nothing half cloned gets the folder's name, and the next try starts anew", () => {
    const { app, sh, command, head } = sandbox();
    sh("mv origin elsewhere");
    expect(() => sh(command)).toThrow();
    expect(existsSync(app)).toBe(false);
    sh(`mv elsewhere origin && mkdir -p "${app}.cloning/.git"`);
    sh(command);
    expect(head()).toBe("one");
    expect(existsSync(`${app}.cloning`)).toBe(false);
  });

  it("keeps a repository someone began, with no commit where it stands", () => {
    const { app, sh, command, head } = sandbox();
    sh(`git init -q "${app}" && touch "${app}/mine"`);
    expect(() => sh(command)).toThrow(/already exists/);
    expect(existsSync(join(app, "mine"))).toBe(true);
    rmSync(app, { recursive: true });
    sh(command);
    // a branch without a commit, and no file: the other branch's commits are only here
    sh(`git -C "${app}" checkout -q --orphan x`);
    expect(() => sh(command)).toThrow(/already exists/);
    sh(`git -C "${app}" checkout -q main`);
    expect(head()).toBe("one");
  });

  it("waits for a clone that never took the lock, but not for one into another folder", async () => {
    const { dir, app, env, command, sh, head } = sandbox();
    const process = (id: number, ...args: string[]) => {
      mkdirSync(join(dir, "proc", String(id)), { recursive: true });
      writeFileSync(join(dir, "proc", String(id), "cmdline"), args.map((arg) => `${arg}\0`).join(""));
    };
    process(1, "git", "clone", "--", "address", `${app}-2`);
    process(2, "bash", "-c", `git clone -- address ${app}`);
    process(3, "git", "clone", "--branch", "main", "--", "address", app);
    mkdirSync(join(app, ".git"), { recursive: true });
    const running = spawn("bash", ["-c", `sleep 1 && rm -rf "$1" && git clone -q origin "$1" && touch "$1/first" && rm -r proc/3`, "sh", app], { cwd: dir, env, stdio: "ignore" });
    const ended = new Promise((resolve) => running.on("close", resolve));
    sh(command);
    expect(existsSync(join(app, "first"))).toBe(true);
    expect(head()).toBe("one");
    expect(await ended).toBe(0);
  });

  it("waits for a clone that still runs, and takes it", async () => {
    const { dir, app, env, command, sh, head } = sandbox();
    // an earlier setup's: it has the lock and a folder with no commit yet
    const running = spawn("bash", ["-c", `exec 9>"${dir}/lock" && flock 9 && mkdir -p "$1/.git" && touch "${dir}/began" && sleep 1 && rm -rf "$1" && git clone -q origin "$1" && touch "$1/first"`, "sh", app], { cwd: dir, env, stdio: "ignore" });
    const ended = new Promise((resolve) => running.on("close", resolve));
    while (!existsSync(join(dir, "began"))) await new Promise((r) => setTimeout(r, 10));
    sh(command);
    expect(existsSync(join(app, "first"))).toBe(true);
    expect(head()).toBe("one");
    expect(await ended).toBe(0);
  });
});
