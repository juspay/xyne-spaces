/**
 * Launch policy of the MCP service. checkLaunch() allows:
 *   xyne-mcp-server <name>  a name in BUILTIN_SERVERS
 *   npx -y <spec>           a spec in INSTALLED_NPX_SPECS
 *   uvx [--with d]* <spec>  an entry of INSTALLED_UVX
 *   <binary> <subcommand> [--flag[=v]]*  an entry of INSTALLED_BINARIES with its allowed flags
 *   http <url>              https to a public host, or a host in MCP_ALLOWED_HTTP_HOSTS;
 *                           with MCP_HTTP_ONLY_LISTED=true, listed hosts only
 * and refuses env keys matching BLOCKED_ENV. The addresses given to an npx or uvx server or a binary
 * are https, and its MongoDB connection string and ClickHouse settings ask for verified TLS, except for
 * the hosts in MCP_ALLOWED_HTTP_HOSTS and the deployment's own BITBUCKET_BASE_URL. Our own servers check theirs.
 * The address a person gives for Grafana, ClickHouse, Databricks or MongoDB is a public host, or one in
 * MCP_ALLOWED_HTTP_HOSTS (stdioAddresses).
 */
import { lookup, resolveSrv } from "node:dns/promises";
import { isIP } from "node:net";
import { isBlockedAddress } from "./outbound-url.js";
import { EXTRA_BUILTIN_SERVERS } from "./extra-servers.js";
import { DEFAULT_BITBUCKET_BASE_URL } from "xyne-claw-shared/mcp/connector-tools/bitbucket";
import { BUILTIN_SERVER_CMD, type LaunchSpec } from "xyne-claw-shared/mcp/protocol";

/** Server names for `xyne-mcp-server <name>` (apps/xyne-claw-mcp-service/src/servers/<name>.ts). */
export const BUILTIN_SERVERS: ReadonlySet<string> = new Set([
  "connector-tools-server",
  "google-server",
  "jenkins-server",
  "linkedin-rapidapi-server",
  "microsoft-server",
  "neo4j-http-server",
  "reddit-server",
  "twitter-server",
  "x-news-server",
  "xyne-spaces-app-tools-server",
  "xyne-spaces-server",
  ...EXTRA_BUILTIN_SERVERS,
]);


/** npm MCP servers installed in the MCP service image (mcp-packages/npm). */
export const INSTALLED_NPX_SPECS: readonly string[] = [
  "@ergut/mcp-bigquery-server@1.0.4",
  "@hubspot/mcp-server@0.4.0",
  "@mercuryml/mcp-mixpanel@1.0.9",
  "@modelcontextprotocol/server-sequential-thinking@2025.12.18",
  "@modelcontextprotocol/server-slack@2025.4.25",
  "@mondaydotcomorg/monday-api-mcp@3.3.1",
  "@nexus2520/bitbucket-mcp-server@2.2.0",
  "@notionhq/notion-mcp-server@2.2.1",
  "@roychri/mcp-server-asana@1.8.0",
  "@scofieldfree/excalidraw-mcp@0.1.1",
  "@sentry/mcp-server@0.36.0",
  "amplitude-mcp-server@1.0.2",
  "figma-developer-mcp@0.13.2",
  "mongodb-mcp-server@1.12.0",
  "shopify-mcp@1.0.8",
];

/**
 * Python MCP servers installed in the MCP service image, one virtualenv each
 * (mcp-packages/python/<venv>.txt). The service runs `<venv>/bin/<bin>`.
 */
export interface InstalledUvx {
  spec: string;
  with: readonly string[];
  venv: string;
  bin: string;
}

export const INSTALLED_UVX: readonly InstalledUvx[] = [
  { spec: "databricks-mcp-server==0.4.4", with: ["mcp<2"], venv: "databricks-mcp-server", bin: "databricks-mcp-server" },
  { spec: "mcp-clickhouse==0.4.0", with: [], venv: "mcp-clickhouse", bin: "mcp-clickhouse" },
  { spec: "klaviyo-mcp-server==0.4.2", with: [], venv: "klaviyo-mcp-server", bin: "klaviyo-mcp-server" },
  { spec: "mcp-grafana==1.6.3", with: [], venv: "mcp-grafana", bin: "mcp-grafana" },
  { spec: "mcp-neo4j-aura-manager==0.4.8", with: [], venv: "mcp-neo4j-aura-manager", bin: "mcp-neo4j-aura-manager" },
];

/** Prebuilt MCP server binaries installed in the MCP service image (mcp-packages/bin). */
export interface InstalledBinary {
  name: string;
  version: string;
  subcommand: string;
  flags: readonly string[];
}

export const INSTALLED_BINARIES: readonly InstalledBinary[] = [
  { name: "github-mcp-server", version: "2.1.0", subcommand: "stdio", flags: ["--toolsets", "--tools", "--read-only", "--lockdown-mode"] },
];

