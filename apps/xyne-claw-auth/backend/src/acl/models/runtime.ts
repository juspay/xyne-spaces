import type { ModelRules } from "../models.js";

/** Card actions, runtime and service callbacks. */
export const RUNTIME_MODELS = {
  // A run's call into its person's desktop app (lib/surface-calls.ts); the device side acts as the device's owner.
  SurfaceCall: { owner: "userId", org: "orgId" },
  // Runs sent to a person's own computer. The expiry sweep finds every org's abandoned ones.
  LocalHarnessRun: { owner: "userId", org: "orgId", services: { scheduler: "read" } },
  // A sandbox environment request is its Claw org's: its admins ask, list and review them signed in
  // (routes/admin-sandbox-environment-requests.ts). No service reads it; the one look across orgs
  // (whether a name waits anywhere) is a peek that answers only an id.
  SandboxRepoConfigRequest: { org: "orgId" },
} satisfies ModelRules;
