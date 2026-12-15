import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { BUILDER_LABEL, ENVIRONMENT_LABEL } from "./generate.js";
import { parseSandboxEnvironmentPlatform } from "./platform.js";
import { TEST_PLATFORM_FILE } from "./test-fixtures.js";

const folder = new URL("../../../../../../claw-deployments/kata-infra/generated-environments/", import.meta.url);
const json = async (file: string): Promise<unknown> => JSON.parse(await readFile(new URL(file, folder), "utf8"));

describe("the platform file that ships in this repo", () => {
  it("offers the form, and generates nothing until an operator fills in the cluster part", async () => {
    const platform = parseSandboxEnvironmentPlatform(await json("platform.json"));
    expect(platform.listProblems).toEqual([]);
    expect(platform.lists).not.toBeNull();
    expect(platform.cluster).toBeNull();
    expect(platform.clusterProblems).not.toEqual([]);
  });

  it("the example of a filled-in file is one this code accepts", async () => {
    const { _about: _note, ...example } = (await json("platform.example.json")) as Record<string, unknown>;
    const platform = parseSandboxEnvironmentPlatform(example);
    expect([...platform.listProblems, ...platform.clusterProblems]).toEqual([]);
    expect(platform.cluster).not.toBeNull();
  });

  it("refuses a cluster part with no runtime class, no list of reserved names, no git host or no build-note lifetime", () => {
    const { runtimeClass: _class, ...noClass } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noClass }).clusterProblems.join()).toContain("cluster.runtimeClass");
    const { reservedNames: _names, ...noNames } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noNames }).clusterProblems.join()).toContain("cluster.reservedNames");
    const problemsWith = (cluster: Record<string, unknown>): string => parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster }).clusterProblems.join();
    expect(problemsWith({ ...TEST_PLATFORM_FILE.cluster, gatewayGitHosts: [] })).toContain("cluster.gatewayGitHosts");
    const { buildNoteDays: _days, ...noDays } = TEST_PLATFORM_FILE.cluster;
    expect(problemsWith(noDays)).toContain("cluster.buildNoteDays");
    // no note may work longer than the library allows (366 days), and none for less than a day
    expect(problemsWith({ ...TEST_PLATFORM_FILE.cluster, buildNoteDays: 367 })).toContain("cluster.buildNoteDays");
    expect(problemsWith({ ...TEST_PLATFORM_FILE.cluster, buildNoteDays: 0 })).toContain("cluster.buildNoteDays");
    expect(problemsWith({ ...TEST_PLATFORM_FILE.cluster, buildNoteDays: 366 })).toBe("");
    // the old git-key settings are refused by name, so a file that still has them says so
    const { gatewayGitHosts: _hosts, ...noHosts } = TEST_PLATFORM_FILE.cluster;
    const old = problemsWith({ ...noHosts, gitHosts: { "github.com": { sshHost: "github.com", secretName: "github-key" } } });
    expect(old).toContain("gitHosts");
    expect(old).toContain("cluster.gatewayGitHosts");
  });

  it("refuses a proxy with no pod labels: an empty selector would open its port to every pod", () => {
    const { services } = TEST_PLATFORM_FILE.cluster;
    const cluster = { ...TEST_PLATFORM_FILE.cluster, services: { ...services, proxy: { ...services.proxy, podLabels: {} } } };
    const platform = parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster });
    expect(platform.clusterProblems.join()).toContain("cluster.services.proxy.podLabels");
    expect(platform.cluster).toBeNull();
  });
});

describe("the fixed network rules for generated environments", () => {
  it("select exactly the labels a generated pod carries, and a builder accepts no connection", async () => {
    const docs = parseAllDocuments(await readFile(new URL("00-fixed-networkpolicy.yaml", folder), "utf8")).map((doc) => doc.toJS());
    const rules = docs.filter((doc) => doc !== null);
    expect(rules.map((rule) => rule.metadata.name)).toEqual(["generated-environment-sandbox", "generated-environment-builder"]);
    const [sandbox, builder] = rules;
    expect(sandbox.spec.podSelector.matchExpressions).toEqual([
      { key: ENVIRONMENT_LABEL, operator: "Exists" },
      { key: BUILDER_LABEL, operator: "DoesNotExist" },
    ]);
    expect(builder.spec.podSelector).toEqual({ matchLabels: { [BUILDER_LABEL]: "true" } });
    for (const rule of rules) expect(rule.spec.policyTypes).toEqual(["Ingress", "Egress"]);
    expect(builder.spec.ingress).toEqual([]);
    // a builder holds no git key and fetches through the git gateway: its one other way out is the gateway's port
    expect(builder.spec.egress).toContainEqual({
      to: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "GIT_GATEWAY_OWN_NAMESPACE" } }, podSelector: { matchLabels: { app: "git-gateway" } } }],
      ports: [{ port: 8080, protocol: "TCP" }],
    });
    expect(builder.spec.egress).toHaveLength(2);
    expect(JSON.stringify(builder)).not.toContain("ipBlock");
    expect(JSON.stringify(builder)).not.toContain('"port":22');
    // no DNS and no open address range in either rule
    const text = JSON.stringify(rules);
    expect(text).not.toContain("kube-dns");
    expect(text).not.toContain("0.0.0.0/0");
    expect(JSON.stringify(sandbox)).not.toContain("ipBlock");
  });
});
