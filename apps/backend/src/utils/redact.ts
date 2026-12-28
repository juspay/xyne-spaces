// Incoming webhook URLs carry the secret as their last path segment. Strip it
// before any URL reaches the logs:
//   /api/automation-webhooks/<seriesId>/<secret>
//   /api/apps/webhooks/[<type>/]<workspaceId>/<appId>/<secret>
const WEBHOOK_SECRET_URLS = [
  /(\/api\/automation-webhooks\/[^/?#]+\/)([^/?#]+)/g,
  /(\/api\/apps\/webhooks\/(?:[^/?#]+\/)?[^/?#]+\/[^/?#]+\/)([^/?#]+)/g,
];

// Search words, names and emails in a URL: callers' query strings, and the search page's own
// address, which keeps them after the `#`.
const PERSONAL_QUERY_PARAMS = /([?&#](?:q|query|display|fromEmail|toEmail|mentionHighlights)=)([^&#]*)/g;

export function redactSensitiveUrl(url: string | undefined | null): string {
  if (!url) return url ?? '';
  return [...WEBHOOK_SECRET_URLS, PERSONAL_QUERY_PARAMS].reduce(
    (acc, pattern) => acc.replace(pattern, (_match, prefix: string) => `${prefix}[REDACTED]`),
    url,
  );
}
