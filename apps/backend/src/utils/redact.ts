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

// Query parameters that carry a credential or a one-time value: tokens, OAuth codes and states, signatures, keys.
const SECRET_QUERY = /^(?:[\w-]*token|code|state|secret|client_secret|password|signature|sig|key|api[_-]?key|otp)$/i;

const safeDecode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

export function redactSensitiveUrl(url: string | undefined | null): string {
  if (!url) return url ?? '';
  const withPaths = SECRET_URLS.reduce(
    (acc, pattern) => acc.replace(pattern, (_match, prefix: string) => `${prefix}[REDACTED]`),
    url,
  );
  // A name stops at the next `?` too, so each one starts one scan: a URL of many `?` stays linear.
  return withPaths.replace(/([?&])([^=&#?]+)=([^&#]*)/g, (match, sep: string, name: string) =>
    SECRET_QUERY.test(safeDecode(name)) ? `${sep}${name}=[REDACTED]` : match,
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
