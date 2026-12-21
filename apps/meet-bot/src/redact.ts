/**
 * Takes out of a text what must never reach the logs or the backend, whatever the message
 * came from: Playwright and LiveKit put whole URLs in their errors, and those carry SAML
 * messages, sign-in state and access tokens. URLs keep scheme, host and path.
 */
export function redact(text: string): string {
  return text
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s"'<>?#]*)([?#][^\s"'<>]*)?/gi, (_url, scheme: string, rest: string) =>
      // user:password@ before the host, and the SSO profile's id.
      `${scheme}${rest.replace(/^[^/]*@/, "").replace(/\/samlrp\/[^/]+/, "/samlrp/…")}`,
    )
    .replace(/\beyJ[\w-]+(\.[\w-]*)*/g, "[token]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [token]")
    .replace(/[^\s"'<>@=:(,]+@[^\s"'<>@),]+\.[a-z]{2,}/gi, "[email]");
}
