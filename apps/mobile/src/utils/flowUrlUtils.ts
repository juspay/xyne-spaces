/**
 * Strips escape artifacts that can leak into a URL emitted by an agent flow
 * (a trailing backslash, its percent-encoded form `%5C`, and surrounding whitespace).
 * Without this, a URL ending in a stray backslash is opened as
 * `https://github.com/org/repo/pull/329%5C`, which GitHub 404s.
 */
export const sanitizeFlowUrl = (value: string): string => {
  const url = value.trim();
  let end = url.length;
  for (;;) {
    if (/^[\\\s]$/.test(url.charAt(end - 1))) end -= 1;
    else if (/^%5c$/i.test(url.slice(Math.max(0, end - 3), end))) end -= 3;
    else return url.slice(0, end);
  }
};
