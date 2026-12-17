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
};
