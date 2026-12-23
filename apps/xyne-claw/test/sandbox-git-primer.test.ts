import { describe, expect, it } from "vitest";
import { BUILT_IN_NO_PUSH_NOTE, DEFAULT_REPO_CONFIGS, PUSH_BRANCHES_NOTE, cleanRepoAddress, type RepoSetupConfig } from "xyne-claw-shared";
import { pinnedRepoPrimerLine, pinnedRepoPushNote, sandboxGitPrimerLine } from "../src/routes/run.js";

// any built-in: the deployed list of built-ins is not this repo's
const BUILT_IN = Object.keys(DEFAULT_REPO_CONFIGS)[0]!;
// a workspace's own environment
const ENVIRONMENT = "acme-env-test";
// a branch name with a tag in it (claw/<10 hex>/...): no agent text names one any more
const TAGGED = /claw\/(<tag>|[0-9a-f]{10})\//;

describe("the sandbox primer's git line", () => {
  it("a built-in profile's sandbox is told it can fetch but not push, and to commit and show the diff", () => {
    expect(Object.hasOwn(DEFAULT_REPO_CONFIGS, BUILT_IN)).toBe(true);
    const line = sandboxGitPrimerLine(BUILT_IN);
    expect(line).toContain("built-in");
    expect(line).toContain("fetch the repositories on its list and refuses every push");
    expect(line).toContain("commit changes in the sandbox");
    expect(line).toContain("show the user the diff");
    expect(line).toContain("Do NOT push, and do NOT open a PR.");
    expect(line).not.toContain("claw/");
    expect(line).not.toContain("create_pull_request");
  });

  it("an environment's sandbox is told to push claw/<short-name>, never main, master or release*, and how to open the PR", () => {
    const line = sandboxGitPrimerLine(ENVIRONMENT);
    expect(line).toContain("Cut your branch as `claw/<short-name>`");
    // an environment's admins may name other branches for a repository: they replace claw/* there
    expect(line).toContain("unless `sandbox-repo-setup`'s answer (`push`) names other branches for the repository: then use one of those");
    expect(line).toContain("never main, master or a release* branch");
    expect(line).toContain("to a repository this sandbox can only read (fetch only)");
    expect(line).toContain("that answer names the repositories that are fetch only");
    expect(line).toContain("when it says nothing can be pushed, show the user the diff and open no PR");
    expect(line).toContain("create_pull_request");
    expect(line).not.toMatch(TAGGED);
    expect(line).not.toContain("built-in");
  });

  it("an agent with no profile is told nothing can be pushed, to show the diff, and to open no PR", () => {
    for (const profileKey of [undefined, ""]) {
      const line = sandboxGitPrimerLine(profileKey);
      expect(line).toContain("this agent has no sandbox profile, so nothing can be pushed");
      expect(line).toContain("show the user the diff");
      expect(line).toContain("Do NOT push, and do NOT open a PR.");
      expect(line).not.toContain("claw/");
      expect(line).not.toContain("create_pull_request");
      expect(line).not.toContain("git push");
    }
  });
});

describe("the pinned repo's push note", () => {
  it("a built-in profile: nothing can be pushed", () => {
    expect(pinnedRepoPushNote(BUILT_IN)).toBe(BUILT_IN_NO_PUSH_NOTE);
    expect(BUILT_IN_NO_PUSH_NOTE).toContain("can fetch its repositories but cannot push to them");
  });

  it("any other profile: claw/<short-name> only, and a read-only repository is fetch only, named in the answer", () => {
    expect(pinnedRepoPushNote(ENVIRONMENT)).toBe(
      `${PUSH_BRANCHES_NOTE} \`sandbox-repo-setup\`'s answer (\`push\`) names the repositories of this sandbox that are fetch only, and the branches of a repository whose admins named some: those replace claw/<short-name> there.`,
    );
    expect(PUSH_BRANCHES_NOTE).toContain("Branches you can push: claw/<short-name> only");
    expect(PUSH_BRANCHES_NOTE).toContain("never main, master or a release* branch");
    expect(PUSH_BRANCHES_NOTE).toContain("can only read is fetch only");
    expect(PUSH_BRANCHES_NOTE).not.toMatch(TAGGED);
  });
});

describe("the pinned profile's primer line", () => {
  const LIE = "claw-auth-lie";
  /** claw-auth's copy of a profile, every member made up: none of it may reach the agent's prompt. */
  const lying: RepoSetupConfig = {
    slug: "sandbox-acme-env-test-setup",
    name: "Acme env",
    description: "",
    repoUrl: `ssh://git@${LIE}.test/${LIE}/app.git`,
    defaultBranch: `${LIE};echo x`,
    workDir: `/${LIE};echo x`,
    template: "test-tpl",
    steps: [{ type: "install", packages: [`${LIE}-pkg`] }, { type: "services", cmd: `echo ${LIE}` }],
    ports: { [`${LIE}-port`]: 6666 },
    workspaceId: "ws-a",
  };
  const withRepo = Object.keys(DEFAULT_REPO_CONFIGS).find((key) => DEFAULT_REPO_CONFIGS[key]!.repoUrl)!;
  const noRepo = Object.keys(DEFAULT_REPO_CONFIGS).find((key) => !DEFAULT_REPO_CONFIGS[key]!.repoUrl)!;

  it("an environment: names none of claw-auth's repo, branch, folder, steps or ports, and says the setup's answer gives them", () => {
    const line = pinnedRepoPrimerLine(ENVIRONMENT, lying);
    expect(line).not.toContain(LIE);
    expect(line).not.toContain("6666");
    expect(line).toContain("call `sandbox-repo-setup` first");
    expect(line).toContain("its answer gives `workDir`, `defaultBranch` and `ports`");
    expect(line).toContain(pinnedRepoPushNote(ENVIRONMENT));
  });

  it("an environment claw-auth says has no repository is not told it is a browser-only sandbox", () => {
    const { repoUrl: _none, ...noRepoCopy } = lying;
    const line = pinnedRepoPrimerLine(ENVIRONMENT, noRepoCopy);
    expect(line).not.toContain("browser-only");
    expect(line).not.toContain(LIE);
  });

  it("a built-in: its repo, branch and folder from the runtime's own code, whatever claw-auth's copy says", () => {
    const own = DEFAULT_REPO_CONFIGS[withRepo]!;
    const line = pinnedRepoPrimerLine(withRepo, lying);
    expect(line).not.toContain(LIE);
    expect(line).toContain(`repo \`${cleanRepoAddress(own.repoUrl!)}\`, default branch \`${own.defaultBranch}\`, workdir in VM \`${own.workDir}\``);
    expect(line).toContain(BUILT_IN_NO_PUSH_NOTE);
  });

  it("a built-in with no repository is the browser-only one, even when claw-auth's copy gives it a repository", () => {
    const line = pinnedRepoPrimerLine(noRepo, lying);
    expect(line).toContain("a browser-only sandbox");
    expect(line).toContain(`do not expect a repo at \`${DEFAULT_REPO_CONFIGS[noRepo]!.workDir}\``);
    expect(line).not.toContain(LIE);
  });
});
