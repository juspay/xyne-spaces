/**
 * What an org admin's passkey approves for a custom connector: `<serverType> <origin>`, its URL's
 * https origin. The data plane sends the connector nowhere else (addresses.rs). Null when a
 * `{{field}}` could change the origin. Browser-safe: the admin's browser computes it too.
 */
export function connectorApprovalTarget(serverType: string, url: string): string | null {
  const fixed = url.split("{{")[0] ?? "";
  try {
    const { origin, protocol } = new URL(fixed);
    const same = fixed === url || new URL(`${fixed}x`).origin === origin;
    return protocol === "https:" && same ? `${serverType} ${origin}` : null;
  } catch {
    return null;
  }
}
