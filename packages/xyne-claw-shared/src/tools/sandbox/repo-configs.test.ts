import { describe, expect, it } from "vitest";
import { disabledSandboxTools, isReadOnlyJob, SBX_GIT } from "./repo-configs.js";

describe("isReadOnlyJob", () => {
  it("sends unattended runs to the shared read-only sandbox", () => {
    for (const eventType of ["automation", "scheduled_job", "scheduled", "proactivity"]) {
      expect(isReadOnlyJob(eventType, "c1")).toBe(true);
    }
    expect(isReadOnlyJob(undefined, "scheduled_job1_123")).toBe(true);
  });

  it("leaves a person's own run its own sandbox", () => {
    expect(isReadOnlyJob("USER_MENTIONED", "c1")).toBe(false);
    expect(isReadOnlyJob(undefined, undefined)).toBe(false);
  });
});

it("classifies sandbox commands, changes and file delivery separately from reads", () => {
  expect(SBX_GIT.disabledTools).toEqual(expect.arrayContaining([
    "sandbox-create", "sandbox-destroy", "sandbox-run", "sandbox-run-detached", "write",
    "sandbox-write-file", "sandbox-edit-file", "sandbox-copy-in", "sandbox-deliver-files",
    "postman-sbx-run-collection", "ui-test-variations",
    "analyze-skill-recording", "create-video-explainer", "sandbox-pw-evaluate", "sandbox-pw-click",
  ]));
  for (const name of ["sandbox-repo-setup", "sandbox-read-file", "git-read", "sandbox-poll-job", "visual-check", "sandbox-pw-snapshot"]) {
    expect(SBX_GIT.disabledTools).not.toContain(name);
  }
});

it("keeps browser actions on pinned profiles without a repository", () => {
  const job = { restrictedMode: false, readOnlyJob: true, forceReadOnlySandbox: false };
  const profile = { repoUrl: "" };
  expect(disabledSandboxTools(job, profile).size).toBe(0);
  const restricted = disabledSandboxTools({ ...job, restrictedMode: true }, profile);
  expect(restricted.has("sandbox-run")).toBe(true);
  for (const name of ["sandbox-pw-click", "page-navigate", "page-click", "page-type", "page-press"]) {
    expect(restricted.has(name)).toBe(false);
    expect(disabledSandboxTools(job).has(name)).toBe(true);
    expect(disabledSandboxTools({ ...job, forceReadOnlySandbox: true }, profile).has(name)).toBe(true);
  }
});