function checkBinary(binary: InstalledBinary, args: string[]): string | null {
  const [subcommand, ...flags] = args;
  if (subcommand !== binary.subcommand) return `${binary.name}: expected ${binary.subcommand}`;
  for (const flag of flags) {
    const name = flag.split("=")[0] ?? "";
    if (!binary.flags.includes(name)) return `${binary.name}: flag ${flag} is not allowed`;
  }
  return null;
}

/** Split uvx args into `--with` deps, the package spec and the server's own args. */
export function parseUvxArgs(args: readonly string[]): { with: string[]; spec: string; rest: string[] } | null {
  const deps: string[] = [];
  let i = 0;
  while (args[i] === "--with") {
    const dep = args[i + 1];
    if (!dep) return null;
    deps.push(dep);
    i += 2;
  }
  const spec = args[i];
  if (!spec || spec.startsWith("-")) return null;
  return { with: deps, spec, rest: args.slice(i + 1) };
}

/** The installed Python server a uvx launch refers to, if any. */
export function findInstalledUvx(args: readonly string[]): { installed: InstalledUvx; rest: string[] } | null {
  const parsed = parseUvxArgs(args);
  if (!parsed) return null;
  const wanted = [...parsed.with].sort().join("\n");
  const installed = INSTALLED_UVX.find((u) => u.spec === parsed.spec && [...u.with].sort().join("\n") === wanted);
  return installed ? { installed, rest: parsed.rest } : null;
}

export interface LaunchPolicy {
  /** Exact npx specs that may run (INSTALLED_NPX_SPECS). */
  npxSpecs: ReadonlySet<string>;
  /** Hosts http launches may always reach, internal ones included (exact or subdomain). */
  httpHosts: string[];
  /** Only `httpHosts`; no other public https hosts. */
  httpOnlyListed: boolean;
}

function list(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function policyFromEnv(env: NodeJS.ProcessEnv = process.env): LaunchPolicy {
  return {
    npxSpecs: new Set(INSTALLED_NPX_SPECS),
    httpHosts: list(env["MCP_ALLOWED_HTTP_HOSTS"]).map((h) => h.toLowerCase()),
    httpOnlyListed: env["MCP_HTTP_ONLY_LISTED"] === "true",
  };
}

/** `@scope/name@1.2.3` → `@scope/name`; `name@latest` → `name`. */
export function npxPackageName(spec: string): string {
  const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
  return at === -1 ? spec : spec.slice(0, at);
}

function checkNpx(args: string[], policy: LaunchPolicy): string | null {
  if (args[0] !== "-y") return "npx: expected -y <package>";
  const spec = args[1];
  if (!spec || spec.startsWith("-")) return "npx: missing package";
  if (!policy.npxSpecs.has(spec)) return `npx: ${spec} is not installed in this image`;
  return null;
}

function checkUvx(args: string[]): string | null {
  if (!parseUvxArgs(args)) return "uvx: expected [--with <dep>]* <package>";
  return findInstalledUvx(args) ? null : `uvx: ${args.join(" ")} is not installed in this image`;
}

function isInternalHost(host: string): boolean {
  // Drops brackets and a trailing dot.
  const h = host.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isIP(h)) return isBlockedAddress(h);
  // Single-label names are internal.
  if (!h.includes(".")) return true;
  return h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".svc") || h.includes(".svc.");
}

function hostAllowed(host: string, allowed: string[]): boolean {
  const bare = (h: string) => h.replace(/^\[|\]$/g, ""); // An IPv6 address, with or without its brackets.
  const h = bare(host.toLowerCase());
  return allowed.some((a) => h === bare(a) || h.endsWith(`.${a}`));
}

/** True when the URL's host is in MCP_ALLOWED_HTTP_HOSTS (trusted, internal hosts included). */
export function isListedHttpHost(rawUrl: string, policy: LaunchPolicy): boolean {
  try {
    return hostAllowed(new URL(rawUrl).hostname, policy.httpHosts);
  } catch {
    return false;
  }
}

function checkHttp(rawUrl: string, policy: LaunchPolicy): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "http: invalid URL";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "http: only http(s) URLs";
  if (hostAllowed(url.hostname, policy.httpHosts)) return null;
  if (policy.httpOnlyListed) return `http: host ${url.hostname} is not allowed`;
  if (url.protocol !== "https:") return "http: only https URLs";
  if (isInternalHost(url.hostname)) return `http: internal host ${url.hostname} is not allowed`;
  return null;
}

const MONGODB = /^mongodb(\+srv)?:\/\/([^?]*)\??([^]*)$/i;
const MONGODB_UNCHECKED_TLS = ["tlsinsecure", "tlsallowinvalidcertificates", "tlsallowinvalidhostnames"];
/** Options that make the driver connect to more than the hosts in the string. */
const MONGODB_ELSEWHERE = ["proxyhost", "srvservicename", "authmechanismproperties"];

