import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { parseAllDocuments, stringify } from "yaml";
import type { SandboxEnvironmentCluster, SandboxEnvironmentLists } from "./platform.js";
import { WORKSPACE_SERVER_PORT, allowedDomains, environmentNames, resolveRepos, type EnvironmentSettings } from "./settings.js";

/**
 * Settings in, deploy files out. Nothing here talks to a cluster, a git host
 * or any other service: the result is text a person reads, adds to the deploy
 * folder and applies by hand.
 *
 * How a file is built:
 *  - Each one is a fixed structure, written out by the YAML library. What a
 *    person typed can fill a value; it can never add a field or a second
 *    object (every file is read back and compared before it is returned).
 *  - The scripts are fixed text. What a person typed reaches them only as the
 *    value of a variable, never as part of the script.
 *  - Same settings, same bytes. The set carries one fingerprint of everything
 *    it was made from, written into every file.
 */

export const GENERATOR_VERSION = 1;
/** On every generated object and pod: the per-environment network add-on selects on it. */
export const ENVIRONMENT_LABEL = "xyne.ai/generated-environment";
/** On a generated builder's pod: the fixed builder network rule selects on it. */
export const BUILDER_LABEL = "xyne.ai/generated-builder";
export const FINGERPRINT_ANNOTATION = "xyne.ai/settings-fingerprint";
export const REQUEST_ANNOTATION = "xyne.ai/environment-request";
/** The snapshot's number. Written once: the snapshot file and the template take it from here. */
export const SNAPSHOT_NUMBER = 1;

const WORKSPACE_DIR = "/home/nixuser/workspace";
const GIT_KEYS_DIR = "/tmp/git-keys";

export interface GeneratedFile {
  /** Path inside the deploy folder, e.g. "acme-web/05-sandbox-template-acme-web.yaml". */
  path: string;
  content: string;
  sha256: string;
}

export interface GeneratedSet {
  fingerprint: string;
  generatorVersion: number;
  files: GeneratedFile[];
}

export interface GenerateInput {
  settings: EnvironmentSettings;
  lists: SandboxEnvironmentLists;
  cluster: SandboxEnvironmentCluster;
  requestId: string;
  /** This environment's own port on the proxy; null when it has no internet. */
  proxyPort: number | null;
}

/** Thrown when a set cannot be generated; each problem is a line a person can act on. */
export class GenerationRefused extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("; "));
    this.name = "GenerationRefused";
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

/** One value for everything a set is made from: the settings, the platform values and the generator's own version. */
export function settingsFingerprint(input: Omit<GenerateInput, "requestId">): string {
  return sha256(
    JSON.stringify(
      canonical({ v: GENERATOR_VERSION, settings: input.settings, proxyPort: input.proxyPort, lists: input.lists, cluster: input.cluster }),
    ),
  );
}

// ── fixed script text ────────────────────────────────────────────────────────
// No value a person typed is ever put into these. The repository list, the
// folder names and the extra build commands arrive as variables.

/**
 * Runs first, alone, and is the only place the git key is mounted. Its home is
 * a memory folder that is gone when it ends, so no key and no ssh setting is
 * ever written to the disk. Host keys come from the platform; a host whose key
 * it was not given is refused, never accepted on first sight.
 */
const CLONE_SCRIPT = `set -euo pipefail
export HOME=/tmp/clone-home
WORKSPACE=${WORKSPACE_DIR}
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
printf '%s\\n' "\${KNOWN_HOSTS:-}" > "$HOME/.ssh/known_hosts"
for extra in ${GIT_KEYS_DIR}/*/known_hosts; do
  if [ -r "$extra" ]; then cat "$extra" >> "$HOME/.ssh/known_hosts"; fi
done
# Git never runs inside a folder an earlier build wrote to: that folder's own hooks and settings would run
# while the key is readable. Every listed folder is removed and cloned again, from a folder the disk cannot reach.
cd "$HOME"
while IFS='|' read -r folder branch url keydir; do
  if [ -z "$folder" ]; then continue; fi
  case "$folder" in .|..|*/*) echo "FATAL: $folder is not a folder name"; exit 1 ;; esac
  install -m 0600 "${GIT_KEYS_DIR}/$keydir/private_key" "$HOME/.ssh/key-$keydir"
  export GIT_SSH_COMMAND="ssh -F /dev/null -i $HOME/.ssh/key-$keydir -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$HOME/.ssh/known_hosts"
  rm -rf -- "$WORKSPACE/$folder"
  echo "== $folder: cloning $branch =="
  git clone --depth=1 --template= -b "$branch" -- "$url" "$WORKSPACE/$folder"
  echo "   $folder is at $(git --git-dir="$WORKSPACE/$folder/.git" rev-parse --short HEAD)"
done <<REPOS
$BUILD_REPOS
REPOS
rm -rf "$HOME/.ssh"
echo "== clone finished =="
`;

