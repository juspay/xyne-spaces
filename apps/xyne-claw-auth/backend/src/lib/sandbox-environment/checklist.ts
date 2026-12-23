import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { gitScopeReposForProfile } from "xyne-claw-shared";
import { parseAllDocuments } from "yaml";
import { ENVIRONMENT_LABEL, FINGERPRINT_ANNOTATION, type GeneratedFile } from "./generate.js";
import { IMAGE_BY_DIGEST, IMAGE_FROM_DEPLOY_REPO, PLACEHOLDER_PATTERN, type OrgCluster, type SandboxEnvironmentLists } from "./platform.js";
import {
  SECRET_VALUE_PATTERNS,
  WORKSPACE_SERVER_PORT,
  environmentNames,
  isReservedEnvName,
  placeholderIn,
  prebuildsDisk,
  profileFromSettings,
  type EnvironmentSettings,
  type RepoVisibility,
} from "./settings.js";

/** The clone script's one git function, word for word (C5): the only place git is called, and the only address it calls. */
const CLONE_GIT_FUNCTION = `git_https() {
  git -c credential.helper= -c protocol.allow=never -c protocol.https.allow=always -c http.followRedirects=false -c "http.proxy=http://$BUILD_GIT_PROXY" -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"
}
`;
/** No system or user git config, and git never asks for a login (C5). */
const CLONE_GIT_VARIABLES = `export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
`;

/**
 * The security checklist for a generated set (C1 to C26), checked
 * on the TEXT of the files: each file is read back and looked at as whoever
 * applies it would see it. It knows nothing of how the generator builds a
 * file, only what a safe file looks like, so a later change to the generator
 * that breaks a rule is refused here.
 *
 * It runs for every preview and every approval. A set with one problem is not
 * shown as approvable and is never saved. There is no switch that turns a rule
 * off or only reports it.
 *
 * There is no C23 any more: it held the nightly test's script to file checks,
 * and a set no longer has one. The build script makes those checks itself,
 * after its last command, so a disk that fails them never gets a snapshot.
 *
 * Nor a C6 or a C16: they were about a set's own proxy ports and lists of
 * sites. A set has none now. Its pods may name one of the cluster's three
 * classes and that class's port, and nothing else (C3, C15, C22).
 *
 * Nor a C25: it was about the signed note a builder fetched through the git
 * gateway with. A builder has nothing to sign in with now: it clones the public
 * GitHub repositories of the request over HTTPS, with no login, and only those
 * (C1, C5). Every other repository is cloned by each sandbox when it starts.
 *
 * A request that pre-builds no disk (settings.ts prebuildsDisk) gets a set with
 * no builder, no disk and no snapshot: its rules for those are replaced by one,
 * that there are none, and its sandboxes mount no disk (C1, C3, C9).
 */

