/**
 * What an org admin's passkey approves for a custom connector. Browser-safe: the admin's browser
 * computes it from the definition it shows, claw-auth from its row, and the data plane compares it
 * with every call (addresses.rs). The two copies of these rules change together.
 */

/** A connector's URL template and its header templates, sorted by name; headers that aren't an object are none, as claw-auth sends them. */
export interface ConnectorDefinition {
  url: string;
  headers: [name: string, template: string][];
}

export function connectorDefinition(template: unknown): ConnectorDefinition {
  const { url, headers } = (template ?? {}) as { url?: unknown; headers?: unknown };
  return {
    url: String(url ?? ""),
    headers: Object.entries((typeof headers === "object" && headers) || {})
      .map(([name, value]): [string, string] => [name, String(value)])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  };
}

/** The https origin a URL template always goes to: with a `{{field}}`, its host must be complete before the first one. */
function fixedOrigin(url: string): string | null {
  const fixed = url.split("{{")[0] ?? "";
  if (fixed !== url && !/^https:\/\/[^/?#\\]+[/?#]/i.test(fixed)) return null;
  try {
    const { origin, protocol } = new URL(fixed);
    return protocol === "https:" ? origin : null;
  } catch {
    return null;
  }
}

/**
 * `<serverType> <origin> <SHA-256 of the definition>`. Null when a `{{field}}` could change the
 * origin, or when the definition holds anything but printable ASCII.
 */
export async function connectorApprovalTarget(serverType: string, template: unknown): Promise<string | null> {
  const { url, headers } = connectorDefinition(template);
  const origin = fixedOrigin(url);
  if (!origin || ![url, ...headers.flat()].every((text) => /^[ -~]*$/.test(text))) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([url, headers])));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${serverType} ${origin} ${hex}`;
}
