import { describe, expect, it } from "vitest";
import { SANDBOX_ENV_APPROVE_TARGET_CASE } from "xyne-claw-shared/sandbox-env/passkey-actions.cases";
import { sandboxEnvApproveTarget } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { APPROVE_ACTION, DOWNLOAD_ACTION, approveTarget, type Approval } from "./signed-settings.js";

describe("what an admin's passkey approves", () => {
  it("uses the action names the dashboard asks for", () => {
    expect([APPROVE_ACTION, DOWNLOAD_ACTION]).toEqual(["sandbox-env-approve", "sandbox-env-download"]);
  });

  it("builds the same approve target as the dashboard, from the same approval", async () => {
    const approval: Approval = SANDBOX_ENV_APPROVE_TARGET_CASE.approval;
    // the server's own hash (node:crypto), the browser's (Web Crypto), and the target worked out outside the code
    expect(approveTarget(approval)).toBe(SANDBOX_ENV_APPROVE_TARGET_CASE.target);
    expect(await sandboxEnvApproveTarget(approval)).toBe(approveTarget(approval));
    expect(approveTarget({ ...approval, settings: { ...approval.settings, orgTokens: SANDBOX_ENV_APPROVE_TARGET_CASE.orgTokens } })).toBe(SANDBOX_ENV_APPROVE_TARGET_CASE.targetWithOrgToken);
  });
});
