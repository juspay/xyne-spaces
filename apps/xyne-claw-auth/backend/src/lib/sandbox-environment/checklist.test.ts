import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseAllDocuments, stringify } from "yaml";
import { checklistProblems } from "./checklist.js";
import { ENVIRONMENT_LABEL, FINGERPRINT_ANNOTATION, generateEnvironmentFiles, type GeneratedFile } from "./generate.js";
import type { EnvironmentSettings, RepoVisibility } from "./settings.js";
import { TEST_CLUSTER, TEST_LISTS, TEST_VISIBILITY, noDiskSettings, testSettings } from "./test-fixtures.js";

/* eslint-disable @typescript-eslint/no-explicit-any -- the tests reach into generated YAML to break one thing at a time */

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function generated(settings: EnvironmentSettings = testSettings(), visibility: RepoVisibility = TEST_VISIBILITY) {
  const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility, requestId: "req-1" });
  const problems = (files: readonly GeneratedFile[] = set.files): string[] =>
    checklistProblems({ files, fingerprint: set.fingerprint, settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility });
  /** The set with one YAML file changed, and its checksum made right again: only the rule under test may speak. */
  const withObject = (file: string, change: (object: any) => void): GeneratedFile[] =>
    set.files.map((entry) => {
      if (!entry.path.endsWith(file)) return entry;
      const object = parseAllDocuments(entry.content)[0]!.toJS();
      const before = JSON.stringify(object);
      change(object);
      // an edit that no longer finds its text would test nothing
      if (JSON.stringify(object) === before) throw new Error(`the test's edit of ${file} changed nothing`);
      const content = stringify(object, { lineWidth: 0 });
      return { path: entry.path, content, sha256: sha(content) };
    });
  const withText = (file: string, change: (text: string) => string): GeneratedFile[] =>
    set.files.map((entry) => {
      if (!entry.path.endsWith(file)) return entry;
      const content = change(entry.content);
      if (content === entry.content) throw new Error(`the test's edit of ${file} changed nothing`);
      return { path: entry.path, content, sha256: sha(content) };
    });
  return { set, problems, withObject, withText };
}

const TEMPLATE = "SandboxTemplate.acme-web-workspace-template.yaml";
const BUILDER = "Job.acme-web-golden-builder.yaml";
const DISK = "PersistentVolumeClaim.acme-web-golden-pvc.yaml";
const BOOT = "ConfigMap.prebake-acme-web.yaml";
const sandbox = (object: any): any => object.spec.podTemplate.spec;
const builder = (object: any): any => object.spec.template.spec;
const setEnv = (container: any, name: string, value: string): void => {
  container.env.find((variable: any) => variable.name === name).value = value;
};
const cloneEnv = (o: any, name: string): any => builder(o).initContainers[0].env.find((variable: any) => variable.name === name);
const reposOf = (o: any): any => cloneEnv(o, "BUILD_REPOS");
const cloneScript = (o: any, change: (script: string) => string): void => {
  builder(o).initContainers[0].command[2] = change(builder(o).initContainers[0].command[2]);
};
/** testSettings' public GitHub repository, as the builder clones it: from GitHub's own address, the typed one kept as origin. */
const SHARED_LINE = "shared|release/1.x|https://github.com/acme-org/shared-lib.git|https://github.com/acme-org/shared-lib.git";
const PRIVATE_SHARED: RepoVisibility = new Map([["github.com/acme-org/shared-lib", "private"]]);
/** A main repository that is public on GitHub, so it is on the disk and extra build commands run in it. */
const publicMain = (folder?: string) => ({ url: "https://github.com/acme-org/shared-lib.git", branch: "main", access: "r" as const, ...(folder ? { folder } : {}) });
// built here so that no line of this file looks like a real token
const TOKEN_LIKE = ["gh", "p_"].join("") + "a".repeat(30);
const PRIVATE_KEY_LINE = ["-----BEGIN OPENSSH PRIV", "ATE KEY-----"].join("");