/**
 * Runs after the clone, with no git key. A step that fails stops the build, so
 * a broken disk is never snapshotted. Before and after its work it checks that
 * the disk holds the profile's folders and nothing else.
 */
const BUILD_SCRIPT = `set -euo pipefail
set +f
export USER=nixuser
export HOME=/home/nixuser
WORKSPACE=${WORKSPACE_DIR}
if [ -r "$HOME/.nix-profile/etc/profile.d/nix.sh" ]; then . "$HOME/.nix-profile/etc/profile.d/nix.sh"; fi
cd "$WORKSPACE"

only_listed_folders() {
  for entry in "$WORKSPACE"/*; do
    if [ ! -e "$entry" ] && [ ! -L "$entry" ]; then continue; fi
    name="\${entry##*/}"
    if [ "$name" = "lost+found" ]; then continue; fi
    case " $BUILD_FOLDERS " in
      *" $name "*) ;;
      *) echo "FATAL: $name is on this disk and is not on the profile's list"; exit 1 ;;
    esac
  done
  for name in $BUILD_FOLDERS; do
    if [ ! -d "$WORKSPACE/$name/.git" ]; then echo "FATAL: $name was not cloned"; exit 1; fi
  done
  for entry in "$WORKSPACE"/.[!.]* "$WORKSPACE"/..?*; do
    if [ ! -e "$entry" ] && [ ! -L "$entry" ]; then continue; fi
    if [ "\${entry##*/}" = ".git" ] || [ -e "$entry/.git" ]; then echo "FATAL: \${entry##*/} is a hidden repository on this disk"; exit 1; fi
  done
  if [ -e "$WORKSPACE/.ssh" ]; then echo "FATAL: an .ssh folder is on this disk"; exit 1; fi
  if find "$WORKSPACE" -maxdepth 2 \\( -name id_rsa -o -name id_dsa -o -name id_ecdsa -o -name id_ed25519 -o -name private_key \\) -print -quit | grep -q .; then
    echo "FATAL: a key file is on this disk"; exit 1
  fi
}

install_repo() {
  cd "$WORKSPACE/$1"
  if [ -f pnpm-lock.yaml ]; then
    if command -v pnpm >/dev/null 2>&1; then pnpm install --frozen-lockfile; else echo "SKIP $1: pnpm-lock.yaml found, pnpm is not in this image"; fi
  elif [ -f yarn.lock ]; then
    if command -v yarn >/dev/null 2>&1; then yarn install --frozen-lockfile; else echo "SKIP $1: yarn.lock found, yarn is not in this image"; fi
  elif [ -f package-lock.json ]; then
    if command -v npm >/dev/null 2>&1; then npm ci --no-audit --no-fund; else echo "SKIP $1: package-lock.json found, npm is not in this image"; fi
  fi
  if [ -f Gemfile.lock ]; then
    if command -v bundle >/dev/null 2>&1; then bundle install --jobs=4 --retry=2; else echo "SKIP $1: Gemfile.lock found, bundler is not in this image"; fi
  fi
  if [ -f Cargo.lock ]; then
    if command -v cargo >/dev/null 2>&1; then cargo fetch --locked; else echo "SKIP $1: Cargo.lock found, cargo is not in this image"; fi
  fi
  cd "$WORKSPACE"
}

echo "== only the profile's folders are on this disk =="
only_listed_folders
for name in $BUILD_FOLDERS; do
  echo "== install: $name =="
  install_repo "$name"
done
if [ -n "\${EXTRA_BUILD_COMMANDS:-}" ]; then
  echo "== extra build commands =="
  cd "$WORKSPACE/$BUILD_MAIN_FOLDER"
  bash -euo pipefail -c "$EXTRA_BUILD_COMMANDS"
  cd "$WORKSPACE"
fi
echo "== only the profile's folders are on this disk =="
only_listed_folders
sync
echo "== build finished =="
`;

