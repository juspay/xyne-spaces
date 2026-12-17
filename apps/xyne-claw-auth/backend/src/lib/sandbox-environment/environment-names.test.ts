import { describe, expect, it } from "vitest";
import { environmentBindingProblem } from "./environment-names.js";

describe("which profile row a claim for an environment is answered for", () => {
  const approved = { id: "req-1", workspaceId: "ws_1" };
  const row = { key: "acme-web", workspaceId: "ws_1", approvedRequestId: "req-1" };

  it("the row the environment's approval wrote, in its workspace, for a run in that workspace", () => {
    expect(environmentBindingProblem({ row, approved, runWorkspaceId: "ws_1" })).toBeNull();
  });

  it("no other: a row made again under the name, a row moved, another workspace's run, no approved environment", () => {
    expect(environmentBindingProblem({ row: { ...row, approvedRequestId: null }, approved, runWorkspaceId: "ws_1" })).toBe("the profile is not the one the environment's approval wrote");
    expect(environmentBindingProblem({ row: { ...row, workspaceId: "ws_2", approvedRequestId: null }, approved, runWorkspaceId: "ws_2" })).toBe("the profile is not the one the environment's approval wrote");
    expect(environmentBindingProblem({ row: { ...row, approvedRequestId: "req-9" }, approved, runWorkspaceId: "ws_1" })).toBe("the profile is not the one the environment's approval wrote");
    expect(environmentBindingProblem({ row: { ...row, workspaceId: "ws_2" }, approved, runWorkspaceId: "ws_2" })).toBe("the profile is not in the environment's workspace");
    expect(environmentBindingProblem({ row, approved, runWorkspaceId: "ws_2" })).toBe("the run is not in the environment's workspace");
    expect(environmentBindingProblem({ row, approved, runWorkspaceId: null })).toBe("the run is not in the environment's workspace");
    expect(environmentBindingProblem({ row: undefined, approved, runWorkspaceId: "ws_1" })).toBe("no profile has this name");
    expect(environmentBindingProblem({ row, approved: null, runWorkspaceId: "ws_1" })).toBe("no approved environment has this name");
  });
});
