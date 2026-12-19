/**
 * TEST ONLY: one approval and the passkey target it gives, checked by claw-auth's signed-settings test (its own sync
 * hash) and by the dashboard's service test (what it asks the passkey for). Both must get `target`. The shape is the
 * data plane's `Approval` (sandbox_settings.rs); its approve builds the same target from the same members.
 */
export const SANDBOX_ENV_APPROVE_TARGET_CASE = {
  approval: {
    settings: {
      environment: "acme-web",
      workspaceId: "ws-test-only",
      requestId: "req-test-only-1",
      repos: [{ repo: "github.com/acme/web", access: "rw" as const }],
      network: "none" as const,
    },
    config: {
      slug: "sandbox-acme-web-setup",
      name: "Acme web",
      repoUrl: "https://github.com/acme/web.git",
      template: "acme-web-workspace-template",
      steps: [] as unknown[],
    },
    files: { "acme-web/README.md": "test only\n", "acme-web/proxy.yaml": "port: 3128\n" },
    requestedBy: "user-test-only-1",
  },
  /** worked out once outside this code (Python: json.dumps sort_keys, no spaces; SHA-256) */
  target: "req-test-only-1:e972b58c41edf1f464fc75268f872470334af021b9e1653da62a71a7e972c127",
  /** the same approval with these settings.orgTokens (each org and its box's hash), worked out the same way */
  orgTokens: { "github.com/acme": "44fd4ca1c7a01e92c8698ea8f392511e94734340240aa7706fc7314bf6687610" },
  targetWithOrgToken: "req-test-only-1:ac04301d10691eac9ccbe587e6c9f14347a7af8086bf255957a23b7398c1b000",
};

/**
 * TEST ONLY: the data plane contract's own example of an edit ("v12 as built"): the hash of the stored config, and the
 * edit's digest, worked out by the vault's side, not by this code. `digestWithMore` (with a workspace and an org token)
 * is worked out outside this code too (Python, as above).
 */
export const SANDBOX_PROFILE_EDIT_CASE = {
  stored: { slug: "team-web", name: "Team web" },
  baseHash: "085d4d6ddef9f5ebbeccd63e8baf2123f4043ec734d5fa2ced25d6d187fb4a9e",
  edit: {
    key: "team-web",
    baseHash: "085d4d6ddef9f5ebbeccd63e8baf2123f4043ec734d5fa2ced25d6d187fb4a9e",
    config: { slug: "team-web", name: "Team" },
    requestedBy: "user-2",
  },
  digest: "f6c6509476cad3d21fcc8de0434b543d139fc4e5897e047da5658c047f698bfc",
  withMore: { workspaceId: "ws-1", orgTokens: { "github.com/acme": "44fd4ca1c7a01e92c8698ea8f392511e94734340240aa7706fc7314bf6687610" } },
  digestWithMore: "eb8f9132123b1e96d78ac77ae1d05ead37a0bd521269a476f992c3c38ec4d951",
  /** what the person who asks for each signs (asks.ts): the same edit without `requestedBy`, worked out as above */
  askHash: "0a5ef678c792dd18d65d68fc621fc4ac0ebc8defcb73bb48a41ad2ca2cb0d6cb",
  askHashWithMore: "0447a5951490b40cc09ae3a9b16a37d6e726d976e1c48d7fe169be133f6955c6",
};

/**
 * TEST ONLY: a new environment's fields and what the person who asks for it signs (asks.ts environmentAskHash), worked
 * out outside this code (Python, as above). The data plane's own test has the same hash for the approval made of them
 * (claw-encryption sandbox_settings.rs).
 */
export const SANDBOX_ENV_ASK_CASE = {
  requestId: "req-test-only-1",
  fields: {
    name: "acme-web",
    displayName: "Acme web",
    description: "",
    workspaceId: "ws-test-only",
    repos: [
      { url: "https://github.com/acme/web.git", branch: "main" },
      { url: "https://github.com/acme/lib.git", branch: "v2", folder: "common" },
    ],
    steps: [{ type: "run" as const, label: "migrate", cmd: "npm run migrate" }],
    ports: { web: 3000 },
    idleTimeoutMs: 60_000,
    image: "golden",
    diskSize: "60Gi",
    resources: "standard",
    warmCount: 0,
    env: [{ name: "APP_MODE", value: "é" }],
    network: "none" as const,
    orgTokens: { "github.com/acme": "44fd4ca1c7a01e92c8698ea8f392511e94734340240aa7706fc7314bf6687610" },
  },
  hash: "adb50a0c21bd27300b4be9adacb778430a8cfb24e41425f43159a25ab55918a8",
};
