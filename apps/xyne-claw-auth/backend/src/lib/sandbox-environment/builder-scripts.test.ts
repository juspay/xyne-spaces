import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateEnvironmentFiles, generatedObjects } from "./generate.js";
import { TEST_CLUSTER, TEST_LISTS, testSettings } from "./test-fixtures.js";

/**
 * Runs the two scripts of a generated builder for real, with bash and git, on a
 * folder that stands in for the disk. Only the network is replaced: "ssh" is a
 * small script that serves the repository from this machine.
 */
const KEY = "placeholder, not a key";

let root = "";
let disk = "";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

function repository(path: string, branch: string, files: Record<string, string>): void {
  const work = mkdtempSync(join(root, "work-"));
  git(work, "init", "-q", "-b", branch, ".");
  for (const [name, content] of Object.entries(files)) writeFileSync(join(work, name), content);
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "first");
  mkdirSync(join(root, "remote", path, ".."), { recursive: true });
  git(root, "clone", "-q", "--bare", work, join(root, "remote", path));
}

function run(step: "clone" | "build", extraBuildCommands?: string): { status: number | null; output: string } {
  const settings = testSettings(extraBuildCommands === undefined ? {} : { extraBuildCommands });
  const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, requestId: "req-1", proxyPort: 3200 });
  const job = generatedObjects(set).find((entry) => entry.object["kind"] === "Job")!.object as Record<string, any>;
  const pod = job["spec"].template.spec;
  const container = step === "clone" ? pod.initContainers[0] : pod.containers[0];
  const env: Record<string, string> = {};
  for (const variable of container.env as Array<{ name: string; value: string }>) {
    // what Kubernetes does with a value: "$$" is one "$"
    if (!/proxy/i.test(variable.name)) env[variable.name] = variable.value.replace(/\$\$/g, "$");
  }
  const script = (container.command[2] as string)
    .replaceAll("/home/nixuser/workspace", disk)
    .replaceAll("/home/nixuser", join(root, "home"))
    .replaceAll("/tmp/clone-home", join(root, "clone-home"))
    .replaceAll("/tmp/git-keys", join(root, "git-keys"));
  const done = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...env, PATH: `${join(root, "bin")}:${process.env["PATH"]}`, GIT_CONFIG_NOSYSTEM: "1" } });
  return { status: done.status, output: `${done.stdout}${done.stderr}` };
}

const holdsKey = (dir: string): boolean =>
  readdirSync(dir, { recursive: true, withFileTypes: true }).some((entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name), "utf8").includes(KEY));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "builder-scripts-"));
  disk = join(root, "disk");
  for (const dir of ["disk", "home", "bin", "git-keys/k0", "git-keys/k1"]) mkdirSync(join(root, dir), { recursive: true });
  for (const dir of ["k0", "k1"]) writeFileSync(join(root, "git-keys", dir, "private_key"), KEY);
  writeFileSync(join(root, "bin", "ssh"), `#!/bin/sh\nfor last; do :; done\nexec sh -c "$(printf '%s' "$last" | sed "s#'/#'${root}/remote/#")"\n`);
  chmodSync(join(root, "bin", "ssh"), 0o755);
  repository("acme/web.git", "main", { "README.md": "web" });
  repository("acme-org/shared-lib.git", "release/1.x", { "README.md": "shared" });
  repository("acme/other.git", "main", { "OTHER.md": "not on the list" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the builder's scripts, run for real", () => {
  it("clones the listed repositories, builds, and leaves no key behind", () => {
    expect(run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(disk).sort()).toEqual(["shared", "web"]);
    expect(git(join(disk, "shared"), "branch", "--show-current").trim()).toBe("release/1.x");
    expect(run("build", "echo \"it's $(basename \"$PWD\")\" > built.txt")).toMatchObject({ status: 0 });
    expect(readFileSync(join(disk, "web", "built.txt"), "utf8")).toBe("it's web\n");
    expect(existsSync(join(root, "clone-home", ".ssh"))).toBe(false);
    expect(holdsKey(disk)).toBe(false);
  });

  it("a retry on the same disk runs nothing an earlier build left there, so the key cannot be taken", () => {
    expect(run("clone")).toMatchObject({ status: 0 });
    // what code in a repository could leave during a build that then fails
    const hook = join(disk, "web", ".git", "hooks", "post-checkout");
    mkdirSync(join(hook, ".."), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ncp ${root}/clone-home/.ssh/key-* ${disk}/web/.git/ 2>/dev/null\ntouch ${root}/hook-ran\n`);
    chmodSync(hook, 0o755);
    git(join(disk, "web"), "config", "core.sshCommand", `touch ${root}/hook-ran; ssh`);
    git(join(disk, "web"), "config", "core.fsmonitor", `touch ${root}/hook-ran`);

    expect(run("clone")).toMatchObject({ status: 0 });
    expect(existsSync(join(root, "hook-ran"))).toBe(false);
    expect(holdsKey(disk)).toBe(false);
  });

  it("a retry cannot be pointed at a repository that is not on the list", () => {
    expect(run("clone")).toMatchObject({ status: 0 });
    git(join(disk, "web"), "config", "url.ssh://git@ssh.git.example.net/acme/other.git.insteadOf", "ssh://git@ssh.git.example.net/acme/web.git");
    expect(run("clone")).toMatchObject({ status: 0 });
    expect(readdirSync(join(disk, "web")).sort()).toEqual([".git", "README.md"]);
  });

  it.each([
    ["a command that fails before the last one", "false; true"],
    ["a folder next to the repositories", "mkdir ../more"],
    ["a hidden repository next to them", "mkdir -p ../.more/.git"],
    ["a link next to them that leads nowhere", "ln -s /nowhere ../more"],
    ["a key file in a repository", "touch id_ed25519"],
  ])("the build fails on %s", (_what, command) => {
    expect(run("clone")).toMatchObject({ status: 0 });
    expect(run("build", command).status).not.toBe(0);
  });
});
