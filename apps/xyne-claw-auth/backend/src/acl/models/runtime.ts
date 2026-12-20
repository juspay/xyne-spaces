import type { ModelRule } from "../models.js";

/** Card actions, runtime and service callbacks. */
export const RUNTIME_MODELS: Record<string, ModelRule> = {
  // A run's call into its person's desktop app (lib/surface-calls.ts); the device side acts as the device's owner.
  SurfaceCall: { owner: "userId", org: "orgId" },
  // Sandbox profiles are an org's. The runtime caches every org's workspace profiles in one map
  // (/internal/sandbox-repos), and Spaces' profile editor lists a workspace's org's profiles
  // (/internal/sandbox-profiles reads); its changes run as the org admin who made them.
  SandboxRepoConfig: { org: "orgId", services: { "xyne-claw": "read", "xyne-spaces": "read" } },
};
