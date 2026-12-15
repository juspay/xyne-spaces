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

  it("refuses a cluster part with no runtime class, no list of reserved names or no address for a git host", () => {
    const { runtimeClass: _class, ...noClass } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noClass }).clusterProblems.join()).toContain("cluster.runtimeClass");
    const { reservedNames: _names, ...noNames } = TEST_PLATFORM_FILE.cluster;
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster: noNames }).clusterProblems.join()).toContain("cluster.reservedNames");
    const { address: _address, ...noAddress } = TEST_PLATFORM_FILE.cluster.gitHosts["github.com"];
    const cluster = { ...TEST_PLATFORM_FILE.cluster, gitHosts: { "github.com": noAddress } };
    expect(parseSandboxEnvironmentPlatform({ ...TEST_PLATFORM_FILE, cluster }).clusterProblems.join()).toContain("cluster.gitHosts.github.com.address");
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
    // no DNS and no open address range in either rule
    const text = JSON.stringify(rules);
    expect(text).not.toContain("kube-dns");
    expect(text).not.toContain("0.0.0.0/0");
    expect(JSON.stringify(sandbox)).not.toContain("ipBlock");
  });
});
