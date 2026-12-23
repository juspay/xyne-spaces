import { clusterFor, parseSandboxEnvironmentPlatform, type OrgCluster, type SandboxEnvironmentLists } from "./platform.js";
import type { EnvironmentSettings, RepoVisibility } from "./settings.js";

/** The Claw org of the tests' people, unless a test says another. */
export const TEST_CLAW_ORG = "org-1";

/** A complete platform file for tests. Every address is from a documentation range and every name is made up. */
export const TEST_PLATFORM_FILE = {
  lists: {
    images: { golden: { label: "Workspace" } },
    diskSizes: ["60Gi"],
    resourceSizes: {
      standard: {
        label: "Standard",
        sandbox: { requests: { cpu: "2", memory: "16Gi", "ephemeral-storage": "2Gi" }, limits: { cpu: "4", memory: "16Gi", "ephemeral-storage": "20Gi" } },
        builder: { requests: { cpu: "6", memory: "32Gi", "ephemeral-storage": "2Gi" }, limits: { cpu: "12", memory: "32Gi", "ephemeral-storage": "20Gi" } },
      },
    },
    warmCount: { min: 0, max: 2 },
    placeholderWords: ["name:", "project_id", "sql_ip:"],
  },
  cluster: {
    namespace: "sandboxes",
    storageClass: "fast-disk",
    snapshotClass: "disk-snapshots",
    runtimeClass: "sandbox-vm",
    scheduling: {
      nodeSelector: { "example.com/pool": "{name:sandbox_pool}" },
      tolerations: [{ key: "workload", value: "sandboxes", effect: "NoSchedule" }],
    },
    egressLabel: "example.com/egress",
    reservedNames: ["legacy-app"],
    deployFolder: "stacks/example/k8s",
    images: { golden: `registry.example.net/workspace@sha256:${"a".repeat(64)}` },
    buildTimeoutSeconds: 7200,
    gatewayGitHosts: ["git.example.net", "github.com"],
    gatewayOrgsSetUpByHand: ["github.com/by-hand-org"],
    gatewayLoginsClawOrg: TEST_CLAW_ORG,
    gitGatewayCa: { configMap: "git-gateway-ca", key: "ca.crt" },
    services: {
      gitGateway: { address: "{name:git_gateway}", port: 443 },
      proxy: { address: "192.0.2.12" },
    },
  },
};

const parsed = parseSandboxEnvironmentPlatform(TEST_PLATFORM_FILE);
if (!parsed.lists || !parsed.cluster) throw new Error(`test platform is invalid: ${[...parsed.listProblems, ...parsed.clusterProblems].join("; ")}`);
export const TEST_LISTS: SandboxEnvironmentLists = parsed.lists;
/** As TEST_CLAW_ORG has it. */
export const TEST_CLUSTER: OrgCluster = clusterFor(parsed.cluster, TEST_CLAW_ORG);

/** TEST ONLY: text in the shape of a git org token's box (isOrgTokenBox), another one for each `what`. It holds nothing and opens with no key. */
export function testOrgTokenBox(what: string): string {
  const part = (bytes: number): string => Buffer.alloc(bytes, `TEST ONLY ${what} `).toString("base64url");
  return `v2.1.${part(384)}.${part(12)}.${part(60)}`;
}

/**
 * What GitHub says, in these tests, of testSettings' github.com repository: public, so its builder clones it. The other
 * one is on a Bitbucket server, so it stays off the disk.
 */
export const TEST_VISIBILITY: RepoVisibility = new Map([["github.com/acme-org/shared-lib", "public"]]);

export function testSettings(overrides: Partial<EnvironmentSettings> = {}): EnvironmentSettings {
  return {
    name: "acme-web",
    displayName: "Acme web",
    description: "The Acme web app and its shared library.",
    workspaceId: "ws_1",
    repos: [
      { url: "ssh://git@ssh.git.example.net/acme/web.git", branch: "main", access: "rw" },
      { url: "https://github.com/acme-org/shared-lib.git", branch: "release/1.x", folder: "shared", access: "r" },
    ],
    steps: [{ type: "run", label: "migrate", cmd: "npm run migrate" }],
    ports: { web: 3000, api: 4000 },
    image: "golden",
    prebuildDisk: true,
    diskSize: "60Gi",
    resources: "standard",
    warmCount: 1,
    env: [{ name: "APP_MODE", value: "development" }],
    network: "package-sites",
    ...overrides,
  };
}

/** testSettings with no pre-built disk: no prebuildDisk, no disk size, no extra build commands. */
export function noDiskSettings(overrides: Partial<EnvironmentSettings> = {}): EnvironmentSettings {
  const { prebuildDisk: _choice, diskSize: _size, extraBuildCommands: _commands, ...rest } = testSettings();
  return { ...rest, ...overrides };
}