export interface ChecklistInput {
  files: readonly GeneratedFile[];
  fingerprint: string;
  settings: EnvironmentSettings;
  lists: SandboxEnvironmentLists;
  /** As the request's Claw org has them (clusterFor). */
  cluster: OrgCluster;
  /** What GitHub said of each github.com repository, asked with no login: only the public ones may be on the disk. */
  visibility: RepoVisibility;
}

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const obj = (value: unknown): Obj => (isObj(value) ? value : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(a, b);
const sameSet = (a: readonly string[], b: readonly string[]): boolean => same([...new Set(a)].sort(), [...new Set(b)].sort());

/** Every key of an object tree, with the value under it. */
function walk(value: unknown, visit: (key: string, value: unknown) => void): void {
  if (Array.isArray(value)) for (const entry of value) walk(entry, visit);
  else if (isObj(value)) {
    for (const [key, inner] of Object.entries(value)) {
      visit(key, inner);
      walk(inner, visit);
    }
  }
}

const SECRET_KEYS = new Set(["secret", "secretRef", "secretKeyRef", "secretName", "imagePullSecrets", "serviceAccountToken", "projected"]);
/**
 * Everything a generated pod and its containers may hold. A field that is not named here (a hook, another
 * probe, a host port, a priority) is refused, so a new kind of opening does not need a rule of its own first.
 */
const POD_FIELDS = new Set([
  "automountServiceAccountToken", "enableServiceLinks", "securityContext", "dnsPolicy", "dnsConfig", "hostAliases",
  "runtimeClassName", "nodeSelector", "tolerations", "volumes", "containers",
]);
const BUILDER_POD_FIELDS = new Set([...POD_FIELDS, "restartPolicy", "initContainers"]);
const CONTAINER_FIELDS = new Set(["name", "image", "imagePullPolicy", "env", "resources", "securityContext", "volumeMounts"]);
const BUILDER_CONTAINER_FIELDS = new Set([...CONTAINER_FIELDS, "command"]);
const SANDBOX_CONTAINER_FIELDS = new Set([...CONTAINER_FIELDS, "ports", "readinessProbe"]);
const SAFE_CONTAINER = {
  runAsNonRoot: true,
  runAsUser: 1000,
  runAsGroup: 1000,
  privileged: false,
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  seccompProfile: { type: "RuntimeDefault" },
};
const WORKSPACE_PATH = "/home/nixuser/workspace";
/**
 * The cluster's classes a generated pod may have: the value of its egress label, and that class's port on the
 * gatekeeper. Written out here again, not taken from the generator: ws as kata-workspace-template, git as
 * sbx-git-template, bake as the hand-written builder Job.
 */
const SANDBOX_CLASSES = {
  "package-sites": { egressClass: "ws", proxyPort: 3130, noProxy: "localhost,127.0.0.1,::1,.svc,.svc.cluster.local,.cluster.local," },
  none: { egressClass: "git", proxyPort: 3131, noProxy: "localhost,127.0.0.1,::1,.svc,.svc.cluster.local,.cluster.local,169.254.169.254," },
};
const BUILDER_CLASS = { egressClass: "bake", proxyPort: 3134, noProxy: "localhost,127.0.0.1,::1,.svc,.svc.cluster.local,.cluster.local,169.254.169.254" };

/**
 * The three fixed scripts, by the checksum of the text that was reviewed. A script that changes is refused until
 * somebody has read the new text against C1, C5, C9 and C24 and put its checksum here.
 */
const REVIEWED_SCRIPTS = {
  clone: "87e2a596a929e73ec58ada583d1882bcdac46b68c8955ead7a617d2675783095",
  build: "0d8d49dc8b5b4e1069804ceccdac8e54a433b7d0877756e82587f98c7bbc73fc",
  boot: "521c72d6dfd525d345f93abc0afa88dd2bea64de5eae9e641d349cc2a40dbd77",
};
const SWALLOWED_FAILURE = /\|\|\s*(?:true|:|echo)\b|\bset \+e\b/;
const FETCHES = /\bgit (?:clone|fetch|pull)\b|\bcurl\b|\bwget\b|(?<![.\w/-])ssh\s/;

export function checklistProblems(input: ChecklistInput): string[] {
  try {
    return [...new Set(check(input))];
  } catch (err) {
    return [`a generated file could not be checked (${err instanceof Error ? err.message : "unknown error"})`];
  }
}

function check({ files, fingerprint, settings, lists, cluster, visibility }: ChecklistInput): string[] {
  const problems: string[] = [];
  const fail = (rule: string, text: string): void => void problems.push(`${rule}: ${text}`);
  const env = settings.name;
  const names = environmentNames(env);
  const profile = profileFromSettings(settings);
  const { gitGateway, proxy } = cluster.services;
  const sandboxClass = SANDBOX_CLASSES[settings.network];
  const withDisk = prebuildsDisk(settings);
  const sum = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
  // the git hosts of the profile's repositories: each one the git gateway serves
  const gitHostsOf = [...new Set(gitScopeReposForProfile(profile).map((repo) => repo.slice(0, repo.indexOf("/"))))].sort();
  if (gitHostsOf.some((host) => !cluster.gatewayGitHosts.includes(host))) fail("C5", "a repository is on a git host the git gateway does not serve");

  // ── the files themselves ───────────────────────────────────────────────────
  const inUnit = (unit: string, file: string): string => `k8s/${unit}/${cluster.namespace}/${file}.yaml`;
  const expectedFiles = [
    "apply-notes.md",
    ...(withDisk
      ? [
          inUnit("bake", `PersistentVolumeClaim.${names.disk}`),
          inUnit("bake", `Job.${names.builder}`),
          inUnit("golden", `VolumeSnapshot.${names.snapshotPrefix}-v1`),
        ]
      : []),
    inUnit("golden", `ConfigMap.${names.bootSteps}`),
    inUnit("golden", `SandboxTemplate.${names.template}`),
    inUnit("golden", `SandboxWarmPool.${names.warmPool}`),
  ].map((file) => `${env}/${file}`);
  if (!same(files.map((file) => file.path).sort(), [...expectedFiles].sort())) {
    fail("C3", `the set must hold exactly these files and no other: ${expectedFiles.join(", ")}`);
  }
  const objects: Array<{ path: string; object: Obj }> = [];
  for (const file of files) {
    if (createHash("sha256").update(file.content, "utf8").digest("hex") !== file.sha256) fail("C20", `${file.path} does not match its own checksum`);
    if (/PRIVATE KEY/.test(file.content)) fail("C1", `${file.path} holds a private key`);
    if (!file.path.endsWith(".yaml")) continue;
    // kubectl reads YAML the 1.1 way, where a bare no, on or 1_000 is not text
    const docs = parseAllDocuments(file.content, { version: "1.1" });
    if (docs.length !== 1 || docs[0]!.errors.length > 0 || !isObj(docs[0]!.toJS())) {
      fail("C3", `${file.path} must hold exactly one object`);
      continue;
    }
    objects.push({ path: file.path, object: docs[0]!.toJS() as Obj });
  }
  const ofKind = (kind: string): Obj[] => objects.filter((entry) => entry.object["kind"] === kind).map((entry) => entry.object);
  const allowedKinds: Record<string, number> = {
    ...(withDisk ? { PersistentVolumeClaim: 1, Job: 1, VolumeSnapshot: 1 } : {}),
    SandboxTemplate: 1,
    SandboxWarmPool: 1,
    ConfigMap: 1,
  };
  for (const { path, object } of objects) {
    const kind = str(object["kind"]);
    if (!Object.hasOwn(allowedKinds, kind)) fail(kind === "Secret" ? "C1" : "C3", `${path} is a ${kind || "nameless object"}, which a generated set never holds`);
    const metadata = obj(object["metadata"]);
    // the file's name says what is in it, so whoever adds it can see what it replaces
    if (!path.endsWith(`/${kind}.${str(metadata["name"])}.yaml`)) fail("C3", `${path} does not hold the object its name says`);
    if (metadata["namespace"] !== cluster.namespace) fail("C8", `${path} is not in the fixed namespace`);
    if (obj(metadata["labels"])[ENVIRONMENT_LABEL] !== env) fail("C3", `${path} does not carry the environment label`);
    if (obj(metadata["annotations"])[FINGERPRINT_ANNOTATION] !== fingerprint) fail("C20", `${path} does not carry this set's fingerprint`);
    walk(object, (key) => {
      if (key === "ipBlock") fail("C4", `${path} names a direct address range`);
      if (key === "namespaceSelector") fail("C4", `${path} reaches into another namespace`);
      if (key === "hostPath") fail("C11", `${path} mounts a path of the node`);
      if (key === "serviceAccountName" || key === "serviceAccount") fail("C8", `${path} names a service account`);
      if (key === "valueFrom") fail("C1", `${path} takes a variable's value from another object`);
    });
  }
  for (const [kind, count] of Object.entries(allowedKinds)) {
    if (ofKind(kind).length !== count) fail("C3", `the set must hold ${count} ${kind}, it holds ${ofKind(kind).length}`);
  }

  const [disk] = ofKind("PersistentVolumeClaim");
  const [job] = ofKind("Job");
  const [snapshot] = ofKind("VolumeSnapshot");
  const [template] = ofKind("SandboxTemplate");
  const [warmPool] = ofKind("SandboxWarmPool");
  const bootSteps = ofKind("ConfigMap").find((map) => obj(map["metadata"])["name"] === names.bootSteps);
  const nameOf = (object: Obj | undefined): unknown => obj(object?.["metadata"])["name"];

  // ── the two pods ───────────────────────────────────────────────────────────
  const builderPod = obj(obj(job?.["spec"])["template"]);
  const sandboxPod = obj(obj(template?.["spec"])["podTemplate"]);
  const gatewayBase = gitGateway.port === 443 ? `https://${gitGateway.address}` : `https://${gitGateway.address}:${gitGateway.port}`;
  const imageWanted = cluster.images[settings.image];

  const checkPod = (who: "builder" | "sandbox", pod: Obj): void => {
    const spec = obj(pod["spec"]);
    const labels = obj(obj(pod["metadata"])["labels"]);
    const wantedLabels: Obj =
      who === "builder"
        ? { [ENVIRONMENT_LABEL]: env, "app.kubernetes.io/component": "golden-builder", [cluster.egressLabel]: BUILDER_CLASS.egressClass }
        : { [ENVIRONMENT_LABEL]: env, [cluster.egressLabel]: sandboxClass.egressClass };
    if (!same(labels, wantedLabels)) fail("C22", `the ${who} pod does not carry exactly its own labels, so the cluster's network rules for its class do not hold it, or others do`);
    for (const field of Object.keys(spec)) {
      if (!(who === "builder" ? BUILDER_POD_FIELDS : POD_FIELDS).has(field)) fail("C11", `the ${who} pod sets ${field}, which a generated pod does not have`);
    }
    if (!same(spec["securityContext"], { fsGroup: 1000 })) fail("C11", `the ${who} pod does not have the fixed security settings`);
    if (spec["automountServiceAccountToken"] !== false) fail("C2", `the ${who} pod does not switch the cluster token off`);
    if (spec["enableServiceLinks"] !== false) fail("C12", `the ${who} pod is handed the address of every service in the namespace`);
    if (spec["runtimeClassName"] !== cluster.runtimeClass) fail("C8", `the ${who} pod does not name the fixed runtime class`);
    for (const key of ["hostNetwork", "hostPID", "hostIPC"]) if (spec[key] !== undefined) fail("C11", `the ${who} pod sets ${key}`);
    if (!same(spec["nodeSelector"], cluster.scheduling.nodeSelector) || !same(spec["tolerations"], cluster.scheduling.tolerations)) {
      fail("C8", `the ${who} pod is not held to the fixed machines`);
    }
    if (obj(spec["securityContext"])["runAsUser"] === 0) fail("C11", `the ${who} pod runs as root`);

    // no DNS, and no name but the pod's own in its hosts file: every service is called by its fixed address
    if (spec["dnsPolicy"] !== "None" || !same(spec["dnsConfig"], { nameservers: ["127.0.0.1"] })) {
      fail("C4", `the ${who} pod has DNS`);
    }
    if (!same(spec["hostAliases"], who === "sandbox" ? [{ ip: "127.0.0.1", hostnames: ["localhost"] }] : undefined)) fail("C4", `the ${who} pod's hosts file holds an address or a name that is not one of the fixed ones`);

    const initContainers = arr(spec["initContainers"]).map(obj);
    const containers = arr(spec["containers"]).map(obj);
    if (spec["ephemeralContainers"] !== undefined) fail("C11", `the ${who} pod has an extra container`);
    for (const container of [...initContainers, ...containers]) {
      const name = `${who} container "${str(container["name"])}"`;
      const security = obj(container["securityContext"]);
      const capabilities = obj(security["capabilities"]);
      const runAsUser = security["runAsUser"];
      if (security["runAsNonRoot"] !== true || typeof runAsUser !== "number" || runAsUser < 1) fail("C11", `${name} may run as root`);
      if (security["privileged"] !== false) fail("C11", `${name} is not marked as never privileged`);
      if (security["allowPrivilegeEscalation"] !== false) fail("C11", `${name} may gain privileges`);
      if (!arr(capabilities["drop"]).includes("ALL") || capabilities["add"] !== undefined) fail("C11", `${name} keeps capabilities`);
      const image = str(container["image"]);
      if (!imageWanted || image !== imageWanted || !(IMAGE_BY_DIGEST.test(image) || IMAGE_FROM_DEPLOY_REPO.test(image))) {
        fail("C13", `${name} does not run the chosen image of the fixed list by its digest`);
      }
      for (const field of Object.keys(container)) {
        if (!(who === "builder" ? BUILDER_CONTAINER_FIELDS : SANDBOX_CONTAINER_FIELDS).has(field)) fail("C11", `${name} sets ${field}, which a generated container does not have`);
      }
      if (!same(security, SAFE_CONTAINER)) fail("C11", `${name} does not have the fixed security settings`);
      const resources = obj(container["resources"]);
      const size = lists.resourceSizes[settings.resources];
      if (container["name"] !== "clone" && !same(resources, who === "builder" ? size?.builder : size?.sandbox)) fail("C17", `${name} does not have the chosen CPU and memory size`);
      for (const part of ["requests", "limits"]) {
        for (const what of ["cpu", "memory", "ephemeral-storage"]) if (!str(obj(resources[part])[what])) fail("C17", `${name} has no ${what} in its ${part}`);
      }
      const command = arr(container["command"]);
      if (who === "builder" && (command.length !== 3 || command[0] !== "bash" || command[1] !== "-c" || container["args"] !== undefined)) {
        fail("C9", `${name} does not run one fixed script`);
      }
      if (who === "sandbox" && (container["command"] !== undefined || container["args"] !== undefined)) fail("C9", `${name} replaces the image's own start command`);

      const variables = arr(container["env"]).map(obj);
      const seen = new Set<string>();
      for (const variable of variables) {
        const variableName = str(variable["name"]);
        if (seen.has(variableName)) fail("C15", `${name} sets ${variableName} twice, so one value replaces the other`);
        seen.add(variableName);
        if (typeof variable["value"] !== "string" || Object.keys(variable).some((key) => key !== "name" && key !== "value")) {
          fail("C1", `${name} does not give ${variableName} as plain text`);
        }
        // "$(NAME)" is filled in by Kubernetes; what runs would not be what was reviewed
        if (str(variable["value"]).replace(/\$\$/g, "").includes("$(")) fail("C5", `${name}: Kubernetes would rewrite the value of ${variableName}`);
        if (SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(str(variable["value"])))) fail("C10", `${name}: the value of ${variableName} looks like a secret`);
      }
      const valueOf = (variableName: string): string | undefined => {
        const found = variables.find((variable) => variable["name"] === variableName);
        return found ? str(found["value"]) : undefined;
      };
      // the clone step is the only container that is not given the platform's pointers: it only clones
      if (container["name"] !== "clone") {
        if (valueOf("NPM_CONFIG_REGISTRY") !== "https://registry.npmjs.org/") fail("C15", `${name} does not point npm at the npm registry`);
        const { proxyPort, noProxy } = who === "sandbox" ? sandboxClass : BUILDER_CLASS;
        for (const variableName of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
          if (valueOf(variableName) !== `http://${proxy.address}:${proxyPort}`) fail("C15", `${name} does not point ${variableName} at its class's port of the gatekeeper`);
        }
        // the git gateway is called without the proxy, by a sandbox alone
        const direct = who === "sandbox" ? `${noProxy}${gitGateway.address}` : noProxy;
        for (const variableName of ["NO_PROXY", "no_proxy"]) {
          if (valueOf(variableName) !== direct) fail("C15", `${name}: ${variableName} is not the fixed list of what is called without the proxy`);
        }
        const nix = (valueOf("NIX_CONFIG") ?? "").split("\n").map((line) => line.trim());
        const substituters = nix.filter((line) => /substituters|public-keys/.test(line));
        if (!nix.includes("require-sigs = true") || !nix.includes("accept-flake-config = false") || !same(substituters, ["substituters = https://cache.nixos.org"])) {
          fail("C14", `${name}: nix must check signatures, refuse a flake's settings and use the one signed cache`);
        }
      }
      for (const variable of settings.env) {
        if (isReservedEnvName(variable.name)) fail("C15", `the variable ${variable.name} carries a name kept for the platform`);
      }
    }
  };
  if (withDisk) checkPod("builder", builderPod);
  checkPod("sandbox", sandboxPod);

  // ── C1: no file names a Secret; the builder has its disk and the clone step's memory folder, and nothing else ──
  const builderSpec = obj(builderPod["spec"]);
  for (const { path, object } of objects) {
    let references = 0;
    walk(object, (key) => {
      if (SECRET_KEYS.has(key)) references += 1;
    });
    if (references !== 0) fail("C1", `${path} references a Secret; no generated file may, the builder neither: it clones with no login`);
  }
  // with no pre-built disk there is no builder, no disk and no snapshot: none of their rules, and none of them in the set
  if (withDisk) {
    const builderVolumes = [
      { name: "workspace", persistentVolumeClaim: { claimName: names.disk } },
      { name: "clone-home", emptyDir: { medium: "Memory", sizeLimit: "16Mi" } },
    ];
    if (!same(builderSpec["volumes"], builderVolumes)) fail("C1", "the builder has a volume other than its disk and the clone step's memory folder");
    for (const container of arr(builderSpec["containers"]).map(obj)) {
      if (container["ports"] !== undefined) fail("C19", "the builder opens a port");
      if (!same(container["volumeMounts"], [{ name: "workspace", mountPath: WORKSPACE_PATH }])) fail("C1", "the build step, which runs the repositories' own code, mounts more than the disk");
      if (container["envFrom"] !== undefined) fail("C1", "the builder reads variables from another object");
      if (arr(container["env"]).some((variable) => /^(?:GIT_|SSH_)/.test(str(obj(variable)["name"])))) fail("C1", "the build step is given a git or ssh setting");
    }
    const cloneSteps = arr(builderSpec["initContainers"]).map(obj);
    const clone = cloneSteps[0];
    if (cloneSteps.length !== 1 || clone?.["name"] !== "clone") fail("C5", "the builder must have exactly one step before the build: the clone");
    if (clone?.["envFrom"] !== undefined) fail("C1", "the clone step reads variables from another object");
    const cloneMounts = [
      { name: "workspace", mountPath: WORKSPACE_PATH },
      { name: "clone-home", mountPath: "/tmp/clone-home" },
    ];
    if (!same(clone?.["volumeMounts"], cloneMounts)) fail("C1", "the clone step must mount the disk and its memory folder, and nothing else");
    if (!same(arr(clone?.["env"]).map((variable) => str(obj(variable)["name"])), ["BUILD_REPOS", "BUILD_GIT_PROXY"])) {
      fail("C5", "the clone step is given something besides its list of repositories and the proxy");
    }

    // ── C5, C9, C24: what the builder clones (the public GitHub repositories, and only those), and that a failure stops it ──
    // a value is compared as the container gets it: Kubernetes turns "$$" into "$" (see literalEnvValue)
    const envOf = (container: Obj | undefined, variableName: string): string =>
      str(arr(container?.["env"]).map(obj).find((variable) => variable["name"] === variableName)?.["value"]).replace(/\$\$/g, "$");
    const build = arr(builderSpec["containers"]).map(obj)[0];
    if (arr(builderSpec["containers"]).length !== 1 || build?.["name"] !== "build") fail("C9", "the builder must have exactly one build step");
    const cloneScript = str(arr(clone?.["command"])[2]);
    const buildScript = str(arr(build?.["command"])[2]);
    const wanted = [
      { url: profile.repoUrl ?? "", branch: profile.defaultBranch ?? "", folder: (profile.workDir ?? "").replace(/^\/workspace\//, "") },
      ...(profile.auxRepos ?? []).map((aux) => ({ url: aux.url, branch: aux.defaultBranch ?? "", folder: aux.workDir.replace(/^\/workspace\//, "") })),
    ].map((repo) => {
      const [scope = ""] = gitScopeReposForProfile({ repoUrl: repo.url });
      // public on GitHub, as GitHub said with no login: anybody may read it, so the builder may clone it with none
      const open = scope.startsWith("github.com/") && visibility.get(scope) === "public";
      // cloned from GitHub's own address of the repository; the disk keeps the request's own address, which a sandbox's git sends to the gateway
      return { ...repo, scope, open, line: `${repo.folder}|${repo.branch}|https://${scope}.git|${repo.url}` };
    });
    const onDisk = wanted.filter((repo) => repo.open);
    const cloneLines = envOf(clone, "BUILD_REPOS").split("\n").filter(Boolean);
    if (!same(cloneLines, onDisk.map((repo) => repo.line)) || !sameSet(wanted.map((repo) => repo.scope), gitScopeReposForProfile(profile))) {
      fail("C5", "the builder's clone list is not exactly the profile's public GitHub repositories, with their branches and folders");
    }
    if (envOf(clone, "BUILD_GIT_PROXY") !== `${proxy.address}:${BUILDER_CLASS.proxyPort}`) fail("C5", "the clone step does not go out through the builders' port of the gatekeeper");
    if (envOf(build, "BUILD_FOLDERS") !== onDisk.map((repo) => repo.folder).join(" ") || envOf(build, "BUILD_MAIN_FOLDER") !== wanted[0]?.folder) {
      fail("C24", "the folders the build keeps on the disk are not exactly those of the profile's repositories on it");
    }
    if ((envOf(build, "EXTRA_BUILD_COMMANDS") || undefined) !== (settings.extraBuildCommands?.trim() ? settings.extraBuildCommands : undefined)) {
      fail("C5", "the extra build commands in the file are not the ones in the request");
    }
    if (envOf(build, "EXTRA_BUILD_COMMANDS") && !wanted[0]?.open) fail("C24", "the extra build commands run in the main repository, which is not on the disk");
    for (const [what, script] of [["clone", cloneScript], ["build", buildScript]] as const) {
      if (!script.startsWith("set -euo pipefail\n") || SWALLOWED_FAILURE.test(script)) fail("C9", `in the ${what} script a failed step does not fail the build`);
      if (wanted.some((repo) => script.includes(repo.url) || script.includes(repo.scope))) fail("C5", `a repository address is written into the ${what} script; it may only arrive as a variable`);
    }
    if (sum(cloneScript) !== REVIEWED_SCRIPTS.clone) fail("C5", "the clone script is not the reviewed one");
    if (sum(buildScript) !== REVIEWED_SCRIPTS.build) fail("C24", "the build script is not the reviewed one");
    // one clone, and every git call through the one fixed function that switches off logins, redirects, every transport
    // but HTTPS, hooks and file-watch programs. The function and the git variables are held to their exact text: another
    // value or one more "-c" or GIT_ variable is refused. No ssh at all, and no address but the proxy's in the script.
    const count = (piece: string): number => cloneScript.split(piece).length - 1;
    // each of them once: a second "export" further down would take the first one's place
    const gitVariables = [...(cloneScript.match(/\bGIT_[A-Z_]+/g) ?? [])].sort();
    const fixedGit =
      count(CLONE_GIT_FUNCTION) === 1 &&
      count(CLONE_GIT_VARIABLES) === 1 &&
      count(" -c ") === 7 &&
      count("git_https()") === 1 &&
      (cloneScript.match(/(?<![\w.\/-])git(?![\w-])/g) ?? []).length === 1 &&
      (cloneScript.match(/https?:\/\//g) ?? []).length === 1 &&
      same(gitVariables, ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT"]);
    if ((cloneScript.match(/\bgit_https clone\b/g) ?? []).length !== 1 || !fixedGit || /ssh|credential\.helper=\S|\.netrc|askpass/i.test(cloneScript.replace(CLONE_GIT_FUNCTION, ""))) {
      fail("C5", "the clone script must clone in one place only, over HTTPS with the platform's settings only: no login, no other transport, no redirect, no hook");
    }
    if (FETCHES.test(buildScript)) fail("C5", "the build script fetches code itself; only the clone step may");
    const extraAt = buildScript.indexOf('bash -euo pipefail -c "$EXTRA_BUILD_COMMANDS"');
    if (extraAt < 0 || buildScript.lastIndexOf("\nonly_listed_folders\n") < extraAt || !buildScript.includes("is not on the profile's list")) {
      fail("C24", "the build does not check, after its last command, that the disk holds only the profile's folders");
    }
    if (obj(job?.["spec"])["activeDeadlineSeconds"] !== cluster.buildTimeoutSeconds) fail("C18", "the builder has no maximum build time, or not the platform's");
    // removed by itself, it would be made and run again by the next apply of the deploy repo
    if (!same(Object.keys(obj(job?.["spec"])).sort(), ["activeDeadlineSeconds", "backoffLimit", "template"])) fail("C18", "the builder Job sets something a generated Job does not have (a time after which it is removed, a schedule, parallel runs)");

    // ── one disk, one snapshot number, one template name ───────────────────────
    const snapshotName = str(nameOf(snapshot));
    if (nameOf(disk) !== names.disk || nameOf(job) !== names.builder) fail("C8", "the disk or the builder does not carry its derived name");
    if (!new RegExp(`^${names.snapshotPrefix}-v[1-9]\\d*$`).test(snapshotName)) fail("C9", "the snapshot does not carry its derived name and number");
    if (obj(obj(snapshot?.["spec"])["source"])["persistentVolumeClaimName"] !== names.disk) fail("C9", "the snapshot is not taken of this environment's disk");
    const builderDisks = arr(builderSpec["volumes"]).map(obj).filter((volume) => volume["persistentVolumeClaim"] !== undefined);
    if (builderDisks.length !== 1 || obj(builderDisks[0]!["persistentVolumeClaim"])["claimName"] !== names.disk) fail("C24", "the builder does not write to this environment's own disk, and only to it");
    const claims = arr(obj(template?.["spec"])["volumeClaimTemplates"]).map(obj);
    for (const claim of [disk, claims[0]]) {
      const { dataSource: _snapshot, ...spec } = obj(claim?.["spec"]);
      if (!same(spec, { accessModes: ["ReadWriteOnce"], storageClassName: cluster.storageClass, resources: { requests: { storage: settings.diskSize } } })) {
        fail("C17", "a disk does not have the chosen size and the fixed storage class");
      }
    }
    if (claims.length !== 1 || !same(obj(claims[0]!["spec"])["dataSource"], { apiGroup: "snapshot.storage.k8s.io", kind: "VolumeSnapshot", name: snapshotName })) {
      fail("C9", "the template does not start from the one snapshot of this set");
    }
  } else {
    if (arr(obj(template?.["spec"])["volumeClaimTemplates"]).length > 0) fail("C9", "the template of an environment with no pre-built disk gives its sandboxes a disk");
    if (settings.diskSize !== undefined || settings.extraBuildCommands !== undefined) fail("C24", "the request pre-builds no disk, yet names a disk size or extra build commands");
  }
  if (nameOf(template) !== names.template || nameOf(template) !== profile.template) fail("C8", "the template's name is not the one the profile names");
  if (obj(template?.["spec"])["networkPolicyManagement"] !== "Unmanaged") fail("C21", 'the template does not set network management to "Unmanaged"');
  if (obj(template?.["spec"])["envVarsInjectionPolicy"] !== "Disallowed") fail("C15", "the template lets a claim add variables to the sandbox");
  if (!same(obj(warmPool?.["spec"]), { replicas: settings.warmCount, sandboxTemplateRef: { name: names.template } }) || settings.warmCount > lists.warmCount.max) {
    fail("C8", "the warm pool does not point at this template with the requested count");
  }

  // ── C7: only the named ports ───────────────────────────────────────────────
  const sandboxContainers = arr(obj(sandboxPod["spec"])["containers"]).map(obj);
  const workspace = sandboxContainers[0];
  if (sandboxContainers.length !== 1 || arr(obj(sandboxPod["spec"])["initContainers"]).length > 0) fail("C11", "a sandbox must have exactly one container");
  const ports = arr(workspace?.["ports"]).map(obj);
  const wantedPorts = [WORKSPACE_SERVER_PORT, ...Object.values(settings.ports)].sort((a, b) => a - b);
  if (!same(ports.map((port) => port["containerPort"]).sort((a, b) => Number(a) - Number(b)), wantedPorts) || ports.some((port) => Object.keys(port).length !== 1)) {
    fail("C7", "the sandbox opens a port that is not the workspace server's or one named in the request");
  }
  // git in a sandbox: every address form of every host the gateway serves is sent to the gateway, and nothing else is
  // set. The forms are written out here again, not taken from the generator: GitHub's three; for a Bitbucket server its
  // ssh name ("ssh." in front) and its HTTPS path ("/scm/" in front of the project, which the gateway's path has not)
  const gitVariablesOf = arr(workspace?.["env"]).map(obj).filter((variable) => str(variable["name"]).startsWith("GIT_"));
  const rewrites = cluster.gatewayGitHosts.flatMap((host) =>
    (host === "github.com" ? ["git@github.com:", "https://github.com/", "ssh://git@github.com/"] : [`ssh://git@ssh.${host}/`, `https://${host}/scm/`]).map((from) => [`url.${gatewayBase}/${host}/.insteadOf`, from]),
  );
  const wantedGit = [
    { name: "GIT_SSL_CAINFO", value: "/etc/git-gateway-ca/ca.crt" },
    { name: "GIT_CONFIG_COUNT", value: String(rewrites.length) },
    ...rewrites.flatMap(([key, value], index) => [{ name: `GIT_CONFIG_KEY_${index}`, value: key }, { name: `GIT_CONFIG_VALUE_${index}`, value }]),
  ];
  if (!same(gitVariablesOf, wantedGit)) fail("C5", "the sandbox's git settings do not send every address of every git host to the gateway, under the gateway's certificate, and do nothing else");

  // the gateway's CA certificate is public; it is one file of the platform's ConfigMap, read-only, where a sandbox's git reads it
  const caVolume = { name: "git-gateway-ca", configMap: { name: cluster.gitGatewayCa.configMap, defaultMode: 0o444, items: [{ key: cluster.gitGatewayCa.key, path: "ca.crt" }] } };
  const caMount = { name: "git-gateway-ca", mountPath: "/etc/git-gateway-ca", readOnly: true };
  const bootVolume = { name: "prebake", configMap: { name: names.bootSteps, defaultMode: 0o555, items: [{ key: "prebake.sh", path: "prebake.sh" }] } };
  const bootMount = { name: "prebake", mountPath: "/etc/sandbox", readOnly: true };
  // with no pre-built disk the workspace folder is the VM's own, as in the hand-written kata-workspace-template
  const sandboxMounts = [bootMount, caMount, ...(withDisk ? [{ name: "workspace", mountPath: WORKSPACE_PATH }] : [])];
  if (!same(obj(sandboxPod["spec"])["volumes"], [bootVolume, caVolume]) || !same(workspace?.["volumeMounts"], sandboxMounts)) {
    fail("C1", withDisk ? "a sandbox mounts something other than its boot script, the gateway's CA certificate and its own disk" : "a sandbox mounts something other than its boot script and the gateway's CA certificate");
  }
  if (!same(Object.keys(obj(workspace?.["readinessProbe"])).filter((key) => /^(?:exec|httpGet|grpc|tcpSocket)$/.test(key)), ["tcpSocket"])) fail("C9", "the sandbox's readiness check does more than look at its port");
  const boot = obj(bootSteps?.["data"]);
  if (sum(str(boot["prebake.sh"])) !== REVIEWED_SCRIPTS.boot) fail("C5", "the boot script is not the reviewed one");
  if (!same(Object.keys(boot), ["prebake.sh"]) || FETCHES.test(str(boot["prebake.sh"]))) fail("C5", "the boot script fetches code or holds an extra file; git goes through the gateway after the claim");

  // ── C26: the deploy repo fills in only what the platform wrote ──────────────
  const fromPlatform = new Set([...JSON.stringify(cluster).matchAll(PLACEHOLDER_PATTERN)].map((match) => match[0]));
  for (const file of files) {
    for (const [whole] of file.content.matchAll(PLACEHOLDER_PATTERN)) {
      if (!fromPlatform.has(whole) && placeholderIn(whole, lists.placeholderWords)) fail("C26", `${file.path} holds "${whole}", which the deploy repo would fill in and the platform did not write`);
    }
  }
  const typed: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === "string") typed.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (isObj(value)) Object.values(value).forEach(collect);
  };
  collect([settings.repos, settings.env, settings.extraBuildCommands ?? ""]);
  if (typed.some((text) => placeholderIn(text, lists.placeholderWords))) fail("C26", "a value the person typed holds something the deploy repo would fill in");
  return problems;
}
