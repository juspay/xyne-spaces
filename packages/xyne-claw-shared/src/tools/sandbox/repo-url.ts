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
const HTTP_SCHEME_RE = /^https?$/i;
/** The one account name an ssh address may carry: the fixed account git hosts use. Any other text there may be a token. */
const SSH_ACCOUNT = "git";
// "account@host:path", the same shape normalizeRepoUrl reads
const SCP_RE = /^([^/@\s]+)@([^:/\s]+):(.*)$/;
// the same two rules normalizeRepoUrl uses to cut a web page link down to a repository
const BROWSE_PAGE_RE = /^projects\/([^/]+)\/repos\/([^/]+)/i;
const TREE_PAGE_RE = /^([^/]+\/[^/]+)\/(?:tree|blob|src|browse|pull|pulls|-)(?:\/.*)?$/i;

interface AddressParts {
  /** "scheme" = scheme://[login@]host/path, "scp" = account@host:path, "bare" = [login@]host/path. */
  form: "scheme" | "scp" | "bare";
  scheme: string;
  /** What stands before "@" in front of the host, or null when there is no "@". */
  login: string | null;
  host: string;
  /** Everything after the host, without the "/" (or the ":" of the scp form) that starts it. */
  path: string;
}

function splitAddress(address: string): AddressParts {
  const scp = address.match(SCP_RE);
  const scheme = address.match(SCHEME_RE);
  if (!scheme && scp) return { form: "scp", scheme: "", login: scp[1] ?? "", host: scp[2] ?? "", path: scp[3] ?? "" };
  const afterScheme = scheme ? address.slice(scheme[0].length) : address;
  const slash = afterScheme.indexOf("/");
  const front = slash >= 0 ? afterScheme.slice(0, slash) : afterScheme;
  const at = front.lastIndexOf("@");
  return {
    form: scheme ? "scheme" : "bare",
    scheme: scheme?.[1] ?? "",
    login: at >= 0 ? front.slice(0, at) : null,
    host: at >= 0 ? front.slice(at + 1) : front,
    path: slash >= 0 ? afterScheme.slice(slash + 1) : "",
  };
}

const hasDotPart = (path: string): boolean => path.split("/").some((part) => part === "." || part === "..");

/**
 * When the path is a web page link, the path of the repository that page shows
 * ("owner/repo/tree/main" -> "owner/repo", "projects/P/repos/r/browse" ->
 * "scm/P/r.git"); null for a plain repository path. Looks at the path the way
 * normalizeRepoUrl does: no slashes at the ends, no ".git" at the end, and
 * "scm/" in front is not part of the repository.
 */
function webPageRepoPath(path: string): string | null {
  let reduced = path.replace(/^\/+/, "");
  while (reduced.endsWith("/")) reduced = reduced.slice(0, -1);
  reduced = reduced.replace(/\.git$/i, "");
  const browse = reduced.match(BROWSE_PAGE_RE);
  if (browse) return `scm/${browse[1]}/${browse[2]}.git`;
  const scm = /^scm\//i.test(reduced) ? reduced.slice(0, 4) : "";
  const tree = reduced.slice(scm.length).match(TREE_PAGE_RE);
  return tree ? `${scm}${tree[1]}` : null;
}

/**
 * Why an address cannot be taken as ONE repository, or null when it can. These
 * are the forms where two readers of the same text can end up at two different
 * repositories (a web page link is cut down to its first part; "%2e%2e" and
 * ".." are resolved by one reader and not by another), so the list signer
 * refuses them too: what is signed must be the repository that was written.
 */
export function repoAddressShapeProblem(input: string): string | null {
  const address = input.trim();
  if (address.includes("\\")) return "has a backslash";
  if (address.includes("%")) return "has a percent-encoded part";
  const { path } = splitAddress(address);
  if (hasDotPart(path)) return 'has a "." or ".." path part';
  if (webPageRepoPath(path) !== null) return "is a web page link, not the repository's clone address";
  return null;
}

/**
 * Why a repository address may not be stored on a profile, or null when it
 * may. An address must not carry a login, a query or a fragment: the profile
 * keeps the address as plain text and every sandbox that uses the profile
 * receives it. And it must be the plain clone address of one repository
 * (repoAddressShapeProblem).
 *
 * "git@host:path" and "ssh://git@host/path" are fine: "git" before "@" is the
 * fixed account git hosts use, not a secret. Any other text before "@" is
 * refused, with or without a scheme in front: on https it is where a token
 * goes ("https://<token>@host/..."), and on ssh a token can be written there
 * just the same.
 */
export function repoAddressProblem(input: string): string | null {
  const address = input.trim();
  if (!address) return "is empty";
  if (/[?#]/.test(address)) return "carries a query or a fragment";
  const parts = splitAddress(address);
  if (parts.login !== null) {
    const sshForm = parts.form === "scp" || (parts.form === "scheme" && SSH_SCHEME_RE.test(parts.scheme));
    if (!sshForm || parts.login !== SSH_ACCOUNT) return "carries a login";
  }
  return repoAddressShapeProblem(address);
}

/**
 * The address without any login, query or fragment, and with a web page link
 * cut down to the repository it shows. Used wherever a stored address is read
 * and wherever one goes into a sandbox, so what was saved before
 * repoAddressProblem was enforced is neither sent along nor lost:
 *  - a login is dropped (only the ssh account "git" stays);
 *  - "https://host/owner/repo/tree/main" becomes "https://host/owner/repo", and
 *    "https://host/projects/P/repos/r/browse" becomes "https://host/scm/P/r.git"
 *    (that repository's clone address), so a profile made from a browse link
 *    keeps naming the same repository. Only http(s) links are rewritten, and
 *    only when nothing in them could point somewhere else ("..", "%", "\").
 */
export function cleanRepoAddress(input: string): string {
  let address = input.trim();
  const cut = address.search(/[?#]/);
  if (cut >= 0) address = address.slice(0, cut);
  const parts = splitAddress(address);
  // the ssh account stays only when it is "git"; a password after it never stays
  const account = parts.login !== null && parts.login.split(":")[0] === SSH_ACCOUNT ? `${SSH_ACCOUNT}@` : "";
  if (parts.form === "scp") return `${account}${parts.host}:${parts.path}`;
  const hasPath = address.slice(parts.form === "scheme" ? address.indexOf("://") + 3 : 0).includes("/");
  const rest = hasPath ? `/${parts.path}` : "";
  if (parts.form === "bare") return `${parts.host}${rest}`;
  const front = `${parts.scheme}://${SSH_SCHEME_RE.test(parts.scheme) ? account : ""}${parts.host}`;
  if (HTTP_SCHEME_RE.test(parts.scheme) && !/[\\%]/.test(address) && !hasDotPart(parts.path)) {
    const repository = webPageRepoPath(parts.path);
    if (repository !== null) return `${front}/${repository}`;
  }
  return `${front}${rest}`;
}
