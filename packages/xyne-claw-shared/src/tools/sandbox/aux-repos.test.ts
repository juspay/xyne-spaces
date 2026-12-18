import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareAuxRepos, type AuxRepo, type RepoSetupConfig } from "./tools.js";

// A repository added to a profile after its disk was built. The commands run in a real shell with the real git, and
// the sandbox's git settings send the host's address somewhere else, as they do in a sandbox (there: the git gateway).
describe("the auxiliary repositories of a profile at sandbox start", () => {
  let root: string;
  let env: NodeJS.ProcessEnv;
  let ran: string[];
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd, env, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();

  /** A repository the stand-in gateway serves, with a main branch and one named feat. */
  const serve = (name: string): void => {
    const dir = join(root, "served", `${name}.git`);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    for (const branch of ["main", "feat"]) {
      if (branch !== "main") git(dir, "checkout", "-q", "-b", branch);
      writeFileSync(join(dir, "branch.txt"), branch);
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", branch);
    }
    git(dir, "checkout", "-q", "main");
  };
  const aux = (name: string, over: Partial<AuxRepo> = {}): AuxRepo => ({
    name,
    url: `https://git.example.net/org/${name}.git`,
    defaultBranch: "main",
    workDir: join(root, "workspace", name),
    ...over,
  });
  const profile = (...auxRepos: AuxRepo[]): RepoSetupConfig => ({ slug: "p", name: "P", description: "", defaultBranch: "main", workDir: "/workspace/app", template: "t", steps: [], auxRepos });
  const session = {
    commands: {
      run: async (command: string) => {
        ran.push(command);
        return { stdout: spawnSync("sh", ["-c", command], { env }).stdout.toString() };
      },
      runDetached: async (command: string) => {
        ran.push(command);
        return command;
      },
      pollJob: async (command: string) => {
        const { status, stderr } = spawnSync("sh", ["-c", command], { env });
        return { done: true, exitCode: status, stderr: stderr.toString() };
      },
    },
  };
  const branchIn = (repo: AuxRepo): string => git(repo.workDir, "rev-parse", "--abbrev-ref", "HEAD");

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "aux-repos-"));
    ran = [];
    env = {
      PATH: process.env["PATH"],
      HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.file://${root}/served/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://git.example.net/org/",
    };
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("clones one that is not on the disk, by its plain address, and then only fetches it", async () => {
    serve("docs");
    const docs = aux("docs");
    const log: string[] = [];
    expect(await prepareAuxRepos(session, profile(docs), {}, log, 1)).toEqual([docs.workDir]);
    expect(branchIn(docs)).toBe("main");
    expect(log).toEqual([`Aux docs: not on this sandbox's disk, cloning main into ${docs.workDir}...`, "Aux docs: cloned, on main"]);
    expect(ran).toEqual([
      `test -e '${docs.workDir}/.git' && echo there || echo missing`,
      `git clone --branch 'main' -- 'https://git.example.net/org/docs.git' '${docs.workDir}'`,
    ]);

    ran.length = 0;
    log.length = 0;
    expect(await prepareAuxRepos(session, profile(docs), {}, log, 1)).toEqual([docs.workDir]);
    expect(ran.filter((command) => command.includes("git clone"))).toEqual([]);
    expect(log).toEqual(["Aux docs: fetching main...", "Aux docs: on main"]);
  });

  it("checks out the branch a run asks for, also right after the clone", async () => {
    serve("docs");
    const docs = aux("docs");
    const log: string[] = [];
    await prepareAuxRepos(session, profile(docs), { docs: "feat" }, log, 1);
    expect(branchIn(docs)).toBe("feat");
    expect(log.at(-1)).toBe("Aux docs: on feat");
  });

  it("a clone that is refused is named in the log, its folder is not counted, and the others go on", async () => {
    serve("docs");
    const [gone, docs] = [aux("gone"), aux("docs")];
    const log: string[] = [];
    expect(await prepareAuxRepos(session, profile(gone, docs), {}, log, 1)).toEqual([docs.workDir]);
    expect(log[1]).toMatch(new RegExp(`^Aux gone: WARN the clone failed \\(exit 128\\), so ${gone.workDir} is not there: `));
    expect(existsSync(gone.workDir)).toBe(false);
    expect(branchIn(docs)).toBe("main");
  });

  it("a clone that does not end in time is named in the log, and its folder is not counted", async () => {
    const docs = aux("docs");
    const log: string[] = [];
    const slow = { commands: { ...session.commands, pollJob: async () => ({ done: false, exitCode: null, stderr: "" }) } };
    expect(await prepareAuxRepos(slow, { ...profile(docs), cloneTimeoutMs: 20 }, {}, log, 1)).toEqual([]);
    expect(log.at(-1)).toBe(`Aux docs: WARN the clone is still running after 0.02s; ${docs.workDir} is not complete yet.`);
  });

  it("a branch that does not exist leaves the repository on the one it had", async () => {
    serve("docs");
    const docs = aux("docs");
    const log: string[] = [];
    expect(await prepareAuxRepos(session, profile(docs), { docs: "nope" }, log, 1)).toEqual([docs.workDir]);
    expect(branchIn(docs)).toBe("main");
    expect(log.at(-1)).toContain("Aux docs: WARN nope checkout failed");
  });

  it("text of the shell in a branch, a folder or an address runs nothing", async () => {
    serve("docs");
    const mark = join(root, "MARK");
    const log: string[] = [];
    await prepareAuxRepos(session, profile(aux("docs")), { docs: `main; touch ${mark}; '$(touch ${mark})'` }, log, 1);
    await prepareAuxRepos(session, profile(aux("a", { workDir: `${root}/w/$(touch ${mark})` }), aux("b", { url: `https://git.example.net/org/b'; touch ${mark}; '.git` })), {}, log, 1);
    expect(existsSync(mark)).toBe(false);
  });

  it("a branch that reads as an option of git is not one", async () => {
    serve("docs");
    const docs = aux("docs");
    const mark = join(root, "MARK");
    await prepareAuxRepos(session, profile(docs), { docs: `--upload-pack=touch ${mark};` }, [], 1);
    expect(existsSync(mark)).toBe(false);
    expect(branchIn(docs)).toBe("main");
  });

  it("never carries a login in an address into the sandbox", async () => {
    await prepareAuxRepos(session, profile(aux("docs", { url: "https://x-access-token:NOT-A-REAL-SECRET@git.example.net/org/docs.git" })), {}, [], 1);
    expect(ran.join("\n")).not.toContain("NOT-A-REAL-SECRET");
  });

  it("a sandbox that does not answer is named in the log and stops nothing", async () => {
    const log: string[] = [];
    const down = { commands: { ...session.commands, run: async () => Promise.reject(new Error("router: 502")) } };
    expect(await prepareAuxRepos(down, profile(aux("docs")), {}, log, 1)).toEqual([]);
    expect(log).toEqual(["Aux docs: WARN error — router: 502"]);
  });
});
