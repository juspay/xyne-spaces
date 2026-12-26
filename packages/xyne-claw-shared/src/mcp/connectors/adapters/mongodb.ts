import type { StdioMcpAdapter } from "../types.js";

/** The hosts of a connection string, split as the driver splits it (mongodb-connection-string-url). */
const CONNECTION_STRING = /^(mongodb(?:\+srv)?):\/\/(?:[^:@]*(?::[^@]*)?@)?((?!:)[^/?@]*)(.*)$/;

/** The options a connection string may set (lower case): how to sign in with its password, and how to read and wait. */
const OPTIONS = new Set([
  "appname", "authmechanism", "authsource", "compressors", "connecttimeoutms", "directconnection", "heartbeatfrequencyms",
  "j", "journal", "loadbalanced", "localthresholdms", "maxconnecting", "maxidletimems", "maxpoolsize", "maxstalenessseconds",
  "minpoolsize", "readconcernlevel", "readpreference", "readpreferencetags", "replicaset", "retryreads", "retrywrites",
  "serverselectiontimeoutms", "sockettimeoutms", "srvmaxhosts", "ssl", "timeoutms", "tls", "tlsallowinvalidcertificates",
  "tlsallowinvalidhostnames", "tlsinsecure", "w", "waitqueuetimeoutms", "wtimeout", "wtimeoutms", "zlibcompressionlevel",
]);
const PASSWORD_MECHANISMS = new Set(["DEFAULT", "SCRAM-SHA-1", "SCRAM-SHA-256", "PLAIN"]);

function mongoAddresses(connectionString: string): string[] {
  const [, scheme, hosts, rest] = CONNECTION_STRING.exec(connectionString) ?? [];
  const [path = "", query = ""] = (rest ?? "").split(/\?(.*)/s);
  if (!scheme || !hosts || path.includes("@")) throw new Error("Not a MongoDB connection string. A password's special characters must be percent-encoded.");
  for (const [name, value] of new URLSearchParams(query)) {
    const allowed = OPTIONS.has(name.toLowerCase()) && (name.toLowerCase() !== "authmechanism" || PASSWORD_MECHANISMS.has(value.toUpperCase()));
    if (!allowed) throw new Error("This MongoDB connection string has an option that isn't supported here");
  }
  return hosts.split(",").map((host) => `${scheme === "mongodb" ? "https" : scheme}://${host}`);
}

/**
 * MongoDB MCP — official `mongodb-mcp-server`, launched read-only (`--readOnly`)
 * so write tools are disabled at the server. Replaces the legacy self-serve
 * `mongodb` connector after the stdio-launchConfig lockdown; the `connectionString`
 * credential and launch args match what those connections already stored, so
 * existing creds keep working with no reconnect.
 */
export const mongodbAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "mongodb",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "aggregate-db",
    "aggregate",
    "collection-indexes",
    "collection-schema",
    "collection-storage-size",
    "count",
    "db-stats",
    "explain",
    "find",
    "list-collections",
    "list-databases",
    "mongodb-logs",
    "list-knowledge-sources",
    "search-knowledge",
    "export",
  ],
  healthCheck: { name: "list-databases", params: {} },
  // Approval-gated even though `--readOnly` already blocks them server-side —
  // belt-and-suspenders in case the flag is ever dropped.
  writeTools: [
    "insert-one", "insert-many", "update-one", "update-many",
    "delete-one", "delete-many", "drop-collection", "drop-database",
    "create-collection", "create-index", "rename-collection",
  ],
  credentialFields: [
    { name: "connectionString", label: "MongoDB Connection String", type: "password", placeholder: "mongodb+srv://user:pass@cluster/db" },
  ],
  buildCommand(credentials) {
    const connectionString = String(credentials["connectionString"] ?? "").trim();
    return {
      cmd: "npx",
      // Without the tools that connect elsewhere: the connection is the one in its credentials.
      args: ["-y", "mongodb-mcp-server@1.12.0", "--connectionString", connectionString, "--readOnly", "--disabledTools", "connect"],
      env: {},
      connectsTo: mongoAddresses(connectionString),
    };
  },
};