/**
 * Sourced by the image's entrypoint at every start. Fixed text: a request's
 * boot steps are in its profile and are run by the runtime after the claim,
 * as for every other environment, so they are not repeated here.
 */
const BOOT_SCRIPT = `#!/bin/bash
set +e
WORKSPACE_DIR="${WORKSPACE_DIR}"
prebake_log "\${WORKSPACE_TEMPLATE:-sandbox} prebake start"
git config --global --add safe.directory '*' 2>/dev/null || true
# git: through git-gateway, no key in this sandbox. The gateway serves a
# sandbox only once the runtime has claimed it, so nothing is fetched here.
mkdir -p "$WORKSPACE_DIR/.cache/nix" "$WORKSPACE_DIR/.config/nix"
[ -L "$HOME/.cache/nix"  ] || { rm -rf "$HOME/.cache/nix";  ln -s "$WORKSPACE_DIR/.cache/nix"  "$HOME/.cache/nix"; }
[ -L "$HOME/.config/nix" ] || { rm -rf "$HOME/.config/nix"; ln -s "$WORKSPACE_DIR/.config/nix" "$HOME/.config/nix"; }
prebake_log "\${WORKSPACE_TEMPLATE:-sandbox} prebake done"
touch /tmp/prebake-done
run_prebake() { :; }
`;

/** nix checks every package's signature and takes no setting from a repository's flake. */
const NIX_CONFIG = `experimental-features = nix-command flakes
require-sigs = true
substituters = https://cache.nixos.org
accept-flake-config = false
`;

// ── fixed structure ──────────────────────────────────────────────────────────

const TOLERATIONS = [
  { key: "workload", value: "xyne-claw", effect: "NoSchedule" },
  { key: "sandbox.gke.io/runtime", value: "gvisor", effect: "NoSchedule" },
];

const CONTAINER_SECURITY = {
  runAsNonRoot: true,
  runAsUser: 1000,
  runAsGroup: 1000,
  privileged: false,
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  seccompProfile: { type: "RuntimeDefault" },
};

type EnvVar = { name: string; value: string };

function header(input: GenerateInput, fingerprint: string): string {
  return [
    `# Generated by claw-auth for sandbox environment "${input.settings.name}" (request ${input.requestId}).`,
    `# Settings fingerprint: ${fingerprint}`,
    "# Do not edit. A changed file no longer matches the copy saved with the approved request.",
    "",
  ].join("\n");
}

/**
 * Kubernetes rewrites a variable's value before the container sees it: "$$" becomes "$" and "$(NAME)" is filled in.
 * This writes a value so that the container gets it exactly as it was typed and reviewed.
 */
