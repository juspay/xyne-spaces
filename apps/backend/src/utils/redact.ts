// A logged URL is its path only: the query string and fragment are dropped, whatever they hold
// (search text, one-time run ids, tokens).
// Incoming webhook URLs also carry the secret as their last path segment, which is stripped:
//   /api/automation-webhooks/<seriesId>/<secret>
//   /api/apps/webhooks/[<type>/]<workspaceId>/<appId>/<secret>
const SECRET_URLS = [
  /(\/api\/automation-webhooks\/[^/?#]+\/)([^/?#]+)/g,
  /(\/api\/apps\/webhooks\/(?:[^/?#]+\/)?[^/?#]+\/[^/?#]+\/)([^/?#]+)/g,
];

export function redactSensitiveUrl(url: string | undefined | null): string {
  if (!url) return url ?? '';
  const path = url.split(/[?#]/, 1)[0] ?? '';
  return SECRET_URLS.reduce(
    (acc, pattern) => acc.replace(pattern, (_match, prefix: string) => `${prefix}[REDACTED]`),
    path,
  );
}
