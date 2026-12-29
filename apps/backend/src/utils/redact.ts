// Incoming webhook URLs carry the secret as their last path segment. Strip it
// before any URL reaches the logs:
//   /api/automation-webhooks/<seriesId>/<secret>
//   /api/apps/webhooks/[<type>/]<workspaceId>/<appId>/<secret>
//   /api/external-source-sync/ozonetel-<name and secret>/ingest
// Claw's auto-draft, automation and workflow callbacks carry a one-time run id as ?runId=.
// What a person typed into a search box travels as ?q= or ?query=.
const SECRET_URLS = [
  /(\/api\/automation-webhooks\/[^/?#]+\/)([^/?#]+)/g,
  /(\/api\/apps\/webhooks\/(?:[^/?#]+\/)?[^/?#]+\/[^/?#]+\/)([^/?#]+)/g,
  /(\/external-source-sync\/ozonetel-)([^/?#]+)/g,
  /(\/(?:email\/autodraft-callback|(?:automations|workflows-v2)\/claw-callback)\/[^?#]*\?(?:[^#]*&)?runId=)([^&#]+)/g,
  /([?&](?:q|query)=)([^&#]+)/gi,
];

export function redactSensitiveUrl(url: string | undefined | null): string {
  if (!url) return url ?? '';
  return SECRET_URLS.reduce(
    (acc, pattern) => acc.replace(pattern, (_match, prefix: string) => `${prefix}[REDACTED]`),
    url,
  );
}

/** An external source's name for a log line: an Ozonetel route name ends in that source's secret, so only its provider is kept. */
export function logSourceName(sourceName: string | undefined | null): string {
  if (!sourceName) return sourceName ?? '';
  return sourceName.startsWith('ozonetel-') ? 'ozonetel-[REDACTED]' : sourceName;
}

/** The field names of a request body or query, for a log line that must not hold their values. */
export function fieldNames(value: unknown): string[] {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : [];
}