describe("security checklist for a generated set", () => {
  it("passes what the generator writes: with the package sites, with no site, and with one repository", () => {
    expect(generated().problems()).toEqual([]);
    expect(generated(testSettings({ network: "none" })).problems()).toEqual([]);
    expect(
      generated(testSettings({ repos: [{ url: "https://github.com/acme-org/shared-lib.git", branch: "main", access: "r" }], extraBuildCommands: "npm run build" })).problems(),
    ).toEqual([]);
  });

  it("passes with no image digest in sight when the deploy repo holds it", () => {
    const settings = testSettings();
    const cluster = { ...TEST_CLUSTER, images: { golden: "registry.example.net/{project_id}/{name:image_golden}" } };
    const set = generateEnvironmentFiles({ settings, lists: TEST_LISTS, cluster, visibility: TEST_VISIBILITY, requestId: "req-1" });
    expect(checklistProblems({ files: set.files, fingerprint: set.fingerprint, settings, lists: TEST_LISTS, cluster, visibility: TEST_VISIBILITY })).toEqual([]);
  });

  it("passes a set whose disk holds no repository: one private and one on Bitbucket", () => {
    const g = generated(testSettings(), PRIVATE_SHARED);
    expect(g.problems()).toEqual([]);
  });

  it("refuses a private or a Bitbucket repository on the builder's clone list, and its folder kept on the disk", () => {
    const g = generated(testSettings(), PRIVATE_SHARED);
    const rules = (files: GeneratedFile[]): string[] => g.problems(files).map((problem) => problem.slice(0, problem.indexOf(":")));
    expect(rules(g.withObject(BUILDER, (o) => (reposOf(o).value = SHARED_LINE)))).toContain("C5");
    expect(rules(g.withObject(BUILDER, (o) => (reposOf(o).value = "web|main|https://git.example.net/acme/web.git|ssh://git@ssh.git.example.net/acme/web.git")))).toContain("C5");
    expect(rules(g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "BUILD_FOLDERS", "shared")))).toContain("C24");
  });

  it("refuses a set made when GitHub said otherwise: what is on the disk is part of what was checked", () => {
    const open = generated().set;
    const problems = checklistProblems({ files: open.files, fingerprint: open.fingerprint, settings: testSettings(), lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility: PRIVATE_SHARED });
    expect(problems.some((problem) => problem.startsWith("C5: "))).toBe(true);
  });

  const broken: Array<[rule: string, what: string, files: (g: ReturnType<typeof generated>) => GeneratedFile[]]> = [
    ["C1", "a sandbox variable read from a Secret", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].env.push({ name: "X", valueFrom: { secretKeyRef: { name: "s", key: "k" } } }))],
    ["C1", "a Secret mounted in a sandbox", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).volumes.push({ name: "s", secret: { secretName: "any" } }))],
    ["C1", "a git key mounted in the build step", (g) => g.withObject(BUILDER, (o) => {
      builder(o).volumes.push({ name: "git-key", secret: { secretName: "github-key", defaultMode: 0o400, items: [{ key: "id_rsa", path: "private_key" }] } });
      builder(o).containers[0].volumeMounts.push({ name: "git-key", mountPath: "/keys", readOnly: true });
    })],
    ["C1", "a git key mounted in the clone step", (g) => g.withObject(BUILDER, (o) => {
      builder(o).volumes.push({ name: "git-key", secret: { secretName: "github-key", defaultMode: 0o400, items: [{ key: "id_rsa", path: "private_key" }] } });
      builder(o).initContainers[0].volumeMounts.push({ name: "git-key", mountPath: "/tmp/git-keys/ssh.github.com", readOnly: true });
    })],
    ["C1", "a Secret's volume on the builder, mounted nowhere", (g) => g.withObject(BUILDER, (o) => builder(o).volumes.push({ name: "s", secret: { secretName: "any" } }))],
    ["C1", "a git key in a sandbox", (g) => g.withObject(TEMPLATE, (o) => {
      sandbox(o).volumes.push({ name: "git-key-0", secret: { secretName: "github-key", defaultMode: 0o400, items: [{ key: "id_rsa", path: "private_key" }] } });
      sandbox(o).containers[0].volumeMounts.push({ name: "git-key-0", mountPath: "/tmp/git-keys/ssh.github.com", readOnly: true });
    })],
    ["C1", "the key itself in a file", (g) => g.withText("apply-notes.md", (text) => `${text}${PRIVATE_KEY_LINE}\n`)],
    ["C1", "an ssh setting in the build step", (g) => g.withObject(BUILDER, (o) => builder(o).containers[0].env.push({ name: "GIT_SSH_COMMAND", value: "ssh -i /x" }))],
    ["C1", "a token from a Secret in the clone step", (g) => g.withObject(BUILDER, (o) => builder(o).initContainers[0].env.push({ name: "GIT_TOKEN", valueFrom: { secretKeyRef: { name: "git", key: "token" } } }))],
    ["C1", "a cluster token mounted in the builder", (g) => g.withObject(BUILDER, (o) => builder(o).volumes.push({ name: "t", projected: { sources: [{ serviceAccountToken: { path: "token" } }] } }))],
    ["C1", "the clone step reading variables from another object", (g) => g.withObject(BUILDER, (o) => (builder(o).initContainers[0].envFrom = [{ configMapRef: { name: "git-settings" } }]))],
    ["C1", "the build step reading variables from another object", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].envFrom = [{ configMapRef: { name: "git-settings" } }]))],
    ["C1", "a pull secret", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).imagePullSecrets = [{ name: "regcred" }]))],
    ["C1", "a Secret object in the set", (g) => g.withObject(BOOT, (o) => (o.kind = "Secret"))],
    ["C2", "the cluster token left on in a sandbox", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).automountServiceAccountToken = true))],
    ["C2", "the cluster token not switched off in the builder", (g) => g.withObject(BUILDER, (o) => delete builder(o).automountServiceAccountToken)],
    ["C3", "an extra file in the set", (g) => [...g.set.files, { path: "acme-web/k8s/golden/sandboxes/Service.extra.yaml", content: "kind: Service\n", sha256: sha("kind: Service\n") }]],
    ["C3", "a network rule of its own", (g) => {
      const content = "apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: { name: sandbox-egress-acme-web, namespace: sandboxes }\nspec: { podSelector: {}, egress: [{}] }\n";
      return [...g.set.files, { path: "acme-web/k8s/guardrails/sandboxes/NetworkPolicy.sandbox-egress-acme-web.yaml", content, sha256: sha(content) }];
    }],
    ["C3", "lines for the gatekeeper's own config", (g) => [...g.set.files, { path: "acme-web/proxy-config-lines.txt", content: "http_port 3200 name=env-acme-web\n", sha256: sha("http_port 3200 name=env-acme-web\n") }]],
    ["C3", "a file that holds another object than its name says", (g) => g.withObject(DISK, (o) => (o.metadata.name = "other-golden-pvc"))],
    ["C4", "cluster DNS in a sandbox", (g) => g.withObject(TEMPLATE, (o) => ((sandbox(o).dnsPolicy = "ClusterFirst"), delete sandbox(o).dnsConfig))],
    ["C4", "a real name server", (g) => g.withObject(BUILDER, (o) => (builder(o).dnsConfig.nameservers = ["192.0.2.53"]))],
    ["C4", "one more address in the hosts file", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).hostAliases.push({ ip: "192.0.2.99", hostnames: ["kubernetes.default.svc"] }))],
    ["C4", "a git host's address in a sandbox", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).hostAliases.push({ ip: "198.51.100.8", hostnames: ["github.com"] }))],
    ["C4", "a git host's address in the builder", (g) => g.withObject(BUILDER, (o) => (builder(o).hostAliases = [{ ip: "198.51.100.8", hostnames: ["github.com"] }]))],
    ["C4", "a list of names to search", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).dnsConfig.searches = ["svc.cluster.local"]))],
    ["C5", "one more repository on the builder's clone list", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value += "\nother|main|https://github.com/another-org/secret-repo.git|https://github.com/another-org/secret-repo.git"))],
    ["C5", "the main repository, on Bitbucket, on the builder's clone list", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = `web|main|https://git.example.net/acme/web.git|ssh://git@ssh.git.example.net/acme/web.git\n${SHARED_LINE}`))],
    ["C5", "another branch than the profile's", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace("|release/1.x|", "|other|")))],
    ["C5", "a clone address on another host", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace("|https://github.com/acme-org/shared-lib.git|", "|https://github.example/acme-org/shared-lib.git|")))],
    ["C5", "a clone address over ssh", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace("|https://github.com/acme-org/shared-lib.git|", "|ssh://git@ssh.github.com:443/acme-org/shared-lib.git|")))],
    ["C5", "a clone address with a login", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace("|https://github.com/acme-org/shared-lib.git|", "|https://x-access-token@github.com/acme-org/shared-lib.git|")))],
    ["C5", "a clone address over plain http", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace("|https://github.com/acme-org/shared-lib.git|", "|http://github.com/acme-org/shared-lib.git|")))],
    ["C5", "another address left on the disk than the request's", (g) => g.withObject(BUILDER, (o) => (reposOf(o).value = reposOf(o).value.replace(/\|https:\/\/github\.com\/acme-org\/shared-lib\.git$/, "|https://github.example/acme-org/shared-lib.git")))],
    ["C5", "a clone that goes out through the sandboxes' port", (g) => g.withObject(BUILDER, (o) => (cloneEnv(o, "BUILD_GIT_PROXY").value = "192.0.2.12:3130"))],
    ["C5", "a clone script that follows redirects", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("-c http.followRedirects=false", "-c http.followRedirects=true")))],
    ["C5", "a clone script that goes out another way", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace(' -c "http.proxy=http://$BUILD_GIT_PROXY"', "")))],
    ["C5", "a clone script that writes a saved login", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace('cd "$HOME"\n', 'printf "machine github.com login x password y\\n" > "$HOME/.netrc"\ncd "$HOME"\n')))],
    ["C5", "a clone script that asks a host for its ssh key", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace('cd "$HOME"\n', 'ssh-keyscan github.com > /dev/null\ncd "$HOME"\n')))],
    ["C5", "a clone script that calls an address of its own", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace('cd "$HOME"\n', 'curl -s https://example.com/x > /dev/null\ncd "$HOME"\n')))],
    ["C1", "a second file from the CA's ConfigMap", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).volumes[1].configMap.items.push({ key: "token", path: "token" }))],
    ["C5", "a sandbox whose git reaches one host directly", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "GIT_CONFIG_VALUE_4", "https://github.example/"))],
    ["C5", "a sandbox whose git does not send a Bitbucket server's ssh addresses to the gateway", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "GIT_CONFIG_VALUE_0", "ssh://git@git.example.net/"))],
    ["C5", "a sandbox whose git keeps /scm/ in the path it asks the gateway for", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "GIT_CONFIG_VALUE_1", "https://git.example.net/"))],
    ["C5", "a sandbox whose git trusts another certificate", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "GIT_SSL_CAINFO", "/etc/ssl/certs/ca-certificates.crt"))],
    ["C5", "one more git setting in a sandbox", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].env.push({ name: "GIT_SSL_NO_VERIFY", value: "1" }))],
    ["C5", "one more variable on the clone step", (g) => g.withObject(BUILDER, (o) => builder(o).initContainers[0].env.push({ name: "GIT_ASKPASS", value: "/bin/echo" }))],
    ["C5", "a clone script with a saved-login helper", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("-c credential.helper= ", "-c credential.helper=store ")))],
    ["C5", "a clone script that allows every transport", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("protocol.allow=never", "protocol.allow=always")))],
    ["C5", "a clone script that runs the repository's hooks", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace(" -c core.hooksPath=/dev/null", "")))],
    ["C5", "a clone script that turns a setting back on afterwards", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace('git_https clone --depth=1', 'git_https -c protocol.allow=always clone --depth=1')))],
    ["C5", "a clone script that calls git directly", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace('git_https clone --depth=1', 'git clone --depth=1')))],
    ["C5", "a clone script that reads a user git config", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace(" GIT_CONFIG_GLOBAL=/dev/null", "")))],
    ["C5", "a clone script that sets a git variable", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("cd \"$HOME\"\n", 'export GIT_CONFIG_PARAMETERS="\'protocol.allow=always\'"\ncd "$HOME"\n')))],
    ["C5", "a clone script that allows ssh as well", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("-c protocol.https.allow=always", "-c protocol.https.allow=always -c protocol.ssh.allow=always")))],
    ["C5", "a clone script that allows plain http as well", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("-c protocol.https.allow=always", "-c protocol.https.allow=always -c protocol.http.allow=always")))],
    ["C5", "a clone script that gives git another ssh", (g) => g.withObject(BUILDER, (o) => cloneScript(o, (script) => script.replace("cd \"$HOME\"\n", 'export GIT_SSH_COMMAND="ssh -i /k"\ncd "$HOME"\n')))],
    ["C5", "a build script that fetches code", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].command[2] += "\ngit clone https://example.com/x.git\n"))],
    ["C5", "a boot script that fetches code", (g) => g.withObject(BOOT, (o) => (o.data["prebake.sh"] += "\ngit fetch origin\n"))],
    ["C5", "a second step before the build", (g) => g.withObject(BUILDER, (o) => builder(o).initContainers.push({ ...builder(o).initContainers[0], name: "more" }))],
    ["C7", "a port the request does not name", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].ports.push({ containerPort: 5432 }))],
    ["C7", "a port of the node", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].ports[0].hostPort = 8888))],
    ["C8", "another namespace", (g) => g.withObject(TEMPLATE, (o) => (o.metadata.namespace = "default"))],
    ["C8", "a named service account", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).serviceAccountName = "runner"))],
    ["C8", "no runtime class", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).runtimeClassName)],
    ["C8", "other machines", (g) => g.withObject(BUILDER, (o) => (builder(o).nodeSelector = { "example.com/pool": "default-pool" }))],
    ["C8", "no choice of machines", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).nodeSelector)],
    ["C8", "a template under another name than the profile's", (g) => g.withObject(TEMPLATE, (o) => (o.metadata.name = "kata-workspace-template"))],
    ["C9", "a build step whose failure is swallowed", (g) => g.withObject(BUILDER, (o) => {
      builder(o).containers[0].command[2] = builder(o).containers[0].command[2].replace("pnpm install --frozen-lockfile;", "pnpm install --frozen-lockfile || true;");
    })],
    ["C9", "a script that does not stop on a failure", (g) => g.withObject(BUILDER, (o) => {
      builder(o).initContainers[0].command[2] = builder(o).initContainers[0].command[2].replace("set -euo pipefail\n", "");
    })],
    ["C9", "a template that starts from another snapshot", (g) => g.withObject(TEMPLATE, (o) => (o.spec.volumeClaimTemplates[0].spec.dataSource.name = "other-golden-snap-v1"))],
    ["C10", "a token in a variable", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", TOKEN_LIKE))],
    ["C11", "a privileged sandbox", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.privileged = true))],
    ["C11", "a sandbox that runs as root", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.runAsUser = 0))],
    ["C11", "a builder that may gain privileges", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].securityContext.allowPrivilegeEscalation = true))],
    ["C11", "an added capability", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.capabilities.add = ["NET_ADMIN"]))],
    ["C11", "a path of the node", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).volumes.push({ name: "node", hostPath: { path: "/" } }))],
    ["C11", "the node's network", (g) => g.withObject(BUILDER, (o) => (builder(o).hostNetwork = true))],
    ["C12", "service links left on", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).enableServiceLinks)],
    ["C13", "an image named by a tag", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].image = "registry.example.net/workspace:latest"))],
    ["C13", "another image, by digest", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].image = `registry.example.net/other@sha256:${"b".repeat(64)}`))],
    ["C14", "nix signature checks off", (g) => g.withObject(TEMPLATE, (o) => {
      const nix = sandbox(o).containers[0].env.find((variable: any) => variable.name === "NIX_CONFIG");
      nix.value = nix.value.replace("require-sigs = true", "require-sigs = false");
    })],
    ["C14", "one more nix cache", (g) => g.withObject(BUILDER, (o) => {
      builder(o).containers[0].env.find((variable: any) => variable.name === "NIX_CONFIG").value += "extra-substituters = http://192.0.2.5\n";
    })],
    ["C15", "a second HTTPS_PROXY", (g) => g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].env.push({ name: "HTTPS_PROXY", value: "http://192.0.2.77:8080" }))],
    ["C15", "npm pointed at another registry", (g) => g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "NPM_CONFIG_REGISTRY", "https://registry.example.org/"))],
    ["C15", "the proxy variable pointed at another port", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "HTTPS_PROXY", "http://192.0.2.12:3128"))],
    ["C15", "a sandbox with the package sites on the builders' port", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "HTTPS_PROXY", "http://192.0.2.12:3134"))],
    ["C15", "the build step on the sandboxes' port", (g) => g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "https_proxy", "http://192.0.2.12:3130"))],
    ["C15", "no proxy variable at all", (g) => g.withObject(TEMPLATE, (o) => (sandbox(o).containers[0].env = sandbox(o).containers[0].env.filter((variable: any) => variable.name !== "http_proxy")))],
    ["C15", "one more address called without the proxy", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "NO_PROXY", "localhost,127.0.0.1,::1,.svc,.svc.cluster.local,.cluster.local,{name:git_gateway},.example.org"))],
    ["C15", "the git gateway called directly by the builder", (g) => g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "no_proxy", "localhost,127.0.0.1,::1,.svc,.svc.cluster.local,.cluster.local,169.254.169.254,{name:git_gateway}"))],
    ["C15", "a sandbox that a claim may add variables to", (g) => g.withObject(TEMPLATE, (o) => (o.spec.envVarsInjectionPolicy = "Allowed"))],
    ["C17", "no limit on what it may write to its node's disk", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).containers[0].resources.limits["ephemeral-storage"])],
    ["C17", "no memory limit", (g) => g.withObject(TEMPLATE, (o) => delete sandbox(o).containers[0].resources.limits.memory)],
    ["C17", "no limits on the clone step", (g) => g.withObject(BUILDER, (o) => delete builder(o).initContainers[0].resources.limits)],
    ["C18", "no maximum build time", (g) => g.withObject(BUILDER, (o) => delete o.spec.activeDeadlineSeconds)],
    ["C18", "a builder Job that removes itself", (g) => g.withObject(BUILDER, (o) => (o.spec.ttlSecondsAfterFinished = 3600))],
    ["C19", "a port on the builder", (g) => g.withObject(BUILDER, (o) => (builder(o).containers[0].ports = [{ containerPort: 9000 }]))],
    ["C20", "a file changed after its checksum was taken", (g) => g.set.files.map((file) => (file.path.endsWith(TEMPLATE) ? { ...file, content: `${file.content}\n# edited\n` } : file))],
    ["C20", "a file from another set", (g) => g.withObject(TEMPLATE, (o) => (o.metadata.annotations[FINGERPRINT_ANNOTATION] = "0".repeat(64)))],
    ["C21", "network management left to the controller", (g) => g.withObject(TEMPLATE, (o) => delete o.spec.networkPolicyManagement)],
    ["C22", "no environment label on the sandbox pod", (g) => g.withObject(TEMPLATE, (o) => delete o.spec.podTemplate.metadata.labels[ENVIRONMENT_LABEL])],
    ["C22", "no builder label on the builder pod", (g) => g.withObject(BUILDER, (o) => delete o.spec.template.metadata.labels["app.kubernetes.io/component"])],
    ["C22", "no egress class on the sandbox pod: the cluster's rule for name lookups would select it", (g) => g.withObject(TEMPLATE, (o) => delete o.spec.podTemplate.metadata.labels["example.com/egress"])],
    ["C22", "another class's label on the sandbox pod", (g) => g.withObject(TEMPLATE, (o) => (o.spec.podTemplate.metadata.labels["example.com/egress"] = "bake"))],
    ["C22", "the other sandbox class than the request's choice", (g) => g.withObject(TEMPLATE, (o) => (o.spec.podTemplate.metadata.labels["example.com/egress"] = "git"))],
    ["C22", "a sandbox's class on the builder pod", (g) => g.withObject(BUILDER, (o) => (o.spec.template.metadata.labels["example.com/egress"] = "ws"))],
    ["C22", "a label that a shared network rule selects by", (g) => g.withObject(BUILDER, (o) => (o.spec.template.metadata.labels.app = "sandbox-router"))],
    ["C24", "one more folder kept on the disk", (g) => g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "BUILD_FOLDERS", "shared other"))],
    ["C24", "the folder of a repository that is not on the disk kept on it", (g) => g.withObject(BUILDER, (o) => setEnv(builder(o).containers[0], "BUILD_FOLDERS", "web shared"))],
    ["C24", "extra build commands in a main repository that is not on the disk", (g) => g.withObject(BUILDER, (o) => builder(o).containers[0].env.push({ name: "EXTRA_BUILD_COMMANDS", value: "npm run build" }))],
    ["C24", "no folder check after the last build command", (g) => g.withObject(BUILDER, (o) => {
      const script: string = builder(o).containers[0].command[2];
      builder(o).containers[0].command[2] = script.slice(0, script.lastIndexOf("only_listed_folders\n")) + script.slice(script.lastIndexOf("only_listed_folders\n") + "only_listed_folders\n".length);
    })],
    ["C24", "a builder that writes to another disk", (g) => g.withObject(BUILDER, (o) => (builder(o).volumes[0].persistentVolumeClaim.claimName = "other-golden-pvc"))],
    ["C26", "a value for the deploy repo to fill in, in a variable", (g) => g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", "{sql_ip:main}"))],
    ["C26", "the platform's own word with another key", (g) => g.withObject(BUILDER, (o) => builder(o).containers[0].env.unshift({ name: "X", value: "x{name:other}" }))],
  ];

  it.each(broken)("%s refuses %s", (rule, _what, files) => {
    const g = generated();
    const problems = g.problems(files(g));
    // an edited script is also refused by its checksum; the rule itself must see it too
    expect(problems.filter((problem) => problem.startsWith(`${rule}: `) && !problem.endsWith("is not the reviewed one"))).not.toEqual([]);
  });

  const openings: Array<[what: string, file: string, change: (object: any) => void]> = [
    ["a volume of another kind on the builder", BUILDER, (o) => builder(o).volumes.push({ name: "x", csi: { driver: "secrets-store.csi.k8s.io" } })],
    ["another ConfigMap in the build step", BUILDER, (o) => {
      builder(o).volumes.push({ name: "x", configMap: { name: "other" } });
      builder(o).containers[0].volumeMounts.push({ name: "x", mountPath: "/x" });
    }],
    ["the clone step's home in the build step", BUILDER, (o) => builder(o).containers[0].volumeMounts.push({ name: "clone-home", mountPath: "/x" })],
    ["a clone step that runs git in a folder left on the disk", BUILDER, (o) => cloneScript(o, (script) => script.replace('    rm -rf -- "$WORKSPACE/$folder"\n', ""))],
    ["a clone step that goes on after a repository could not be cloned", BUILDER, (o) => cloneScript(o, (script) => script.replace("could not be cloned\"; exit 1;", "could not be cloned\"; break;"))],
    ["a clone step that mounts another folder", BUILDER, (o) => builder(o).initContainers[0].volumeMounts.push({ name: "workspace", mountPath: "/x" })],
    ["a build that looks for fewer key files", BUILDER, (o) => (builder(o).containers[0].command[2] = builder(o).containers[0].command[2].replace("-name id_rsa -o ", ""))],
    ["variables from another object in the clone step", BUILDER, (o) => (builder(o).initContainers[0].envFrom = [{ configMapRef: { name: "x" } }])],
    ["a host port on the clone step", BUILDER, (o) => (builder(o).initContainers[0].ports = [{ containerPort: 1, hostPort: 1 }])],
    ["no system call filter", TEMPLATE, (o) => (sandbox(o).containers[0].securityContext.seccompProfile.type = "Unconfined")],
    ["group 0", TEMPLATE, (o) => (sandbox(o).securityContext = { fsGroup: 0 })],
    ["one process space for the pod", TEMPLATE, (o) => (sandbox(o).shareProcessNamespace = true)],
    ["a command at start", TEMPLATE, (o) => (sandbox(o).containers[0].lifecycle = { postStart: { exec: { command: ["sh"] } } })],
    ["a readiness check that runs a command", TEMPLATE, (o) => (sandbox(o).containers[0].readinessProbe = { exec: { command: ["sh"] } })],
    ["a second ConfigMap in the sandbox", TEMPLATE, (o) => sandbox(o).volumes.push({ name: "x", configMap: { name: "other" } })],
    ["another ConfigMap as the boot script", TEMPLATE, (o) => (sandbox(o).volumes[0].configMap.name = "other")],
    ["a bigger disk of another class", DISK, (o) => (o.spec = { ...o.spec, storageClassName: "x", resources: { requests: { storage: "9999Gi" } } })],
    ["a priority class", TEMPLATE, (o) => (sandbox(o).priorityClassName = "system-node-critical")],
    ["a CPU limit that is not the chosen size", TEMPLATE, (o) => (sandbox(o).containers[0].resources.limits.cpu = "1000")],
    ["a value Kubernetes would fill in", TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", "$(HOSTNAME)")],
    ["a boot script that does more", BOOT, (o) => (o.data["prebake.sh"] += "id\n")],
  ];
  it.each(openings)("refuses %s", (_what, file, change) => {
    const g = generated();
    expect(g.problems(g.withObject(file, change))).not.toEqual([]);
  });

  it("does not refuse legal requests: odd folder names, typed dollar signs, nothing optional", () => {
    const repo = (folder: string) => ({ url: "https://github.com/acme-org/shared-lib.git", branch: "feature/a.b-c", folder, access: "r" as const });
    for (const folder of ["curl", "node-wget", "wget.js", "no", "a.b_c"]) expect(generated(testSettings({ repos: [repo(folder)] })).problems()).toEqual([]);
    const typed = "echo $$ $(id) ${HOME} 'a' \"b\"\nünï ✓";
    expect(generated(testSettings({ repos: [publicMain()], extraBuildCommands: typed, env: [{ name: "N", value: "$(X) $$" }] })).problems()).toEqual([]);
    expect(generated(testSettings({ ports: {}, env: [], steps: [], warmCount: 0 })).problems()).toEqual([]);
  });

  it("refuses a set made for the other network: with no site asked for, no class or port that reaches one", () => {
    const open = generated().set;
    const settings = testSettings({ network: "none" });
    const problems = checklistProblems({ files: open.files, fingerprint: open.fingerprint, settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility: TEST_VISIBILITY });
    for (const rule of ["C15", "C22"]) expect([rule, problems.some((problem) => problem.startsWith(`${rule}: `))]).toEqual([rule, true]);
  });

  it("refuses settings whose own text holds something the deploy repo fills in, even if they got past the form", () => {
    const problems = generated(testSettings({ repos: [publicMain()], extraBuildCommands: "curl http://{sql_ip:main}/" })).problems();
    expect(problems.filter((problem) => problem.startsWith("C26: "))).toHaveLength(2);
    expect(generated(testSettings({ repos: [publicMain()], extraBuildCommands: "echo {name:git_gateway}" })).problems().join()).toContain("a value the person typed holds something");
  });

  it("covers every rule of the list that can be read from a file", () => {
    const covered = new Set(broken.map(([rule]) => rule));
    const all = Array.from({ length: 26 }, (_, index) => `C${index + 1}`);
    // C6 and C16 (a set's own proxy ports and sites), C23 and C25 are no longer rules
    expect(all.filter((rule) => !covered.has(rule))).toEqual(["C6", "C16", "C23", "C25"]);
  });

  it("never repeats a variable's value or a repository address in a problem", () => {
    const g = generated();
    const problems = g.problems(g.withObject(TEMPLATE, (o) => setEnv(sandbox(o).containers[0], "APP_MODE", TOKEN_LIKE))).join("\n");
    expect(problems).not.toContain(TOKEN_LIKE);
    expect(problems).not.toContain("acme-org");
  });

  it("no pod is told where a git host is, and every pod names the runtime class", () => {
    const { set } = generated();
    const read = (file: string): any => parseAllDocuments(set.files.find((entry) => entry.path.endsWith(file))!.content)[0]!.toJS();
    expect([builder(read(BUILDER)).hostAliases, sandbox(read(TEMPLATE)).hostAliases]).toEqual([undefined, [{ ip: "127.0.0.1", hostnames: ["localhost"] }]]);
    expect(JSON.stringify(set.files)).not.toMatch(/198\.51\.100\./);
    // in a sandbox the host's ssh name stands once: as the start of an address git sends to the gateway instead
    const template = set.files.find((file) => file.path.endsWith(TEMPLATE))!.content;
    expect(template.match(/.*ssh\.git\.example\.net.*/g)!.map((line) => line.trim())).toEqual(["value: ssh://git@ssh.git.example.net/"]);
    expect(sandbox(read(TEMPLATE)).containers[0].env).toContainEqual({ name: "GIT_CONFIG_VALUE_0", value: "ssh://git@ssh.git.example.net/" });
    expect(builder(read(BUILDER)).runtimeClassName).toBe("sandbox-vm");
    expect(sandbox(read(TEMPLATE)).runtimeClassName).toBe("sandbox-vm");
  });

  it("says so, instead of throwing, when a file cannot be read", () => {
    const g = generated();
    expect(g.problems(g.withText(TEMPLATE, () => "kind: [unclosed\n"))).not.toEqual([]);
  });
});

