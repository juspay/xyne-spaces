import { describe, expect, it } from "vitest";
import { parseEnvironmentSettings } from "./settings.js";
import { TEST_LISTS, testSettings } from "./test-fixtures.js";

const problems = (overrides: Record<string, unknown>): string[] => {
  const result = parseEnvironmentSettings({ ...testSettings(), ...overrides }, TEST_LISTS);
  return result.ok ? [] : result.problems;
};

describe("a request's settings", () => {
  it("takes every step the form can make, with its empty optional fields", () => {
    const steps = [
      { type: "install", packages: ["postgres"] },
      { type: "install", packages: [], cmd: "" },
      { type: "services", cmd: "docker compose up -d" },
      { type: "run", label: "migrate", cmd: "npm run migrate", cwd: "" },
      { type: "devserver", name: "web", cmd: "npm run dev", cwd: "/workspace/web" },
    ];
    expect(problems({ steps })).toEqual([]);
  });

  it("refuses a step field the form does not have: the reviewer would never be shown it", () => {
    expect(problems({ steps: [{ type: "services", cmd: "true", healthCheck: { cmd: "id" } }] })).not.toEqual([]);
    expect(problems({ steps: [{ type: "run", label: "a", cmd: "true", before: "id" }] })).not.toEqual([]);
  });

  it("refuses text the database cannot store, wherever it is, and names the field", () => {
    expect(problems({ description: "a\u0000b" })).toEqual(["description: holds a character that cannot be stored"]);
    expect(problems({ displayName: "x\ud800" })).toEqual(["displayName: holds a character that cannot be stored"]);
    expect(problems({ steps: [{ type: "services", cmd: "a\u0000" }] })).toEqual(["steps.0.cmd: holds a character that cannot be stored"]);
    expect(problems({ description: "ünï ✓ 🙂" })).toEqual([]);
  });

  it.each(["kubernetes.default", "kube-dns.kube-system", "x.svc", "10.0.0.1.nip.io", "app-10-0-0-1.example.com", "a.sslip.io", "metadata.google.internal"])("refuses the inside name %s as a site", (domain) => {
    expect(problems({ internet: { packageManagers: false, domains: [domain] } })).not.toEqual([]);
  });

  it.each(["packages.example.com", "s3.eu-west-1.amazonaws.com", "v1-2-3.docs.example.com", "default.example.com"])("takes the outside site %s", (domain) => {
    expect(problems({ internet: { packageManagers: false, domains: [domain] } })).toEqual([]);
  });

  it.each(["SHELLOPTS", "GLOBIGNORE", "PS4", "YARN_NPM_REGISTRY_SERVER", "COREPACK_NPM_REGISTRY", "PIP_INDEX_URL", "GOPROXY", "CARGO_HTTP_PROXY"])("keeps the variable name %s for the platform", (name) => {
    expect(problems({ env: [{ name, value: "x" }] })).not.toEqual([]);
  });
});
