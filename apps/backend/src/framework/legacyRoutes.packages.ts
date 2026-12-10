// Express routes mounted from a package (@xyne/workflow-sdk's createWorkflowRouter, mounted at
// /api/workflows-v2 by src/workflowsV2/router.ts: its session routes and its public webhooks):
// they have no contract, and the source scan (scripts/validate-api-contracts.mjs) cannot see
// them, so only the startup check (legacyRoutes.ts) does. `METHOD path`, the path as the
// package's router declares it, once per registration: the startup check matches them one for one.
//
// Kept by hand: when a package upgrade adds a route, startup outside production fails and names
// it; add it here only once the owners agree (.github/CODEOWNERS). Remove a line when its route goes.
export const PACKAGE_ROUTES: readonly string[] = [];
