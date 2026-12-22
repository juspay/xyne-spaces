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
 * edit's digest, worked out by the vault's side, not by this code. `digestWithMore` (with an org token) is worked out
 * outside this code too (Python, as above).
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
  withMore: { orgTokens: { "github.com/acme": "44fd4ca1c7a01e92c8698ea8f392511e94734340240aa7706fc7314bf6687610" } },
  digestWithMore: "5e531cb39cd5844eb12b6c186bfeb38aa430bb26825e2f37372a4b8f53c1a4f1",
  /** what the person who asks for each signs (asks.ts): the same edit without `requestedBy`, worked out as above */
  askHash: "0a5ef678c792dd18d65d68fc621fc4ac0ebc8defcb73bb48a41ad2ca2cb0d6cb",
  askHashWithMore: "76d19ec646739a3203551e348eb4b8c808841b8eff3c1bfe501bd6ede9265622",
  /**
   * The same edit adding a repository read only: `addRepo` as the form sends it, `configWithRepo` the config it gives
   * (profile-changes.ts editedConfig), which the vault takes (profile_edit.rs, the same config), and its digest and
   * ask hash, worked out as above.
   */
  addRepo: { url: "https://github.com/acme/api.git", branch: "main", access: "r" as const },
  configWithRepo: {
    slug: "team-web",
    name: "Team",
    auxRepos: [{ name: "api", url: "https://github.com/acme/api.git", defaultBranch: "main", workDir: "/workspace/api", access: "r" }],
  },
  digestWithRepo: "cea671b2a0352cf8279b00db3107ce9657b7b8dbb17db18445b285715dc0b69f",
  askHashWithRepo: "7715f2e53de36a8393e7b85e96aba553ad7f6d4bd088b1aa473b2ee063912ab3",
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
      { url: "https://github.com/acme/web.git", branch: "main", access: "rw" as const },
      { url: "https://github.com/acme/lib.git", branch: "v2", folder: "common", access: "r" as const },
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
  hash: "ef0b1bb959bd2f34fd8016f2607cb871a371128d3622ff6104aa34e4ef30ca74",
};
