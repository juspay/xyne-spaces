/**
 *
 * Human explanation of this file :
 *
 * what an admin's passkey approves for an environment. The data plane checks the passkey in the same call that acts
 * (sandbox-env/approve), for an action and a target it builds from the call's own body, so claw-auth can't approve
 * one thing and send another. The browser builds the same target from what it shows the admin.
 *
 *   approveTarget    -> sandbox-env-approve's target: <requestId>:<sha256 of the canonical approval>
 *   (sandbox-env-download's target is the request id; the data plane checks that one too, in its files call.)
 *
 * The names and targets are shared with the dashboard (xyne-claw-shared sandbox-env/passkey-actions.ts), and so is the
 * function that makes the whole approval (environment-approval.ts): the browser makes it again and compares.
 *
 * Rule used : canonical JSON (keys sorted, no spaces; xyne-claw-shared mcp/canonical-json), SHA-256 as lower-case hex.
 */
import { createHash } from "node:crypto";
import {
  SANDBOX_ENV_APPROVE_ACTION,
  SANDBOX_ENV_DOWNLOAD_ACTION,
  canonicalApproval,
  sandboxEnvApproveTargetOf,
  type SandboxEnvApproval,
} from "xyne-claw-shared/sandbox-env/passkey-actions";

/** The admin actions on sandbox environments that need the admin's passkey. */
// one name for each action, shared with the dashboard (xyne-claw-shared sandbox-env/passkey-actions.ts)
export const APPROVE_ACTION = SANDBOX_ENV_APPROVE_ACTION;
export const DOWNLOAD_ACTION = SANDBOX_ENV_DOWNLOAD_ACTION;

export type Approval = SandboxEnvApproval;

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export function approveTarget(approval: Approval): string {
  return sandboxEnvApproveTargetOf(approval.settings.requestId, sha256Hex(canonicalApproval(approval)));
}
