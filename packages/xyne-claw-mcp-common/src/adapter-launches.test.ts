/** Checks every code-defined stdio adapter's launch against the MCP service launch policy. */
import { describe, expect, it, vi } from "vitest";
import { checkLaunch, checkLaunchAddresses, policyFromEnv } from "./launch-policy.js";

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

  it.each([
    ["grafana", { url: "https://10.0.0.1:3000" }],
    ["grafana", { url: "169.254.169.254" }],
    ["grafana", { url: "https://grafana.example.com\\@10.0.0.1" }],
    ["clickhouse", { host: "10.0.0.1" }],
    ["clickhouse", { host: "db.example.com@10.0.0.1" }],
    ["clickhouse", { host: "167772161" }],
    ["databricks", { host: "https://xyne-backend" }],
    ["databricks", { host: "https://a.b.svc.cluster.local" }],
    ["mongodb", { connectionString: "mongodb+srv://localhost/db" }],
    ["mongodb", { connectionString: "mongodb://u:p@ok.example.com,10.0.0.1:27017/db?tls=true" }],
    ["mongodb", { connectionString: "mongodb://ok.example.com/?tls=true&appName=@10.0.0.1" }],
    ["mongodb", { connectionString: "mongodb+srv://u:p@ok.example.com/?proxy%48ost=10.0.0.1" }],
    ["mongodb", { connectionString: "mongodb+srv://ok.example.com/?srvServiceName=x" }],
    ["mongodb", { connectionString: "mongodb+srv://ok.example.com/?authMechanism=MONGODB-OIDC" }],
  ])("%s starts only for a public host: %j", (type, credentials) => expect(refusal(type, credentials)).toMatch(/^address: /));

  it("takes a listed internal host", () => {
    const listed = policyFromEnv({ MCP_ALLOWED_HTTP_HOSTS: "corp.internal" });
    expect(refusal("grafana", { url: "http://grafana.corp.internal" })).toMatch(/^address: /);
    expect(refusal("grafana", { url: "http://grafana.corp.internal" }, listed)).toBeNull();
    for (const listed of ["fd00::42", "[fd00::42]"]) expect(refusal("grafana", { url: "https://[fd00::42]:3000" }, policyFromEnv({ MCP_ALLOWED_HTTP_HOSTS: listed }))).toBeNull();
  });

  const resolved = (type: string, credentials: Record<string, unknown>) => {
    const adapter = STATIC_ADAPTERS[type]!;
    if (adapter.transport !== "stdio") throw new Error(type);
    const addresses: Record<string, string> = { "in.example.com": "10.1.2.3", "out.example.com": "93.184.216.34" };
    const srv: Record<string, string[]> = { "in-srv.example.com": ["out.example.com", "in.example.com"], "out-srv.example.com": ["out.example.com"], "half-srv.example.com": ["gone.example.com", "out.example.com"] };
    const find = <T,>(names: Record<string, T>) => async (host: string) => names[host] ?? Promise.reject(new Error("ENOTFOUND"));
    return checkLaunchAddresses({ transport: "stdio", ...adapter.buildCommand({ token: "t", ...credentials }) }, policy, async (host) => [await find(addresses)(host)], find(srv));
  };

  it.each([
    ["grafana", { url: "https://in.example.com/x" }, { url: "https://out.example.com/x" }],
    ["clickhouse", { host: "in.example.com" }, { host: "out.example.com" }],
    ["databricks", { host: "in.example.com" }, { host: "https://out.example.com" }],
    ["mongodb", { connectionString: "mongodb://out.example.com:1,in.example.com:2/?tls=true" }, { connectionString: "mongodb://u:p@out.example.com:1/?tls=true" }],
    ["mongodb", { connectionString: "mongodb+srv://in-srv.example.com/db" }, { connectionString: "mongodb+srv://u:p@out-srv.example.com/db" }],
  ])("%s starts only when every host resolves to a public address", async (type, internal, external) => {
    expect(await resolved(type, internal)).toMatch(/^address: .* resolves to internal address 10\.1\.2\.3$/);
    expect(await resolved(type, external)).toBeNull();
  });

  it("starts for a MongoDB list while one of its hosts resolves, and not for an internal one next to it", async () => {
    const mongo = (hosts: string) => resolved("mongodb", { connectionString: `mongodb://${hosts}/?tls=true` });
    expect(await mongo("gone.example.com,out.example.com")).toBeNull();
    expect(await mongo("gone.example.com,in.example.com")).toMatch(/resolves to internal address/);
    expect(await mongo("gone.example.com,gone-too.example.com")).toBe("address: cannot resolve gone.example.com");
    expect(await resolved("mongodb", { connectionString: "mongodb+srv://gone-srv.example.com/db" })).toBe("address: cannot resolve gone-srv.example.com");
    expect(await resolved("mongodb", { connectionString: "mongodb+srv://half-srv.example.com/db" })).toBeNull();
    expect(await resolved("grafana", { url: "https://gone.example.com" })).toBe("address: cannot resolve gone.example.com");
  });
});
