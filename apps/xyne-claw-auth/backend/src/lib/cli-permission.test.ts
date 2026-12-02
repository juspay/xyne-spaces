import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../redis.js", () => ({ redisService: {} }));

const { describeCliPermission } = await import("./local-harness.js");
const { cliContinuationTask, cliPermissionSummary, nextAllowedTools } = await import("./local-harness-approval.js");

describe("describeCliPermission", () => {
  it("turns a shell command into a run-command card with an exact rule", () => {
    expect(describeCliPermission("Bash", { command: " git status --short ", description: "Show changes" })).toEqual({
      tool: "run-command",
      params: { command: "git status --short", description: "Show changes" },
      allowRule: "Bash(git status --short)",
    });
  });

  it("turns file edits into an absolute-path edit rule", () => {
    expect(describeCliPermission("Write", { file_path: "/Users/me/repo/a.ts" })).toEqual({
      tool: "create-file",
      params: { file: "/Users/me/repo/a.ts" },
      allowRule: "Edit(//Users/me/repo/a.ts)",
    });
    expect(describeCliPermission("Edit", { file_path: "/Users/me/repo/a.ts" })?.tool).toBe("edit-file");
  });

  it("puts multi-line commands on a card too", () => {
    expect(describeCliPermission("Bash", { command: "cat > a.txt <<'EOF'\nhi\nEOF" })).toEqual({
      tool: "run-command",
      params: { command: "cat > a.txt <<'EOF'\nhi\nEOF" },
      allowRule: "Bash(cat > a.txt <<'EOF'\nhi\nEOF)",
    });
  });

  it("refuses requests it can't describe safely", () => {
    expect(describeCliPermission("Bash", { command: "x".repeat(4001) })).toBeNull();
    expect(describeCliPermission("Edit", { file_path: "relative.ts" })).toBeNull();
    expect(describeCliPermission("bad name!", {})).toBeNull();
  });
});

describe("cli approval continuation", () => {
  it("names what was approved or declined", () => {
    const summary = cliPermissionSummary({ command: "git status" });
    expect(summary).toBe("running `git status`");
    expect(cliContinuationTask({ approved: true, summary })).toMatch(/^The user approved running `git status`/);
    expect(cliContinuationTask({ approved: false, summary })).toMatch(/^The user declined/);
  });

  it("keeps earlier approvals and adds the new rule once", () => {
    expect(nextAllowedTools(["Bash(ls)"], "Bash(git status)")).toEqual(["Bash(ls)", "Bash(git status)"]);
    expect(nextAllowedTools(["Bash(ls)"], "Bash(ls)")).toEqual(["Bash(ls)"]);
    expect(nextAllowedTools(undefined, null)).toBeUndefined();
  });
});

describe("localFeatureGapMessage", () => {
  const device = (features?: string[]) => ({
    installations: [{ provider: "claude-code", binaryPath: "", version: "", authenticated: true, ...(features ? { features } : {}) }],
  });

  it("lets a run through when the desktop app reports what it needs", async () => {
    const { localFeatureGapMessage } = await import("./local-harness.js");
    expect(
      localFeatureGapMessage(
        { provider: "claude-code", device: device(["worktree", "permission-mode"]) as never },
        { workspace: { mode: "worktree" }, permissionMode: "approval-required" },
      ),
    ).toBeNull();
  });

  it("names what an old desktop app can't do", async () => {
    const { localFeatureGapMessage } = await import("./local-harness.js");
    expect(
      localFeatureGapMessage(
        { provider: "claude-code", device: device() as never },
        { workspace: { mode: "worktree" }, permissionMode: "full-access" },
      ),
    ).toMatch(/too old for worktrees and permission modes/);
  });

  it("needs a desktop app that knows plan mode for a plan run", async () => {
    const { localFeatureGapMessage } = await import("./local-harness.js");
    const plan = { workspace: {}, permissionMode: "plan" };
    expect(
      localFeatureGapMessage({ provider: "claude-code", device: device(["permission-mode"]) as never }, plan),
    ).toMatch(/too old for plan mode/);
    expect(
      localFeatureGapMessage(
        { provider: "claude-code", device: device(["permission-mode", "plan-mode"]) as never },
        plan,
      ),
    ).toBeNull();
  });

  it("asks nothing of a plain folder chat on the default mode", async () => {
    const { localFeatureGapMessage } = await import("./local-harness.js");
    expect(
      localFeatureGapMessage(
        { provider: "claude-code", device: device() as never },
        { workspace: {}, permissionMode: "auto-accept-edits" },
      ),
    ).toBeNull();
  });
});
