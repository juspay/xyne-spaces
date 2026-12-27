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
    port: "8123",
    connectionString: "mongodb+srv://example.com/db",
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
    for (const { type, cmd, args, env, files } of stdioLaunches()) {
      const reason = checkLaunch({ transport: "stdio", cmd, args, env, ...(files ? { files } : {}) }, policy);
      if (reason) refused.push(`${type}: ${reason}`);
    }
    expect(refused).toEqual([]);
  });

  const refusal = (type: string, credentials: Record<string, unknown>, p = policy) => {
    const adapter = STATIC_ADAPTERS[type]!;
    if (adapter.transport !== "stdio") throw new Error(type);
    return checkLaunch({ transport: "stdio", ...adapter.buildCommand({ token: "t", ...credentials }) }, p);
  };

  it.each([
    ["grafana", { url: "http://grafana.example.com" }],
    ["grafana", { url: " HTTP://grafana.example.com" }],
    ["databricks", { host: "http://dbc.example.com" }],
    ["mongodb", { connectionString: "mongodb://u:p@db.example.com:27017/app" }],
    ["mongodb", { connectionString: "mongodb://db.example.com/app?tls=true&ssl=false" }],
    ["mongodb", { connectionString: "mongodb+srv://db.example.com/app?TLS=false" }],
    ["mongodb", { connectionString: "mongodb://db.example.com/app?tls=true&tlsAllowInvalidCertificates=true" }],
    ["mongodb", { connectionString: "mongodb+srv://db.example.com/?tlsInsecure=true" }],
    ["clickhouse", { host: "db.example.com", port: "8123", secure: "false" }],
    ["clickhouse", { host: "db.example.com", verify: " False" }],
  ])("%s starts only over TLS: %j", (type, credentials) => {
    expect(refusal(type, credentials)).toMatch(/^address: /);
    // A host the deployment lists may be reached without it, as an http launch's.
    expect(refusal(type, credentials, policyFromEnv({ MCP_ALLOWED_HTTP_HOSTS: "example.com" }))).toBeNull();
  });

  it.each(["db.example.com/app", "mongodb:db.example.com", "mongodb://db.example.com/app?tls=true#x", "mongodb://db.example.com/app?x=1\t&tls=true", "mongodb+srv://a b@db.example.com/", "mongodb+srv://db.example.com/\u0000"])(
    "mongodb starts only with a connection string: %j",
    (connectionString) => expect(refusal("mongodb", { connectionString }, policyFromEnv({ MCP_ALLOWED_HTTP_HOSTS: "example.com" }))).toBe("address: a MongoDB connection string starts with mongodb:// or mongodb+srv:// and has no spaces, line breaks or #; write a space as %20"),
  );

  it.each([
    ["grafana", { url: "\u0001http://grafana.example.com" }, "address: no control characters or line breaks"],
    ["grafana", { url: "ht\ttp://grafana.example.com" }, "address: no control characters or line breaks"],
    ["databricks", { host: "https://dbc.exa\nmple.com" }, "address: no control characters or line breaks"],
    ["mongodb", { connectionString: "mongodb://u:p@db.example.net@db.example.com/?tls=true" }, "address: a MongoDB connection string has one @, before its hosts; write one in a user name or password as %40"],
  ])("%s takes a plain address only: %j", (type, credentials, reason) => {
    expect(refusal(type, credentials, policyFromEnv({ MCP_ALLOWED_HTTP_HOSTS: "example.com" }))).toBe(reason);
  });

  it("says how ClickHouse gets both settings", () => {
    expect(refusal("clickhouse", { host: "db.example.com", secure: "false" })).toMatch(/ Connect it again to turn both on\.$/);
  });

  it("a Grafana panel's query is not among the tools that run without approval", () => {
    expect(STATIC_ADAPTERS["grafana"]!.readTools).toContain("get_dashboard_panel_queries");
    expect(STATIC_ADAPTERS["grafana"]!.readTools).not.toContain("run_panel_query");
  });

  it("takes a listed ClickHouse host only as a plain host name", () => {
    const listed = policyFromEnv({ MCP_ALLOWED_HTTP_HOSTS: "example.com" });
    expect(refusal("clickhouse", { host: "db.example.com", secure: "false" }, listed)).toBeNull();
    expect(refusal("clickhouse", { host: "other.example.net/.example.com", secure: "false" }, listed)).toMatch(/^address: /);
  });

  it.each([
    ["grafana", { url: "https://grafana.example.com/path" }],
    ["databricks", { host: "dbc.example.com" }],
    ["clickhouse", { host: "https://db.example.com", port: "8443" }],
    ["mongodb", { connectionString: "mongodb+srv://u:p@cluster.example.net/app?retryWrites=true&tls=true" }],
    ["mongodb", { connectionString: "mongodb://u:p@a.example.net:27017,b.example.net:27017/app?ssl=true&tlsAllowInvalidHostnames=false" }],
  ])("%s starts with %j", (type, credentials) => expect(refusal(type, credentials)).toBeNull());
});
