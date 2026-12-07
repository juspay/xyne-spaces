/**
 * The repository address a new sandbox profile gets.
 *
 * A profile holds a clone address: claw-auth refuses a web page link, a login,
 * a query or a fragment there. A repository can be registered by its browse
 * link, so for such a registration the profile gets the repository's own clone
 * address instead. A plain clone address is kept exactly as it was registered,
 * so a repository registered by its ssh address keeps cloning over ssh.
 *
 * `parse` is sdlcVcs.parseRepositoryUrl; when it cannot read the address the
 * registered text is kept and claw-auth decides.
 */
export function profileRepoAddress(
  repo: { url: string; canonicalUrl: string | null },
  parse: (url: string) => { cloneUrl: string }
): string {
  const registered = repo.url.trim();
  if (!/^https?:\/\//i.test(registered)) return registered;
  try {
    const { cloneUrl } = parse(repo.canonicalUrl || repo.url);
    // Compared as text, never through a URL parser: a parser resolves ".." and drops a login, so the
    // registered text could then look like the clone address while saying something else to git.
    const clone = new URL(cloneUrl);
    const sameRepository = (clone.host + clone.pathname.replace(/\.git$/i, '')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const plain = new RegExp(`^https?://${sameRepository}(?:\\.git)?/?$`, 'i').test(registered);
    return plain ? registered : cloneUrl;
  } catch {
    return registered;
  }
}