export const literalEnvValue = (value: string): string => value.replace(/\$(?=[$(])/g, "$$$$");

/** Writes one object as one YAML document, then reads it back: the text must hold that object and nothing else. */
function yamlFile(head: string, doc: Record<string, unknown>): string {
  // kubectl reads YAML the 1.1 way, where a bare no, on, y or 1_000 is not text. Writing by the 1.1 rules puts such words in quotes.
  const body = stringify(doc, { lineWidth: 0, version: "1.1" });
  for (const version of ["1.1", "1.2"] as const) {
    const back = parseAllDocuments(body, { version });
    if (back.length !== 1 || back[0]!.errors.length > 0 || !isDeepStrictEqual(back[0]!.toJS(), doc)) {
      throw new GenerationRefused([`a generated ${String(doc["kind"])} did not read back as written`]);
    }
  }
  return head + body;
}

/** The whole set for one environment. Throws GenerationRefused when the platform cannot serve these settings. */
export function generateEnvironmentFiles(input: GenerateInput): GeneratedSet {
  const { settings, lists, cluster, requestId, proxyPort } = input;
  const env = settings.name;
  const names = environmentNames(env);
  const repos = resolveRepos(settings);
  const size = lists.resourceSizes[settings.resources];
  const image = cluster.images[settings.image];
  const domains = allowedDomains(settings, lists);
  const internet = domains.length > 0;

  const problems: string[] = [];
  if (!size) problems.push("resources: not on the list of CPU and memory sizes");
  if (!image) problems.push("image: not on the list of base images");
  if (!lists.diskSizes.includes(settings.diskSize)) problems.push("diskSize: not on the list of disk sizes");
  for (const repo of repos) {
    if (!Object.hasOwn(cluster.gitHosts, repo.host)) problems.push(`repos: no git key is on record for ${repo.host}, so a builder cannot clone from it`);
  }
  if (internet && proxyPort === null) problems.push("internet: this environment has a site list but no proxy port");
  if (proxyPort !== null && (proxyPort < cluster.proxyPorts.from || proxyPort > cluster.proxyPorts.to)) {
    problems.push("internet: the proxy port is outside the platform's range");
  }
  if (problems.length > 0 || !size || !image) throw new GenerationRefused([...new Set(problems)]);

  const fingerprint = settingsFingerprint(input);
  const head = header(input, fingerprint);
  const snapshot = `${names.snapshotPrefix}-v${SNAPSHOT_NUMBER}`;
  const { gitGateway, npmMirror, proxy } = cluster.services;

  const meta = (name: string, component: string) => ({
    name,
    namespace: cluster.namespace,
    labels: {
      "app.kubernetes.io/name": env,
      "app.kubernetes.io/component": component,
      "app.kubernetes.io/managed-by": "claw-auth",
      [ENVIRONMENT_LABEL]: env,
    },
    annotations: { [FINGERPRINT_ANNOTATION]: fingerprint, [REQUEST_ANNOTATION]: requestId },
  });

  // A sandbox has no DNS. The services it may reach get fixed addresses in its hosts file;
  // the proxy looks up outside names. The one "nameserver" is the pod itself: Kubernetes
  // wants one written down, and nothing answers there.
  const noDns = {
    dnsPolicy: "None",
    dnsConfig: { nameservers: ["127.0.0.1"], options: [{ name: "timeout", value: "1" }, { name: "attempts", value: "1" }] },
    hostAliases: [
      { ip: "127.0.0.1", hostnames: ["localhost", "postgres", "redis"] },
      { ip: gitGateway.address, hostnames: gitGateway.hostnames },
      { ip: npmMirror.address, hostnames: npmMirror.hostnames },
      ...(internet ? [{ ip: proxy.address, hostnames: proxy.hostnames }] : []),
    ],
  };

  const scheduling = {
    runtimeClassName: cluster.runtimeClass,
    tolerations: TOLERATIONS,
    affinity: {
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: {
          nodeSelectorTerms: [
            {
              matchExpressions: [
                { key: "cloud.google.com/gke-nodepool", operator: "In", values: [cluster.nodePool] },
                { key: "sandbox.gke.io/runtime", operator: "In", values: ["gvisor"] },
              ],
            },
          ],
        },
      },
    },
  };

  const proxyUrl = internet ? `http://${proxy.hostnames[0]}:${proxyPort}` : null;
  const noProxy = ["localhost", "127.0.0.1", ...gitGateway.hostnames, ...npmMirror.hostnames].join(",");
  // Written AFTER a person's variables: in a pod the later one wins, so none of these can be replaced.
  const platformEnv: EnvVar[] = [
    { name: "TERM", value: "xterm" },
    { name: "LANG", value: "C.UTF-8" },
    { name: "LC_ALL", value: "C.UTF-8" },
    { name: "NPM_CONFIG_REGISTRY", value: `http://${npmMirror.hostnames[0]}:${npmMirror.port}/` },
    { name: "NPM_CONFIG_AUDIT", value: "false" },
    { name: "NPM_CONFIG_FUND", value: "false" },
    { name: "NPM_CONFIG_UPDATE_NOTIFIER", value: "false" },
    { name: "CARGO_HOME", value: `${WORKSPACE_DIR}/.cargo` },
    { name: "BUNDLE_PATH", value: `${WORKSPACE_DIR}/.bundle/gems` },
    { name: "BUNDLE_USER_HOME", value: `${WORKSPACE_DIR}/.bundle` },
    { name: "NIX_CONFIG", value: NIX_CONFIG },
    ...(proxyUrl
      ? [
          { name: "HTTP_PROXY", value: proxyUrl },
          { name: "HTTPS_PROXY", value: proxyUrl },
          { name: "NO_PROXY", value: noProxy },
          { name: "http_proxy", value: proxyUrl },
          { name: "https_proxy", value: proxyUrl },
          { name: "no_proxy", value: noProxy },
        ]
      : []),
  ];
  const userEnv: EnvVar[] = settings.env.map((variable) => ({ name: variable.name, value: literalEnvValue(variable.value) }));

  const podAnnotations = { "sidecar.istio.io/inject": "false" };

  // 1 · the golden disk: one per environment, empty at the start
  const disk = {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: meta(names.disk, "golden-pvc"),
    spec: {
      accessModes: ["ReadWriteOnce"],
      storageClassName: cluster.storageClass,
      resources: { requests: { storage: settings.diskSize } },
    },
  };

  // 2 · the builder: clone (with the git key), then install and build (without it)
  const hosts = [...new Set(repos.map((repo) => repo.host))].sort();
  const keyDir = (host: string) => `k${hosts.indexOf(host)}`;
  const knownHosts = hosts.flatMap((host) => cluster.gitHosts[host]!.knownHosts ?? []);
  const buildRepos = repos
    .map((repo) => {
      const git = cluster.gitHosts[repo.host]!;
      return [repo.folder, repo.branch, `ssh://${git.sshUser}@${git.sshHost}/${repo.path}.git`, keyDir(repo.host)].join("|");
    })
    .join("\n");
  const workspaceMount = { name: "workspace", mountPath: WORKSPACE_DIR };
  const builder = {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: meta(names.builder, "golden-builder"),
    spec: {
      ttlSecondsAfterFinished: 3600,
      backoffLimit: 2,
      activeDeadlineSeconds: cluster.buildTimeoutSeconds,
      template: {
        metadata: { labels: { [ENVIRONMENT_LABEL]: env, [BUILDER_LABEL]: "true" }, annotations: podAnnotations },
        spec: {
          restartPolicy: "Never",
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          securityContext: { fsGroup: 1000 },
          ...noDns,
          // the builder alone is told where the git hosts are; a sandbox reaches git through the gateway only
          hostAliases: [...noDns.hostAliases, ...hosts.map((host) => ({ ip: cluster.gitHosts[host]!.address, hostnames: [cluster.gitHosts[host]!.sshHost] }))],
          ...scheduling,
          volumes: [
            { name: "workspace", persistentVolumeClaim: { claimName: names.disk } },
            { name: "clone-home", emptyDir: { medium: "Memory", sizeLimit: "16Mi" } },
            ...hosts.map((host) => {
              const git = cluster.gitHosts[host]!;
              return {
                name: `git-key-${keyDir(host)}`,
                secret: {
                  secretName: git.secretName,
                  defaultMode: 0o400,
                  items: [
                    { key: git.privateKeyItem, path: "private_key" },
                    ...(git.knownHostsItem ? [{ key: git.knownHostsItem, path: "known_hosts" }] : []),
                  ],
                },
              };
            }),
          ],
          initContainers: [
            {
              name: "clone",
              image,
              imagePullPolicy: "IfNotPresent",
              command: ["bash", "-c", CLONE_SCRIPT],
              env: [
                { name: "BUILD_REPOS", value: literalEnvValue(buildRepos) },
                { name: "KNOWN_HOSTS", value: knownHosts.join("\n") },
              ],
              resources: { requests: { cpu: "500m", memory: "512Mi" }, limits: { cpu: "2", memory: "2Gi" } },
              securityContext: CONTAINER_SECURITY,
              volumeMounts: [
                workspaceMount,
                { name: "clone-home", mountPath: "/tmp/clone-home" },
                ...hosts.map((host) => ({ name: `git-key-${keyDir(host)}`, mountPath: `${GIT_KEYS_DIR}/${keyDir(host)}`, readOnly: true })),
              ],
            },
          ],
          containers: [
            {
              name: "build",
              image,
              imagePullPolicy: "IfNotPresent",
              command: ["bash", "-c", BUILD_SCRIPT],
              env: [
                ...userEnv,
                ...platformEnv,
                { name: "BUILD_FOLDERS", value: repos.map((repo) => repo.folder).join(" ") },
                { name: "BUILD_MAIN_FOLDER", value: repos[0]!.folder },
                ...(settings.extraBuildCommands?.trim() ? [{ name: "EXTRA_BUILD_COMMANDS", value: literalEnvValue(settings.extraBuildCommands) }] : []),
              ],
              resources: size.builder,
              securityContext: CONTAINER_SECURITY,
              volumeMounts: [workspaceMount],
            },
          ],
        },
      },
    },
  };

  // 3 · the snapshot of that disk
  const snapshotDoc = {
    apiVersion: "snapshot.storage.k8s.io/v1",
    kind: "VolumeSnapshot",
    metadata: meta(snapshot, "golden-snapshot"),
    spec: { volumeSnapshotClassName: cluster.snapshotClass, source: { persistentVolumeClaimName: names.disk } },
  };

  // 4 · the boot script the image runs at every start
  const bootSteps = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: meta(names.bootSteps, "boot-steps"),
    data: { "prebake.sh": BOOT_SCRIPT },
  };

  // 5 · the template: no Secret, no cluster token, not root, only the named ports
  const ports = [WORKSPACE_SERVER_PORT, ...Object.values(settings.ports).sort((a, b) => a - b)];
  const template = {
    apiVersion: "extensions.agents.x-k8s.io/v1alpha1",
    kind: "SandboxTemplate",
    metadata: meta(names.template, "sandbox-template"),
    spec: {
      networkPolicyManagement: "Unmanaged",
      podTemplate: {
        metadata: { labels: { [ENVIRONMENT_LABEL]: env }, annotations: podAnnotations },
        spec: {
          enableServiceLinks: false,
          automountServiceAccountToken: false,
          securityContext: { fsGroup: 1000 },
          ...noDns,
          ...scheduling,
          volumes: [
            { name: "prebake", configMap: { name: names.bootSteps, defaultMode: 0o555, items: [{ key: "prebake.sh", path: "prebake.sh" }] } },
          ],
          containers: [
            {
              name: "workspace",
              image,
              imagePullPolicy: "IfNotPresent",
              envFrom: [{ configMapRef: { name: cluster.gitGatewayConfigMap } }],
              env: [...userEnv, { name: "WORKSPACE_TEMPLATE", value: env }, ...platformEnv],
              ports: ports.map((containerPort) => ({ containerPort })),
              readinessProbe: {
                tcpSocket: { port: WORKSPACE_SERVER_PORT },
                initialDelaySeconds: 30,
                periodSeconds: 5,
                failureThreshold: 6,
                timeoutSeconds: 3,
                successThreshold: 1,
              },
              resources: size.sandbox,
              securityContext: CONTAINER_SECURITY,
              volumeMounts: [
                { name: "prebake", mountPath: "/etc/sandbox", readOnly: true },
                { name: "workspace", mountPath: WORKSPACE_DIR },
              ],
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: "workspace" },
          spec: {
            accessModes: ["ReadWriteOnce"],
            storageClassName: cluster.storageClass,
            resources: { requests: { storage: settings.diskSize } },
            dataSource: { apiGroup: "snapshot.storage.k8s.io", kind: "VolumeSnapshot", name: snapshot },
          },
        },
      ],
    },
  };

  // 6 · the warm pool
  const warmPool = {
    apiVersion: "extensions.agents.x-k8s.io/v1alpha1",
    kind: "SandboxWarmPool",
    metadata: meta(names.warmPool, "warmpool"),
    spec: { replicas: settings.warmCount, sandboxTemplateRef: { name: names.template } },
  };

  // 7 · the network add-on: these pods may reach the proxy on this environment's port. Nothing a person typed is in it.
  const networkAddOn = internet
    ? {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata: meta(names.networkAddOn, "egress-proxy-door"),
        spec: {
          podSelector: { matchLabels: { [ENVIRONMENT_LABEL]: env } },
          policyTypes: ["Egress"],
          egress: [{ to: [{ podSelector: { matchLabels: proxy.podLabels } }], ports: [{ port: proxyPort, protocol: "TCP" }] }],
        },
      }
    : null;

  // 8 · the proxy's list for that port: site names only
  const proxyList = internet
    ? {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: meta(names.proxyList, "egress-proxy-list"),
        data: { port: String(proxyPort), "allow_hosts.txt": `${domains.join("\n")}\n` },
      }
    : null;

  const folder = `${cluster.deployFolder}/${env}`;
  const builderFile = `02-${env}-golden-builder-job.yaml`;
  const folders = repos.map((repo) => `'${repo.folder}'`);
  const smoke = [
    "# File checks only: nothing on the disk is run. The test pod needs no Secret and can mount the disk read-only.",
    "set -e",
    "cd /w",
    `for r in ${folders.join(" ")}; do`,
    '  test -d "$r/.git" || { echo "MISSING repo $r"; exit 1; }',
    "done",
    "for entry in *; do",
    '  [ -e "$entry" ] || continue',
    '  case "$entry" in',
    `    ${[...folders, "'lost+found'"].join("|")}) ;;`,
    '    *) echo "$entry is on the snapshot but not on the profile\'s list"; exit 1 ;;',
    "  esac",
    "done",
    'echo "smoke OK"',
    "",
  ].join("\n");

  const order = [
    ...(internet ? [`07-${env}-egress-proxy-networkpolicy.yaml`, `08-${env}-egress-proxy-list-cm.yaml`] : []),
    `01-${env}-golden-pvc.yaml`,
    `${builderFile}   (wait until the Job has finished)`,
    `03-${env}-golden-snapshot.yaml`,
    `04-prebake-${env}-cm.yaml`,
    `05-sandbox-template-${env}.yaml`,
    `06-${env}-warmpool.yaml`,
  ];
  const notes = [
    `# Sandbox environment "${env}"`,
    "",
    `Request ${requestId}. Settings fingerprint ${fingerprint}.`,
    "",
    `These files go in \`${folder}/\` of the deploy repo. Nothing applies them for you.`,
    "",
    "## Apply by hand, in this order",
    "",
    "Once per cluster, before the first generated environment: `generated-environments/00-fixed-networkpolicy.yaml`.",
    "It is the rule every generated sandbox and builder runs under; a builder that no rule covers can connect anywhere.",
    "",
    ...order.map((file, index) => `${index + 1}. ${file}`),
    "",
    internet
      ? "Until the network add-on is applied the environment has no internet; git and npm still work."
      : "This environment has no internet: it has no network add-on and no site list. git and npm still work.",
    "",
    "## Lines to add by hand",
    "",
    "The nightly rebuild list (`targets` of the nightly job's ConfigMap):",
    "",
    "```",
    `${env}|${folder}/${builderFile}|${names.builder}|${names.disk}|snap:${names.template}:${names.snapshotPrefix}`,
    "```",
    "",
    `The nightly test for this environment is \`smoke-${env}.sh\` in this folder; add it to the nightly job's test scripts under that name.`,
    ...(internet
      ? ["", "The proxy's port list (one port and one site list per environment):", "", "```", `${proxyPort} ${names.proxyList}`, "```"]
      : []),
    "",
  ].join("\n");

  const yaml: Array<[string, Record<string, unknown> | null]> = [
    [`01-${env}-golden-pvc.yaml`, disk],
    [builderFile, builder],
    [`03-${env}-golden-snapshot.yaml`, snapshotDoc],
    [`04-prebake-${env}-cm.yaml`, bootSteps],
    [`05-sandbox-template-${env}.yaml`, template],
    [`06-${env}-warmpool.yaml`, warmPool],
    [`07-${env}-egress-proxy-networkpolicy.yaml`, networkAddOn],
    [`08-${env}-egress-proxy-list-cm.yaml`, proxyList],
  ];
  const texts: Array<[string, string]> = [
    [`00-${env}-apply-notes.md`, notes],
    ...yaml.flatMap(([file, doc]): Array<[string, string]> => (doc ? [[file, yamlFile(head, doc)]] : [])),
    [`smoke-${env}.sh`, smoke],
  ];
  return {
    fingerprint,
    generatorVersion: GENERATOR_VERSION,
    files: texts.map(([file, content]) => ({ path: `${env}/${file}`, content, sha256: sha256(content) })),
  };
}

/** The files of a set that are Kubernetes objects, read back from their text. */
export function generatedObjects(set: Pick<GeneratedSet, "files">): Array<{ path: string; object: Record<string, unknown> }> {
  return set.files
    .filter((file) => file.path.endsWith(".yaml"))
    .flatMap((file) =>
      parseAllDocuments(file.content).map((doc) => ({ path: file.path, object: doc.toJS() as Record<string, unknown> })),
    );
}
