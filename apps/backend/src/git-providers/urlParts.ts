// Checks for values put into a git provider's URL.
// TODO: make these branded field types (commit sha, path id, https URL) in the typed route contracts,
// so the framework checks a value where it arrives and these calls only accept a checked one.

export const GIT_SHA_PATTERN = /^[0-9a-f]{7,64}$/i;

/** One URL path segment: encoded, and never one that changes which path is called. */
export function pathSegment(value: string | number): string {
  const segment = String(value);
  if (segment === '' || segment === '.' || segment === '..') {
    throw new Error('Invalid value for a URL path segment');
  }
  return encodeURIComponent(segment);
}
