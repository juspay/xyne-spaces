import type { ModelRules } from "../models.js";

/** Card actions, runtime and service callbacks. */
export const RUNTIME_MODELS = {
  // Unused since agents lost access to the desktop app's browser and window; the table is not yet dropped.
  SurfaceCall: { owner: "userId", org: "orgId" },
  // Sandbox profiles are an org's: a run reads its own org's (/internal/sandbox-repos). Spaces' profile
  // editor lists a workspace's org's profiles (/internal/sandbox-profiles reads); its changes run as
  // the org admin who made them.
  SandboxRepoConfig: { org: "orgId", services: { "xyne-spaces": "read" } },
  // Runs sent to a person's own computer. The expiry sweep finds every org's abandoned ones.
  LocalHarnessRun: { owner: "userId", org: "orgId", services: { scheduler: "read" } },
  // The CLI session on a person's computer behind a conversation.
  LocalHarnessSession: { owner: "userId", org: "user.orgId" },
} satisfies ModelRules;