describe("security checklist for a set with no pre-built disk", () => {
  const rules = (problems: string[]): string[] => problems.map((problem) => problem.slice(0, problem.indexOf(":")));

  it("passes what the generator writes, whatever GitHub says: there is no disk for a repository to be on", () => {
    expect(generated(noDiskSettings()).problems()).toEqual([]);
    expect(generated(noDiskSettings({ network: "none" }), new Map()).problems()).toEqual([]);
    expect(generated(noDiskSettings({ steps: [{ type: "install", packages: ["."] }] }), PRIVATE_SHARED).problems()).toEqual([]);
  });

  it("refuses a disk given to its sandboxes, as a claim of the template or a mount", () => {
    const g = generated(noDiskSettings());
    const claim = { metadata: { name: "workspace" }, spec: { accessModes: ["ReadWriteOnce"], storageClassName: "fast-disk", resources: { requests: { storage: "60Gi" } } } };
    expect(rules(g.problems(g.withObject(TEMPLATE, (o) => (o.spec.volumeClaimTemplates = [claim]))))).toContain("C9");
    expect(rules(g.problems(g.withObject(TEMPLATE, (o) => sandbox(o).containers[0].volumeMounts.push({ name: "workspace", mountPath: "/home/nixuser/workspace" }))))).toContain("C1");
    expect(rules(g.problems(g.withObject(TEMPLATE, (o) => sandbox(o).volumes.push({ name: "workspace", emptyDir: {} }))))).toContain("C1");
  });

  it("refuses a set that holds a disk, a builder or a snapshot, or the files of a set with one", () => {
    const g = generated(noDiskSettings());
    const withDisk = generated(testSettings()).set.files;
    for (const kind of ["PersistentVolumeClaim", "Job", "VolumeSnapshot"]) {
      const extra = withDisk.find((file) => file.path.includes(`/${kind}.`))!;
      expect(rules(g.problems([...g.set.files, extra])), kind).toContain("C3");
    }
    // the files of the same request with a disk, checked as a request with none
    const settings = noDiskSettings();
    const problems = checklistProblems({ files: withDisk, fingerprint: g.set.fingerprint, settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility: TEST_VISIBILITY });
    expect(rules(problems)).toEqual(expect.arrayContaining(["C3", "C1"]));
  });

  it("refuses a request with no pre-built disk that names a disk size or extra build commands", () => {
    const { set } = generated(noDiskSettings());
    for (const odd of [{ diskSize: "60Gi" }, { extraBuildCommands: "npm run build" }]) {
      const settings = noDiskSettings(odd);
      expect(rules(checklistProblems({ files: set.files, fingerprint: set.fingerprint, settings, lists: TEST_LISTS, cluster: TEST_CLUSTER, visibility: TEST_VISIBILITY }))).toContain("C24");
    }
  });
});
