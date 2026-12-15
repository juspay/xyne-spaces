import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { gitScopeReposForProfile, readUnverifiedGitBuildNote } from "xyne-claw-shared";
import { parseAllDocuments } from "yaml";
import { BUILD_NOTE_ANNOTATION } from "./build-note.js";
import { BUILDER_LABEL, ENVIRONMENT_LABEL, FINGERPRINT_ANNOTATION, type GeneratedFile } from "./generate.js";
import { IMAGE_BY_DIGEST, IMAGE_FROM_DEPLOY_REPO, PLACEHOLDER_PATTERN, type SandboxEnvironmentCluster, type SandboxEnvironmentLists } from "./platform.js";
import {
  DOMAIN_PATTERN,
  INSIDE_SUFFIXES,
  SECRET_VALUE_PATTERNS,
  WORKSPACE_SERVER_PORT,
  allowedDomains,
  builderAllowedDomains,
  environmentNames,
  isInsideName,
  isRefusedSite,
  isReservedEnvName,
  placeholderIn,
  profileFromSettings,
  type EnvironmentSettings,
} from "./settings.js";

/** The clone script's one git function, word for word (C5): the only place git is called. */
const CLONE_GIT_FUNCTION = `git_gw() {
  git -c credential.helper= -c http.followRedirects=false -c protocol.allow=never -c protocol.https.allow=always \\
    -c http.sslVerify=true -c http.sslCAInfo=/etc/git-gateway-ca/ca.crt -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"
}
`;
/** No system or user git config, and git never asks for a login (C5). */
const CLONE_GIT_VARIABLES = "export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0\n";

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
 * C20 (a file in the deploy repo still matches its saved copy) is checked
 * later, against the saved set: see verifyFiles in requests.ts.
 *
 * There is no C23 any more: it held the nightly test's script to file checks,
 * and a set no longer has one. The build script makes those checks itself,
 * after its last command, so a disk that fails them never gets a snapshot.
 *
 * C25 (the build note) is read here WITHOUT its signature, the same way for a
 * preview and for an approval: only a gateway holding the public key can check
 * a signature, and a preview's note is signed with a key no gateway holds.
 */

