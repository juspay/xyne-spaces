export function normalizeRepoUrl(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^git\+/, "");
  const scp = s.match(/^[^/@\s]+@([^:/\s]+):(.+)$/);
  if (scp) s = `${scp[1]}/${scp[2]}`;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.replace(/^[^/@]+@/, "");
  const cut = s.search(/[?#]/);
  if (cut >= 0) s = s.slice(0, cut);
  const slash = s.indexOf("/");
  if (slash <= 0) return null;
  const host = s.slice(0, slash).replace(/:\d+$/, "").replace(/^(ssh|www)\./, "");
  let path = s.slice(slash + 1);
  while (path.endsWith("/")) path = path.slice(0, -1);
  path = path.replace(/\.git$/, "");
  const browse = path.match(/^projects\/([^/]+)\/repos\/([^/]+)/);
  if (browse) path = `${browse[1]}/${browse[2]}`;
  path = path.replace(/^scm\//, "");
  const tree = path.match(/^([^/]+\/[^/]+)\/(?:tree|blob|src|browse|pull|pulls|-)(?:\/.*)?$/);
  if (tree?.[1]) path = tree[1];
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  return `${host}/${parts.join("/")}`;
}

export function findSandboxKeys(configs: Record<string, { repoUrl?: string }>, repoUrl: string): string[] {
  const wanted = normalizeRepoUrl(repoUrl);
  if (!wanted) return [];
  return Object.entries(configs)
    .filter(([, config]) => typeof config.repoUrl === "string" && normalizeRepoUrl(config.repoUrl) === wanted)
    .map(([key]) => key)
    .sort();
}

export type SandboxProfileChoice = { key: string } | { error: string };

// undefined → no repo match, the caller keeps its pin / template path.
export function resolveSandboxProfile(
  configs: Record<string, { repoUrl?: string }>,
  repoUrl: string | undefined,
  profile: string | undefined,
): SandboxProfileChoice | undefined {
  if (!repoUrl) return undefined;
  const keys = findSandboxKeys(configs, repoUrl);
  const [first, ...rest] = keys;
  if (!first) return undefined;
  if (rest.length === 0) return { key: first };
  if (profile && keys.includes(profile)) return { key: profile };
  return {
    error: `Error: ${repoUrl} has several sandbox profiles: ${keys.join(", ")}. Pass profile as one of them (sandbox-list-profiles describes each).`,
  };
}

const SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\//i;
const SSH_SCHEME_RE = /^(?:git\+)?ssh$/i;

/** Splits "scheme://[userinfo@]host[/rest]" into its parts; null for an address with no scheme. */
function splitSchemeAddress(address: string): { scheme: string; userinfo: string | null; host: string; rest: string } | null {
  const match = address.match(SCHEME_RE);
  if (!match) return null;
  const afterScheme = address.slice(match[0].length);
  const slash = afterScheme.indexOf("/");
  const authority = slash >= 0 ? afterScheme.slice(0, slash) : afterScheme;
  const at = authority.lastIndexOf("@");
  return {
    scheme: match[1] ?? "",
    userinfo: at >= 0 ? authority.slice(0, at) : null,
    host: at >= 0 ? authority.slice(at + 1) : authority,
    rest: slash >= 0 ? afterScheme.slice(slash) : "",
  };
}

/**
 * Why a repository address may not be stored on a profile or signed, or null
 * when it may. An address must not carry a login, a query or a fragment: the
 * profile keeps the address as plain text and every sandbox that uses the
 * profile receives it.
 *
 * "git@host:path" and "ssh://git@host/path" are fine: the name before "@" is
 * the account git connects as, not a secret. A password after it is not, and
 * on any other scheme the part before "@" is itself where a token goes
 * ("https://<token>@host/...").
 */
export function repoAddressProblem(input: string): string | null {
  const address = input.trim();
  if (!address) return "is empty";
  if (/[?#]/.test(address)) return "carries a query or a fragment";
  const parts = splitSchemeAddress(address);
  if (parts && parts.userinfo !== null) {
    if (!SSH_SCHEME_RE.test(parts.scheme) || parts.userinfo.includes(":")) return "carries a login";
  }
  return null;
}

/**
 * The address without any login, query or fragment. Used wherever an address
 * goes into a sandbox, so a login in a profile written before
 * repoAddressProblem was enforced is not sent along.
 */
export function cleanRepoAddress(input: string): string {
  let address = input.trim();
  const cut = address.search(/[?#]/);
  if (cut >= 0) address = address.slice(0, cut);
  const parts = splitSchemeAddress(address);
  if (!parts || parts.userinfo === null) return address;
  const user = SSH_SCHEME_RE.test(parts.scheme) ? (parts.userinfo.split(":")[0] ?? "") : "";
  return `${parts.scheme}://${user ? `${user}@` : ""}${parts.host}${parts.rest}`;
}