/** The hosts of a MongoDB connection string, split as the driver splits it: they start after the first @, wherever it is. */
function mongoHosts(value: string): string[] {
  const rest = value.replace(/^mongodb(\+srv)?:\/\//i, "");
  return (rest.slice(rest.indexOf("@") + 1).split(/[/?@]/)[0] ?? "").split(",");
}

/** Why a MongoDB connection string may not be used: TLS is on by default only for mongodb+srv. */
function checkMongoTls(value: string, policy: LaunchPolicy): string | null {
  const parsed = MONGODB.exec(value);
  if (!parsed || /[#\s\p{Cc}]/u.test(value)) return "address: a MongoDB connection string starts with mongodb:// or mongodb+srv:// and has no spaces, line breaks or #; write a space as %20";
  const [, srv, address = "", query] = parsed;
  if (address.split("@").length > 2) return "address: a MongoDB connection string has one @, before its hosts; write one in a user name or password as %40";
  const options = [...new URLSearchParams(query)].map(([name, value]) => [name.toLowerCase(), value.toLowerCase()] as const);
  const elsewhere = options.find(([name, value]) => MONGODB_ELSEWHERE.includes(name) || (name === "authmechanism" && /^mongodb-(oidc|aws)$/.test(value)));
  if (elsewhere) return `address: a MongoDB connection string may not set ${elsewhere[0]}`;
  if (mongoHosts(value).every((host) => hostAllowed(host.replace(/:\d+$/, ""), policy.httpHosts))) return null;
  const tls = options.filter(([name]) => name === "tls" || name === "ssl");
  if (!(srv || tls.length > 0) || tls.some(([, value]) => value !== "true")) return "address: a MongoDB connection string must ask for TLS (tls=true, or mongodb+srv://)";
  const unchecked = options.find(([name, value]) => MONGODB_UNCHECKED_TLS.includes(name) && value !== "false");
  return unchecked ? `address: a MongoDB connection string may not set ${unchecked[0]}` : null;
}

/** Why ClickHouse's settings may not be used: its server takes any value but "true" as off. */
function checkClickHouseTls(env: Record<string, string>, policy: LaunchPolicy): string | null {
  const host = env["CLICKHOUSE_HOST"] ?? "";
  if (/^[\w.-]+$/.test(host) && hostAllowed(host, policy.httpHosts)) return null;
  const off = ["CLICKHOUSE_SECURE", "CLICKHOUSE_VERIFY"].some((key) => env[key] !== undefined && String(env[key]).toLowerCase() !== "true");
  return off ? "address: ClickHouse is reached only over TLS with its certificate checked. Connect it again to turn both on." : null;
}

/** Why an address among a stdio launch's env and arguments may not be used. */
function checkStdioTls(values: string[], policy: LaunchPolicy): string | null {
  for (const [i, value] of values.map((v) => v.trim()).entries()) {
    const visible = value.replace(/\p{Cc}/gu, "");
    if (visible !== value && /^https?:/i.test(visible)) return "address: no control characters or line breaks";
    if (/^http:/i.test(value) && value !== DEFAULT_BITBUCKET_BASE_URL && !isListedHttpHost(value, policy)) return "address: only https URLs";
    const refused = /^mongodb(\+srv)?:/i.test(value) || values[i - 1] === "--connectionString" ? checkMongoTls(value, policy) : null;
    if (refused) return refused;
  }
  return null;
}

/** The addresses a person gave a stdio server to connect to, as URLs; a MongoDB one per host. Our own servers check theirs. */
function stdioAddresses(spec: Extract<LaunchSpec, { transport: "stdio" }>): string[] {
  if (spec.cmd === BUILTIN_SERVER_CMD) return [];
  const given = ["GRAFANA_URL", "DATABRICKS_HOST", "CLICKHOUSE_HOST"].flatMap((key) => (spec.env[key] === undefined ? [] : [String(spec.env[key]).trim()]));
  const mongo = spec.args.filter((_, i) => spec.args[i - 1] === "--connectionString").map((value) => value.trim());
  return [
    ...given.map((value) => (/^https?:\/\//i.test(value) ? value : `https://${value}`)),
    ...mongo.flatMap((value) => mongoHosts(value).map((host) => `${/^mongodb\+srv:/i.test(value) ? "mongodb+srv" : "https"}://${host}`)),
  ];
}

/** Why an address given to a stdio server may not be used: it isn't a plain host, or is an internal one. */
function checkStdioAddress(raw: string, policy: LaunchPolicy): string | null {
  const url = /[\s\\]/.test(raw) || !URL.canParse(raw) ? null : new URL(raw);
  if (!url?.hostname || url.username || url.password) return "address: not a plain host or URL";
  if (hostAllowed(url.hostname, policy.httpHosts) || !isInternalHost(url.hostname)) return null;
  return `address: internal host ${url.hostname} is not allowed`;
}

const FILE_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** Env keys a launch may not set. */
const BLOCKED_ENV = /^(NODE_(?!ENV$)\w*|LD_\w*|DYLD_\w*|NPM_CONFIG_\w*|UV_\w*|PIP_\w*|PYTHON\w*|PATH|HOME|TMPDIR|SHELL|BASH_ENV|ENV|SSL_CERT_\w*|REQUESTS_CA_BUNDLE|HTTPS?_PROXY|NO_PROXY|GIT_\w*)$/i;

export function blockedEnvKey(key: string): boolean {
  return BLOCKED_ENV.test(key);
}
const MAX_FILE_BYTES = 64 * 1024;

/** What a refusal below says without the launch's own values, for the log. A new sentence needs its words here. */
export const LAUNCH_REFUSAL = /invalid URL|only https?|internal (?:host|address)|cannot resolve|bad name|too large|not (?:be set|a plain host|installed|allowed)|expected(?= (?:-y|\[|exactly|stdio))|missing package|unknown server|only over TLS|has one(?= @)|must ask for TLS|may not set|starts with mongodb|control characters/;

/** null when the launch may run, otherwise the reason it may not. */
export function checkLaunch(spec: LaunchSpec, policy: LaunchPolicy): string | null {
  if (spec.transport === "http") return checkHttp(spec.url, policy);

  for (const key of Object.keys(spec.env)) {
    if (blockedEnvKey(key)) return `env: ${key} may not be set`;
  }
  for (const [name, content] of Object.entries(spec.files ?? {})) {
    if (!FILE_NAME.test(name) || name === "." || name === "..") return `files: bad name ${name}`;
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) return `files: ${name} is too large`;
  }
  if (spec.cmd === BUILTIN_SERVER_CMD) {
    const [name, ...rest] = spec.args;
    if (!name || rest.length > 0) return `${BUILTIN_SERVER_CMD}: expected exactly one server name`;
    return BUILTIN_SERVERS.has(name) ? null : `${BUILTIN_SERVER_CMD}: unknown server ${name}`;
  }
  const withoutTls = checkStdioTls([...Object.values(spec.env), ...spec.args].map(String), policy) ?? checkClickHouseTls(spec.env, policy);
  if (withoutTls) return withoutTls;
  for (const raw of stdioAddresses(spec)) {
    const refused = checkStdioAddress(raw, policy);
    if (refused) return refused;
  }
  // Exact command names only, not paths.
  if (spec.cmd === "npx") return checkNpx(spec.args, policy);
  if (spec.cmd === "uvx") return checkUvx(spec.args);
  const binary = INSTALLED_BINARIES.find((b) => b.name === spec.cmd);
  if (binary) return checkBinary(binary, spec.args);
  return `command ${spec.cmd} is not allowed`;
}

/** URLs a launch connects to. */
function launchUrls(spec: LaunchSpec): string[] {
  return spec.transport === "http" ? [spec.url] : stdioAddresses(spec);
}

/**
 * Resolves the hosts a launch connects to and refuses internal addresses.
 * Hosts in MCP_ALLOWED_HTTP_HOSTS and IP literals are not resolved. A mongodb+srv name stands for the
 * hosts its SRV record names. One MongoDB host may be gone (the driver starts from the others), not all.
 */
export async function checkLaunchAddresses(
  spec: LaunchSpec,
  policy: LaunchPolicy,
  resolve: (host: string) => Promise<string[]> = async (host) =>
    (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
  srvHosts: (host: string) => Promise<string[]> = async (host) => (await resolveSrv(`_mongodb._tcp.${host}`)).map((r) => r.name),
): Promise<string | null> {
  const label = spec.transport === "http" ? "http" : "address";
  const urls = launchUrls(spec);
  const gone: string[] = [];
  for (const raw of urls) {
    let host: string;
    try {
      host = new URL(raw).hostname.replace(/^\[|\]$/g, "");
    } catch {
      return `${label}: invalid URL`;
    }
    if (hostAllowed(host, policy.httpHosts) || isIP(host)) continue;
    const hosts = raw.startsWith("mongodb+srv:") ? await srvHosts(host).catch(() => []) : [host];
    const addresses = (await Promise.allSettled(hosts.map(resolve))).flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    if (addresses.length === 0) gone.push(host);
    const blocked = addresses.find((a) => isBlockedAddress(a));
    if (blocked) return `${label}: ${host} resolves to internal address ${blocked}`;
  }
  return gone.length > 0 && gone.length === urls.length ? `${label}: cannot resolve ${gone[0]}` : null;
}
