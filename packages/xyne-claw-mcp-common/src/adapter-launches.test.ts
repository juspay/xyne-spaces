/** Checks every code-defined stdio adapter's launch against the MCP service launch policy. */
import { describe, expect, it, vi } from "vitest";
import { checkLaunch, policyFromEnv } from "./launch-policy.js";

// The Bitbucket adapter launches only against the deployment's server (BITBUCKET_BASE_URL).
vi.hoisted(() => {
  process.env["BITBUCKET_BASE_URL"] = "https://bitbucket.example.net";
});

const { STATIC_ADAPTERS } = await import("xyne-claw-shared/mcp/connectors/static-adapters");

const policy = policyFromEnv({});

// Enough fields for every stdio adapter's buildCommand to produce a command.
const DUMMY_CREDENTIALS: Record<string, unknown> = new Proxy(
  {
    keyFile: JSON.stringify({ type: "service_account", project_id: "p", private_key: "k", client_email: "e@x" }),
    url: "https://example.com",
    host: "example.com",
    domain: "example.com",
    port: "8123",
    connectionString: "mongodb://example.com/db",
  },
  { get: (target, prop: string) => (prop in target ? target[prop as keyof typeof target] : "dummy") },
);

function stdioLaunches() {
  return Object.entries(STATIC_ADAPTERS).flatMap(([type, adapter]) => {
    if (adapter.transport !== "stdio") return [];
    return [{ type, ...adapter.buildCommand(DUMMY_CREDENTIALS) }];
  });
}

describe("adapter launches vs the MCP service launch policy", () => {
  it("allows the launch command of every code-defined stdio adapter", () => {
    const refused: string[] = [];
    for (const { type, ...launch } of stdioLaunches()) {
      const reason = checkLaunch({ transport: "stdio", ...launch }, policy);
      if (reason) refused.push(`${type}: ${reason}`);
    }
    expect(refused).toEqual([]);
  });

  it.each([
    ["grafana", { url: "http://10.0.0.1:3000" }],
    ["clickhouse", { host: "10.0.0.1" }],
    ["clickhouse", { host: "http://ok.example.com@10.0.0.1/" }],
    ["databricks", { host: "10.0.0.1" }],
    ["shopify", { domain: "10.0.0.1/x?" }],
    ["mongodb", { connectionString: "mongodb://ok.example.com,10.0.0.1:27017/db" }],
    ["mongodb", { connectionString: "mongodb://a/b@10.0.0.1/db" }],
  ])("%s declares the address in its credentials: %j is refused", (type, credentials) => {
    const adapter = STATIC_ADAPTERS[type]!;
    if (adapter.transport !== "stdio") throw new Error(type);
    expect(checkLaunch({ transport: "stdio", ...adapter.buildCommand(credentials) }, policy)).toMatch(/^address: /);
  });

  it("a MongoDB connection string that names a proxy, or isn't one, starts nothing", () => {
    const mongodb = STATIC_ADAPTERS["mongodb"]!;
    if (mongodb.transport !== "stdio") throw new Error("mongodb");
    for (const connectionString of ["mongodb://ok.example.com/?proxyHost=10.0.0.1", "mongodb://ok.example.com/?proxy%48ost=10.0.0.1", "mongodb://ok.example.com/?proxy\tHost=10.0.0.1", "mongodb+srv://ok.example.com/?srvServiceName=x", "mongodb://ok.example.com/?authMechanism=MONGODB-OIDC", "mongodb://ok.example.com/?tlsCAFile=/etc/hosts", "mongodb://user:p@ss@ok.example.com/db", "--help", ""]) {
      expect(() => mongodb.buildCommand({ connectionString }), connectionString).toThrow(/MongoDB connection string/);
    }
  });
});
