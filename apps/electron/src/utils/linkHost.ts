/** The hostname of the page a link was opened from, added by that page. */
const LINK_HOST_PARAM = 'xyne_host';

/** Splits the opening page's hostname off a link; the rest is the link as it was written. */
export function takeLinkHost(url: string): { url: string; host: string | null } {
  const match = new RegExp(`([?&])${LINK_HOST_PARAM}=([^&#]*)`).exec(url);
  if (!match) return { url, host: null };
  const before = url.slice(0, match.index);
  const after = url.slice(match.index + match[0].length);
  const rest =
    match[1] === '&' ? `${before}${after}` : after.startsWith('&') ? `${before}?${after.slice(1)}` : `${before}${after}`;
  let host: string | null = null;
  try {
    host = decodeURIComponent(match[2]).toLowerCase() || null;
  } catch {
    host = null;
  }
  return { url: rest, host };
}