export interface ChecklistInput {
  files: readonly GeneratedFile[];
  fingerprint: string;
  settings: EnvironmentSettings;
  lists: SandboxEnvironmentLists;
  cluster: SandboxEnvironmentCluster;
  /** The first of the environment's two proxy ports: its sandboxes', the next one is its builder's. */
  proxyPort: number | null;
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
 * The three fixed scripts, by the checksum of the text that was reviewed. A script that changes is refused until
 * somebody has read the new text against C1, C5, C9 and C24 and put its checksum here.
 */
const REVIEWED_SCRIPTS = {
  clone: "584867db2a8773ce837e16432c874563989ddbc7d85eba49ffeba887d3c4f8d9",
  build: "525e75264402d66e557de6e88d52e401b3f485a192d003f21b505fa4283f1790",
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

function check({ files, fingerprint, settings, lists, cluster, proxyPort }: ChecklistInput): string[] {
  const problems: string[] = [];
  const fail = (rule: string, text: string): void => void problems.push(`${rule}: ${text}`);
  const env = settings.name;
  const names = environmentNames(env);
  const profile = profileFromSettings(settings);
  const sites = allowedDomains(settings, lists);
  const builderSites = builderAllowedDomains(settings, lists);
  const internet = builderSites.length > 0;
  const sandboxPort = sites.length > 0 ? proxyPort : null;
  const builderPort = internet && proxyPort !== null ? proxyPort + 1 : null;
  const { router, gitGateway, npmMirror, proxy } = cluster.services;

  // ── the files themselves ───────────────────────────────────────────────────
  const inUnit = (unit: string, file: string): string => `k8s/${unit}/${cluster.namespace}/${file}.yaml`;
  const expectedFiles = [
    "apply-notes.md",
    inUnit("guardrails", `NetworkPolicy.${names.networkRule}`),
    inUnit("guardrails", `NetworkPolicy.${names.builderNetworkRule}`),
    inUnit("bake", `PersistentVolumeClaim.${names.disk}`),
    inUnit("bake", `Job.${names.builder}`),
    inUnit("golden", `VolumeSnapshot.${names.snapshotPrefix}-v1`),
    inUnit("golden", `ConfigMap.${names.bootSteps}`),
    inUnit("golden", `SandboxTemplate.${names.template}`),
    inUnit("golden", `SandboxWarmPool.${names.warmPool}`),
    ...(internet ? ["proxy-config-lines.txt", "proxy-service-lines.txt"] : []),
  ].map((file) => `${env}/${file}`);
  if (!same(files.map((file) => file.path).sort(), [...expectedFiles].sort())) {
    fail("C3", `the set must hold exactly these files and no other: ${expectedFiles.join(", ")}`);
  }
  const objects: Array<{ path: string; object: Obj }> = [];
  for (const file of files) {
    if (createHash("sha256").update(file.content, "utf8").digest("hex") !== file.sha256) fail("C20", `${file.path} does not match its own checksum`);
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
    PersistentVolumeClaim: 1,
    Job: 1,
    VolumeSnapshot: 1,
    SandboxTemplate: 1,
    SandboxWarmPool: 1,
    ConfigMap: 1,
    NetworkPolicy: 2,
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
      if (key === "namespaceSelector" && kind !== "NetworkPolicy") fail("C4", `${path} reaches into another namespace`);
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
  const policies = ofKind("NetworkPolicy");
  const bootSteps = ofKind("ConfigMap").find((map) => obj(map["metadata"])["name"] === names.bootSteps);
  const nameOf = (object: Obj | undefined): unknown => obj(object?.["metadata"])["name"];

  // ── the two pods ───────────────────────────────────────────────────────────
  const builderPod = obj(obj(job?.["spec"])["template"]);
  const sandboxPod = obj(obj(template?.["spec"])["podTemplate"]);
  const gitHostsOf = [...new Set(gitScopeReposForProfile(profile).map((repo) => repo.slice(0, repo.indexOf("/"))))].sort();
  if (gitHostsOf.some((host) => !cluster.gatewayGitHosts.includes(host))) fail("C5", "a repository is on a git host the git gateway does not serve");
  const gatewayBase = gitGateway.port === 443 ? `https://${gitGateway.address}` : `https://${gitGateway.address}:${gitGateway.port}`;
  const imageWanted = cluster.images[settings.image];

  const checkPod = (who: "builder" | "sandbox", pod: Obj): void => {
    const spec = obj(pod["spec"]);
    const labels = obj(obj(pod["metadata"])["labels"]);
    const wantedLabels: Obj =
      who === "builder"
        ? { [ENVIRONMENT_LABEL]: env, [BUILDER_LABEL]: "true", [cluster.egressLabel]: `bake-${env}` }
        : { [ENVIRONMENT_LABEL]: env, [cluster.egressLabel]: `env-${env}` };
    if (!same(labels, wantedLabels)) fail("C22", `the ${who} pod does not carry exactly its own labels, so its network rule does not select it, or another rule does`);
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
    if (spec["dnsPolicy"] !== "None" || !same(obj(spec["dnsConfig"])["nameservers"], ["127.0.0.1"]) || obj(spec["dnsConfig"])["searches"] !== undefined) {
      fail("C4", `the ${who} pod has DNS`);
    }
    if (!same(spec["hostAliases"], [{ ip: "127.0.0.1", hostnames: ["localhost", "postgres", "redis"] }])) fail("C4", `the ${who} pod's hosts file holds an address or a name that is not one of the fixed ones`);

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
        const registry = npmMirror ? `http://${npmMirror.address}:${npmMirror.port}/` : "https://registry.npmjs.org/";
        if (valueOf("NPM_CONFIG_REGISTRY") !== registry) fail("C15", `${name} does not point npm at the platform's registry`);
        const ownPort = who === "builder" ? builderPort : sandboxPort;
        const proxyUrl = ownPort === null ? undefined : `http://${proxy.address}:${ownPort}`;
        for (const variableName of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) {
          if (valueOf(variableName) !== proxyUrl) fail("C15", `${name} does not point ${variableName} at its own proxy port (or sets it with no internet)`);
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
  checkPod("builder", builderPod);
  checkPod("sandbox", sandboxPod);

  // ── C1: no Secret in any file; the builder fetches through the gateway and holds no key ──
  const builderSpec = obj(builderPod["spec"]);
  for (const { path, object } of objects) {
    let references = 0;
    walk(object, (key) => {
      if (SECRET_KEYS.has(key)) references += 1;
    });
    if (references > 0) fail("C1", `${path} references a Secret; no generated file does (the builder fetches through the git gateway and holds no key)`);
  }
  // the gateway's CA certificate is public; it is one file of the platform's ConfigMap, read-only, where git reads it
  const caVolume = { name: "git-gateway-ca", configMap: { name: cluster.gitGatewayCa.configMap, defaultMode: 0o444, items: [{ key: cluster.gitGatewayCa.key, path: "ca.crt" }] } };
  const caMount = { name: "git-gateway-ca", mountPath: "/etc/git-gateway-ca", readOnly: true };
  const builderVolumes = [
    { name: "workspace", persistentVolumeClaim: { claimName: names.disk } },
    { name: "clone-home", emptyDir: { medium: "Memory", sizeLimit: "16Mi" } },
    caVolume,
  ];
  if (!same(builderSpec["volumes"], builderVolumes)) fail("C1", "the builder mounts something other than its disk, a memory folder and the gateway's CA certificate");
  for (const container of arr(builderSpec["containers"]).map(obj)) {
    if (container["ports"] !== undefined) fail("C19", "the builder opens a port");
    if (!same(container["volumeMounts"], [{ name: "workspace", mountPath: WORKSPACE_PATH }])) fail("C1", "the build step, which runs the repositories' own code, mounts more than the disk");
    if (container["envFrom"] !== undefined) fail("C1", "the builder reads variables from another object");
  }
  const cloneSteps = arr(builderSpec["initContainers"]).map(obj);
  const clone = cloneSteps[0];
  if (cloneSteps.length !== 1 || clone?.["name"] !== "clone") fail("C5", "the builder must have exactly one step before the build: the clone");
  if (clone?.["envFrom"] !== undefined) fail("C1", "the clone step reads variables from another object");
  if (!same(clone?.["volumeMounts"], [{ name: "workspace", mountPath: WORKSPACE_PATH }, { name: "clone-home", mountPath: "/tmp/clone-home" }, caMount])) {
    fail("C1", "the clone step must mount the disk, its memory folder and the gateway's CA certificate, and nothing else");
  }
  if (!same(arr(clone?.["env"]).map((variable) => str(obj(variable)["name"])), ["BUILD_REPOS"])) fail("C5", "the clone step is given something besides its list of repositories");

  // ── C5, C9, C24: what the builder clones, and that a failure stops it ──────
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
    // every address is the gateway's: the git host and repository path come after it
    return { ...repo, scope, line: `${repo.folder}|${repo.branch}|${gatewayBase}/${scope}.git` };
  });
  const cloneLines = envOf(clone, "BUILD_REPOS").split("\n");
  if (!same(cloneLines, wanted.map((repo) => repo.line)) || !sameSet(wanted.map((repo) => repo.scope), gitScopeReposForProfile(profile))) {
    fail("C5", "the builder's clone list is not exactly the profile's list of repositories, branches and folders");
  }
  const folders = wanted.map((repo) => repo.folder);
  if (envOf(build, "BUILD_FOLDERS") !== folders.join(" ") || envOf(build, "BUILD_MAIN_FOLDER") !== folders[0]) {
    fail("C24", "the folders the build keeps on the disk are not exactly the profile's");
  }
  if ((envOf(build, "EXTRA_BUILD_COMMANDS") || undefined) !== (settings.extraBuildCommands?.trim() ? settings.extraBuildCommands : undefined)) {
    fail("C5", "the extra build commands in the file are not the ones in the request");
  }
  for (const [what, script] of [["clone", cloneScript], ["build", buildScript]] as const) {
    if (!script.startsWith("set -euo pipefail\n") || SWALLOWED_FAILURE.test(script)) fail("C9", `in the ${what} script a failed step does not fail the build`);
    if (wanted.some((repo) => script.includes(repo.url) || script.includes(repo.scope))) fail("C5", `a repository address is written into the ${what} script; it may only arrive as a variable`);
  }
  const sum = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
  if (sum(cloneScript) !== REVIEWED_SCRIPTS.clone) fail("C5", "the clone script is not the reviewed one");
  if (sum(buildScript) !== REVIEWED_SCRIPTS.build) fail("C24", "the build script is not the reviewed one");
  // one clone, and every git call through the one fixed function that switches off logins, redirects, every
  // transport but https, every certificate but the gateway CA's, hooks and file-watch programs. The function and
  // the git variables are held to their exact text: a setting with another value ("credential.helper=store")
  // or one more "-c" or GIT_ variable is refused. No ssh, no address in the script.
  const count = (piece: string): number => cloneScript.split(piece).length - 1;
  const gitVariables = [...new Set(cloneScript.match(/\bGIT_[A-Z_]+/g) ?? [])].sort();
  const gatewayOnly =
    count(CLONE_GIT_FUNCTION) === 1 &&
    count(CLONE_GIT_VARIABLES) === 1 &&
    count(" -c ") === 8 &&
    count("git_gw()") === 1 &&
    (cloneScript.match(/(?<![\w.\/-])git(?![\w-])/g) ?? []).length === 1 &&
    same(gitVariables, ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT"]);
  if ((cloneScript.match(/\bgit_gw clone\b/g) ?? []).length !== 1 || !gatewayOnly || /\bssh\b|https?:\/\//.test(cloneScript)) {
    fail("C5", "the clone script must clone in one place only, through the git gateway only: no login, no redirect, no other transport, no ssh, no hook");
  }
  if (FETCHES.test(buildScript)) fail("C5", "the build script fetches code itself; only the clone step may");
  const extraAt = buildScript.indexOf('bash -euo pipefail -c "$EXTRA_BUILD_COMMANDS"');
  if (extraAt < 0 || buildScript.lastIndexOf("\nonly_listed_folders\n") < extraAt || !buildScript.includes("is not on the profile's list")) {
    fail("C24", "the build does not check, after its last command, that the disk holds only the profile's folders");
  }
  if (obj(job?.["spec"])["activeDeadlineSeconds"] !== cluster.buildTimeoutSeconds) fail("C18", "the builder has no maximum build time, or not the platform's");
  // removed by itself, it would be made and run again by the next apply of the deploy repo
  if (!same(Object.keys(obj(job?.["spec"])).sort(), ["activeDeadlineSeconds", "backoffLimit", "template"])) fail("C18", "the builder Job sets something a generated Job does not have (a time after which it is removed, a schedule, parallel runs)");

  // ── C25: the build note: on the builder Job only, for that Job, exactly the profile's repos ──
  const note = readUnverifiedGitBuildNote(obj(obj(job?.["metadata"])["annotations"])[BUILD_NOTE_ANNOTATION]);
  if (!note.ok) {
    fail("C25", "the builder Job carries no well-formed build note");
  } else {
    const { payload } = note;
    if (payload.job !== names.builder || payload.ns !== cluster.namespace || payload.env !== env) {
      fail("C25", "the build note is not for this environment's builder Job in the fixed namespace");
    }
    if (!same([...payload.repos].sort(), [...new Set(gitScopeReposForProfile(profile))].sort())) fail("C25", "the build note does not name exactly the profile's repositories");
    if (payload.exp - payload.iat > cluster.buildNoteDays * 86_400) fail("C25", "the build note works for longer than the platform allows");
  }
  for (const { path, object } of objects) {
    let notes = 0;
    walk(object, (key) => {
      if (key === BUILD_NOTE_ANNOTATION) notes += 1;
    });
    if (notes > (object === job ? 1 : 0)) fail("C25", `${path} carries a build note where only the builder Job itself may`);
  }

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
  // git in a sandbox: every address form of every host the gateway serves is sent to the gateway, and nothing else is set
  const gitVariablesOf = arr(workspace?.["env"]).map(obj).filter((variable) => str(variable["name"]).startsWith("GIT_"));
  const rewrites = cluster.gatewayGitHosts.flatMap((host) => [`git@${host}:`, `https://${host}/`, `ssh://git@${host}/`].map((from) => [`url.${gatewayBase}/${host}/.insteadOf`, from]));
  const wantedGit = [
    { name: "GIT_SSL_CAINFO", value: "/etc/git-gateway-ca/ca.crt" },
    { name: "GIT_CONFIG_COUNT", value: String(rewrites.length) },
    ...rewrites.flatMap(([key, value], index) => [{ name: `GIT_CONFIG_KEY_${index}`, value: key }, { name: `GIT_CONFIG_VALUE_${index}`, value }]),
  ];
  if (!same(gitVariablesOf, wantedGit)) fail("C5", "the sandbox's git settings do not send every address of every git host to the gateway, under the gateway's certificate, and do nothing else");
  const bootVolume = { name: "prebake", configMap: { name: names.bootSteps, defaultMode: 0o555, items: [{ key: "prebake.sh", path: "prebake.sh" }] } };
  const bootMount = { name: "prebake", mountPath: "/etc/sandbox", readOnly: true };
  if (!same(obj(sandboxPod["spec"])["volumes"], [bootVolume, caVolume]) || !same(workspace?.["volumeMounts"], [bootMount, caMount, { name: "workspace", mountPath: WORKSPACE_PATH }])) {
    fail("C1", "a sandbox mounts something other than its boot script, the gateway's CA certificate and its own disk");
  }
  if (!same(Object.keys(obj(workspace?.["readinessProbe"])).filter((key) => /^(?:exec|httpGet|grpc|tcpSocket)$/.test(key)), ["tcpSocket"])) fail("C9", "the sandbox's readiness check does more than look at its port");
  const boot = obj(bootSteps?.["data"]);
  if (sum(str(boot["prebake.sh"])) !== REVIEWED_SCRIPTS.boot) fail("C5", "the boot script is not the reviewed one");
  if (!same(Object.keys(boot), ["prebake.sh"]) || FETCHES.test(str(boot["prebake.sh"]))) fail("C5", "the boot script fetches code or holds an extra file; git goes through the gateway after the claim");

  // ── C3, C4, C6: the two network rules, complete and held to their exact content ──
  const podsOf = (service: { namespace: string; podLabels: Record<string, string> }): Obj => ({
    namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": service.namespace } },
    podSelector: { matchLabels: service.podLabels },
  });
  const open = (service: { namespace: string; podLabels: Record<string, string> }, port: number): Obj => ({ to: [podsOf(service)], ports: [{ port, protocol: "TCP" }] });
  const wantedEgress = (port: number | null): Obj[] => [
    open(gitGateway, gitGateway.podPort),
    ...(npmMirror ? [open(npmMirror, npmMirror.podPort)] : []),
    ...(port === null ? [] : [open(proxy, port)]),
  ];
  const ruleFor = (name: string): Obj => obj(policies.find((policy) => nameOf(policy) === name)?.["spec"]);
  const sandboxRule = {
    podSelector: { matchLabels: { [ENVIRONMENT_LABEL]: env, [cluster.egressLabel]: `env-${env}` } },
    policyTypes: ["Ingress", "Egress"],
    ingress: [{ from: [podsOf(router)] }],
    egress: wantedEgress(sandboxPort),
  };
  const builderRule = {
    podSelector: { matchLabels: { [ENVIRONMENT_LABEL]: env, [BUILDER_LABEL]: "true", [cluster.egressLabel]: `bake-${env}` } },
    policyTypes: ["Ingress", "Egress"],
    egress: wantedEgress(builderPort),
  };
  if (!same(ruleFor(names.networkRule), sandboxRule)) fail("C3", "the sandboxes' network rule must let in the router alone, and let out only to the git gateway, the npm mirror if there is one, and this environment's own proxy port");
  if (!same(ruleFor(names.builderNetworkRule), builderRule)) fail("C3", "the builder's network rule must let nothing in, and let out only to the git gateway, the npm mirror if there is one, and the builder's own proxy port");

  // ── C6, C16: the lines for the proxy: one port and one list of exact names for each of the two pods ──
  const textOf = (file: string): string => files.find((entry) => entry.path === `${env}/${file}`)?.content ?? "";
  if (internet) {
    if (proxyPort === null || proxyPort < cluster.proxyPorts.from || proxyPort + 1 > cluster.proxyPorts.to) fail("C6", "the proxy ports are not two of the platform's range");
    const wantedClasses = [
      ...(sandboxPort === null ? [] : [{ name: `env-${env}`, port: sandboxPort, portName: `env-${sandboxPort}`, sites }]),
      ...(builderPort === null ? [] : [{ name: `bake-${env}`, port: builderPort, portName: `bake-${builderPort}`, sites: builderSites }]),
    ];
    const lines = (text: string): string[] => text.replace(/\n$/, "").split("\n").filter((line) => !/^# [\x20-\x7e]*$/.test(line));
    const configLines = wantedClasses.flatMap(({ name, port, sites: allowed }) => {
      const id = name.replaceAll("-", "_");
      return [
        `http_port ${port} name=${name}`,
        `acl tpl_${id} myportname ${name}`,
        `acl dst_${id} dstdomain -n ${allowed.join(" ")}`,
        `http_access allow CONNECT SSL_ports tpl_${id} dst_${id}`,
      ];
    });
    if (!same(lines(textOf("proxy-config-lines.txt")), configLines)) fail("C6", "the proxy's lines must give each of the two pods one port and exactly the sites the request names for it, and nothing else");
    if (!same(lines(textOf("proxy-service-lines.txt")), wantedClasses.map(({ port, portName }) => `- { name: "${portName}", port: ${port}, targetPort: ${port}, protocol: "TCP" }`))) {
      fail("C6", "the lines for the proxy's Service must open this environment's ports and nothing else");
    }
    // "<service>.<namespace>" is a name the cluster's own DNS answers
    const namespaces = [cluster.namespace, gitGateway.namespace, proxy.namespace, router.namespace, ...(npmMirror ? [npmMirror.namespace] : [])];
    for (const site of builderSites) {
      if (isInsideName(site, namespaces)) fail("C16", "the site list holds a name that can lead to an inside service or address");
      if (!DOMAIN_PATTERN.test(site) || INSIDE_SUFFIXES.some((suffix) => site.endsWith(suffix))) fail("C16", "the site list holds a line that is not one exact outside site name (a wildcard, an address, a port or an inside name)");
      if (cluster.gatewayGitHosts.some((host) => site === host || site.endsWith(`.${host}`))) fail("C6", "the site list holds a git host; git goes through the gateway only");
    }
    if (sites.some((site) => isRefusedSite(site, lists))) fail("C6", "the sandboxes' site list holds a host that is closed to sandboxes");
  } else if (proxyPort !== null) {
    fail("C6", "an environment with no internet holds a proxy port");
  }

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
  collect([settings.repos, settings.env, settings.extraBuildCommands ?? "", settings.internet.domains]);
  if (typed.some((text) => placeholderIn(text, lists.placeholderWords))) fail("C26", "a value the person typed holds something the deploy repo would fill in");
  return problems;
}
