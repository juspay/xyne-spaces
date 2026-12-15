import { createPublicKey, generateKeyPairSync } from "node:crypto";
import type { GitScopeSigningKey } from "../git-scope-signing.js";
import { signEnvironmentBuildNote } from "./build-note.js";
import { parseSandboxEnvironmentPlatform, type SandboxEnvironmentCluster, type SandboxEnvironmentLists } from "./platform.js";
import { environmentNames, resolveRepos, type EnvironmentSettings } from "./settings.js";

/** A complete platform file for tests. Every address is from a documentation range and every name is made up. */
export const TEST_PLATFORM_FILE = {
  lists: {
    images: { golden: { label: "Workspace" } },
    diskSizes: ["60Gi"],
    resourceSizes: {
      standard: {
        label: "Standard",
        sandbox: { requests: { cpu: "1", memory: "2Gi" }, limits: { cpu: "6", memory: "16Gi" } },
        builder: { requests: { cpu: "4", memory: "10Gi" }, limits: { cpu: "8", memory: "20Gi" } },
      },
    },
    warmCount: { min: 0, max: 2 },
    packageManagerDomains: ["pypi.org", "rubygems.org"],
    refusedInternetHosts: ["github.com", "git.example.net"],
  },
  cluster: {
    namespace: "sandboxes",
    storageClass: "fast-disk",
    snapshotClass: "disk-snapshots",
    nodePool: "sandbox-pool",
    runtimeClass: "sandboxed",
    reservedNames: ["legacy-app"],
    deployFolder: "claw-deployments/kata-infra",
    images: { golden: `registry.example.net/workspace@sha256:${"a".repeat(64)}` },
    buildTimeoutSeconds: 7200,
    gatewayGitHosts: ["git.example.net", "github.com"],
    buildNoteDays: 90,
    gitGatewayConfigMap: "sandbox-git-gateway",
    services: {
      gitGateway: { hostnames: ["git-gateway.gateway.svc.cluster.local"], address: "192.0.2.10", port: 8080 },
      npmMirror: { hostnames: ["npm-mirror.sandboxes.svc.cluster.local"], address: "192.0.2.11", port: 4873 },
      proxy: { hostnames: ["egress-proxy.sandboxes.svc.cluster.local"], address: "192.0.2.12", podLabels: { app: "egress-proxy" } },
    },
    proxyPorts: { from: 3200, to: 3209 },
  },
};

const parsed = parseSandboxEnvironmentPlatform(TEST_PLATFORM_FILE);
if (!parsed.lists || !parsed.cluster) throw new Error(`test platform is invalid: ${[...parsed.listProblems, ...parsed.clusterProblems].join("; ")}`);
export const TEST_LISTS: SandboxEnvironmentLists = parsed.lists;
export const TEST_CLUSTER: SandboxEnvironmentCluster = parsed.cluster;

export function testSettings(overrides: Partial<EnvironmentSettings> = {}): EnvironmentSettings {
  return {
    name: "acme-web",
    displayName: "Acme web",
    description: "The Acme web app and its shared library.",
    workspaceId: "ws_1",
    repos: [
      { url: "ssh://git@ssh.git.example.net/acme/web.git", branch: "main" },
      { url: "https://github.com/acme-org/shared-lib.git", branch: "release/1.x", folder: "shared" },
    ],
    steps: [{ type: "run", label: "migrate", cmd: "npm run migrate" }],
    ports: { web: 3000, api: 4000 },
    image: "golden",
    diskSize: "60Gi",
    resources: "standard",
    warmCount: 1,
    env: [{ name: "APP_MODE", value: "development" }],
    internet: { packageManagers: true, domains: ["packages.example.com"] },
    ...overrides,
  };
}

/** TEST ONLY: a signing key made when the tests run, never stored. Stands in for claw-auth's git-scope key. */
export const TEST_NOTE_KEY: GitScopeSigningKey = (() => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), kid: "test-only-note-key" };
})();
/** The public half, as a gateway would hold it. */
export const TEST_NOTE_PUBLIC_KEYS: Record<string, string> = {
  [TEST_NOTE_KEY.kid]: createPublicKey(TEST_NOTE_KEY.privateKeyPem).export({ type: "spki", format: "pem" }).toString(),
};
export const TEST_NOTE_NOW = 1_790_000_000;

const notes = new Map<string, string>();
/**
 * The build note for these settings, as approval signs it (fixed time, test key). The same settings
 * give the same note, so a set can be generated twice with the same bytes. `change` signs another one.
 */
export function testBuildNote(
  settings: EnvironmentSettings,
  change: Partial<{ job: string; namespace: string; environment: string; repos: string[]; days: number }> = {},
): string {
  const input = {
    environment: settings.name,
    job: environmentNames(settings.name).builder,
    namespace: TEST_CLUSTER.namespace,
    repos: resolveRepos(settings).map((repo) => repo.scopeRepo),
    days: TEST_CLUSTER.buildNoteDays,
    ...change,
  };
  const key = JSON.stringify(input);
  if (!notes.has(key)) notes.set(key, signEnvironmentBuildNote({ ...input, now: TEST_NOTE_NOW, key: TEST_NOTE_KEY }));
  return notes.get(key)!;
}
