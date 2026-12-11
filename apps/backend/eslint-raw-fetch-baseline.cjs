// Files allowed to make outbound HTTP calls with the global fetch, node-fetch, axios or undici
// directly. Everything else uses utils/ssrfGuard (safeWebhookFetch; safeProviderFetch for a URL
// a provider handed back) or utils/outboundHttp (internalFetch / hostFetch and their axios
// forms, for a destination fixed in code or config). Nothing new joins this list.

/** Files calling the global fetch(). */
const RAW_FETCH_GLOBAL_FILES = [
  // The helpers themselves.
  'src/utils/outboundHttp.ts',
  // Bot endpoints defined in code (bots/registry.ts); no fixed host or configured base yet.
  'src/bots/unified/execution/external-runtime.ts',
  // sendExternal's direct path: each caller passes its own kind of destination.
  'src/services/encryption/egress.ts',
  // Agent health checks at in-cluster URLs read from Superposition, per agent role.
  'src/services/liveKitService.ts',
];

/** Files importing node-fetch, axios's request functions or undici's fetch. */
const RAW_FETCH_IMPORT_FILES = [
  // The guard itself: safeWebhookFetch is undici's fetch with a checked destination.
  'src/utils/ssrfGuard.ts',
  // internalAxios / hostAxios: axios with a checked destination.
  'src/utils/outboundHttp.ts',
  // Its own guard: checks every redirect hop and goes through the egress proxy.
  'src/services/linkPreviewService.ts',
  // claw-auth's run endpoint with its own undici dispatcher (no body/header timeouts).
  'src/workflowsV2/adapters/sandbox.ts',
];

module.exports = { RAW_FETCH_GLOBAL_FILES, RAW_FETCH_IMPORT_FILES };
