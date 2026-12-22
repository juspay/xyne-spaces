import { describe, expect, it } from "vitest";
import { BUILT_IN_NO_PUSH_NOTE, DEFAULT_REPO_CONFIGS, PUSH_BRANCHES_NOTE } from "xyne-claw-shared";
import { pinnedRepoPushNote, sandboxGitPrimerLine } from "../src/routes/run.js";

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

  it("any other sandbox is told to push claw/<short-name>, never main, master or release*, and how to open the PR", () => {
    for (const profileKey of [ENVIRONMENT, undefined]) {
      const line = sandboxGitPrimerLine(profileKey);
      expect(line).toContain("Cut your branch as `claw/<short-name>`");
      expect(line).toContain("never main, master or a release* branch");
      expect(line).toContain("to a repository this sandbox can only read (fetch only)");
      expect(line).toContain("create_pull_request");
      expect(line).not.toMatch(TAGGED);
      expect(line).not.toContain("names other branches");
      expect(line).not.toContain("built-in");
    }
  });
});

describe("the pinned repo's push note", () => {
  it("a built-in profile: nothing can be pushed", () => {
    expect(pinnedRepoPushNote(BUILT_IN)).toBe(BUILT_IN_NO_PUSH_NOTE);
    expect(BUILT_IN_NO_PUSH_NOTE).toContain("can fetch its repositories but cannot push to them");
  });

  it("any other profile: claw/<short-name> only, and a read-only repository is fetch only", () => {
    expect(pinnedRepoPushNote(ENVIRONMENT)).toBe(PUSH_BRANCHES_NOTE);
    expect(PUSH_BRANCHES_NOTE).toContain("Branches you can push: claw/<short-name> only");
    expect(PUSH_BRANCHES_NOTE).toContain("never main, master or a release* branch");
    expect(PUSH_BRANCHES_NOTE).toContain("can only read is fetch only");
    expect(PUSH_BRANCHES_NOTE).not.toMatch(TAGGED);
  });
});
